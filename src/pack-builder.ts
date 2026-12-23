import { TelegramApi, TelegramApiError } from "./telegram-api";
import { SessionStore } from "./session-store";
import type {
  CompletedPackRecord,
  SessionRecord,
  StickerFormat,
  StickerItem,
  TelegramSticker
} from "./telegram-types";

export function detectFormat(sticker: TelegramSticker): StickerFormat {
  if (sticker.is_video) return "video";
  if (sticker.is_animated) return "animated";
  return "static";
}

export function stickerSetToItems(
  stickers: TelegramSticker[],
  startPosition = 0
): StickerItem[] {
  return stickers.map((sticker, index) => ({
    file_id: sticker.file_id,
    unique_id: sticker.file_unique_id,
    format: detectFormat(sticker),
    emoji: sticker.emoji || "✨",
    position: startPosition + index
  }));
}

export function validateTitle(text: string): {
  valid: boolean;
  title: string;
  reason?: "empty" | "too_long" | "command";
} {
  const title = text.trim();

  if (!title) {
    return { valid: false, title, reason: "empty" };
  }

  if (title.startsWith("/")) {
    return { valid: false, title, reason: "command" };
  }

  if (Array.from(title).length > 64) {
    return { valid: false, title, reason: "too_long" };
  }

  return { valid: true, title };
}

export function parseStickerPackLink(text: string): string | null {
  const value = text.trim();

  const linkMatch = value.match(
    /^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/addstickers\/([A-Za-z0-9_]+)(?:\?.*)?$/i
  );

  if (linkMatch) {
    return linkMatch[1];
  }

  if (/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value)) {
    return value;
  }

  return null;
}

export function createPackName(
  userId: number,
  botUsername: string,
  now = Date.now(),
  randomHex = randomHexString()
): string {
  const bot = botUsername.replace(/^@/, "").toLowerCase();
  const timestamp = now.toString(36);
  const random = randomHex.slice(0, 6);
  const name = `p${userId}_${timestamp}_${random}_by_${bot}`;

  if (name.length > 64) {
    throw new Error("Generated sticker pack name is too long");
  }

  return name;
}

export function groupStickersByFormat(
  stickers: StickerItem[]
): Record<StickerFormat, StickerItem[]> {
  const result: Record<StickerFormat, StickerItem[]> = {
    static: [],
    animated: [],
    video: []
  };

  for (const [index, sticker] of stickers.entries()) {
    result[sticker.format].push(sticker);
  }

  return result;
}

export async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let firstError: unknown = null;

  async function consume(): Promise<void> {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      try {
        results[index] = await worker(items[index], index);
      } catch (error) {
        firstError ??= error;
      }
    }
  }

  await Promise.all(
    Array.from(
      { length: Math.min(concurrency, items.length) },
      () => consume()
    )
  );

  if (firstError !== null) {
    throw firstError;
  }

  return results;
}

export class PackBuilder {
  constructor(
    private readonly api: TelegramApi,
    private readonly store: SessionStore,
    private readonly botUsername: string
  ) {}

  async build(session: SessionRecord): Promise<CompletedPackRecord[]> {
    const stickers = this.store.getStickers();
    if (stickers.length === 0) {
      throw new Error("No stickers to build");
    }

    let parts = this.store.getPackParts();
    if (
      parts.length === 0 ||
      parts.some(part => part.format !== "mixed")
    ) {
      const packName =
        session.mode === "append"
          ? session.target_pack_name
          : createPackName(session.user_id, this.botUsername);

      if (!packName) {
        throw new Error("Target sticker pack is missing");
      }

      this.store.preparePackParts(
        session.collection_id,
        [{
          format: "mixed",
          packName,
          stickerCount: stickers.length
        }]
      );

      parts = this.store.getPackParts();
    }

    const completed: CompletedPackRecord[] = [];

    for (const part of parts) {
      if (part.status === "completed") {
        const existing = this.store.getCompletedPacks(100)
          .find(pack => pack.pack_name === part.pack_name);
        if (existing) {
          completed.push(existing);
          continue;
        }
      }

      const pack = await this.buildPart(
        session,
        part.pack_name
      );
      completed.push(pack);
    }

    this.store.setPhase("completed");
    return completed;
  }

  private async buildPart(
    session: SessionRecord,
    packName: string
  ): Promise<CompletedPackRecord> {
    const stickers = this.store.getStickers();
    if (stickers.length === 0) {
      throw new Error("Pack part has no stickers");
    }

    this.store.updatePackPart("mixed", {
      status: "creating",
      errorCode: null,
      errorMessage: null
    });

    const set = await this.ensureStickerSet(
      session,
      packName,
      stickers
    );
    const existing = new Set(
      set.stickers.map(sticker => sticker.file_unique_id)
    );

    const pending = stickers.filter(
      sticker => !existing.has(sticker.unique_id)
    );

    await runWithConcurrency(
      pending,
      20,
      async (sticker) => {
        await this.api.addStickerToSet(
          session.user_id,
          packName,
          {
            sticker: sticker.file_id,
            format: sticker.format,
            emoji_list: [sticker.emoji]
          }
        );

        existing.add(sticker.unique_id);
        this.store.updatePackPart("mixed", {
          nextIndex: sticker.position + 1
        });
      }
    );

    for (const [index, sticker] of stickers.entries()) {
      if (existing.has(sticker.unique_id)) {
        this.store.updatePackPart("mixed", {
          nextIndex: index + 1
        });
      }
    }

    const completed: CompletedPackRecord = {
      pack_name: packName,
      collection_id: session.collection_id,
      title: session.title ?? "Sticker Pack",
      format: "mixed",
      sticker_count: existing.size,
      link: `https://t.me/addstickers/${packName}`,
      created_at: Date.now()
    };

    this.store.saveCompletedPack(completed);
    this.store.updatePackPart("mixed", {
      status: "completed",
      nextIndex: stickers.length,
      errorCode: null,
      errorMessage: null
    });

    return completed;
  }

  private async ensureStickerSet(
    session: SessionRecord,
    packName: string,
    stickers: StickerItem[]
  ) {
    try {
      const set = await this.api.getStickerSet(packName);
      if (set.sticker_type !== "regular") {
        throw new Error("Unexpected sticker set type");
      }
      return set;
    } catch (error) {
      if (
        session.mode === "append" ||
        !isStickerSetNotFound(error)
      ) {
        throw error;
      }
    }

    try {
      await this.api.createNewStickerSet(
        session.user_id,
        packName,
        session.title ?? "Sticker Pack",
        stickers.slice(0, 50).map(sticker => ({
          sticker: sticker.file_id,
          format: sticker.format,
          emoji_list: [sticker.emoji]
        }))
      );
    } catch (error) {
      if (!isAlreadyExists(error)) {
        throw error;
      }
    }

    return this.api.getStickerSet(packName);
  }
}

function isStickerSetNotFound(error: unknown): boolean {
  if (!(error instanceof TelegramApiError)) return false;
  const description = error.message.toLowerCase();
  return (
    error.status === 400 &&
    (
      description.includes("not found") ||
      description.includes("invalid sticker set") ||
      description.includes("stickerset_invalid")
    )
  );
}

function isAlreadyExists(error: unknown): boolean {
  if (!(error instanceof TelegramApiError)) return false;
  const description = error.message.toLowerCase();
  return (
    error.status === 400 &&
    (
      description.includes("already exists") ||
      description.includes("name is occupied") ||
      description.includes("name already")
    )
  );
}

function randomHexString(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return [...bytes]
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");
}
