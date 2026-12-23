import { DurableObject } from "cloudflare:workers";
import {
  PackBuilder,
  detectFormat,
  parseStickerPackLink,
  runWithConcurrency,
  stickerSetToItems,
  validateTitle
} from "./pack-builder";
import { SessionStore } from "./session-store";
import { TelegramApi, TelegramApiError } from "./telegram-api";
import { message } from "./messages";
import {
  adminStatsText,
  adminCollectionsMenu,
  adminConfirmMenu,
  adminDashboardMenu,
  adminDetailMenu,
  adminUsersMenu,
  adminUserDetailMenu,
  addModeMenu,
  backMenu,
  confirmNewPack,
  completedPacksMenu,
  formatCountsText,
  formatLabel,
  helpText,
  mainMenu,
  mainMenuText,
  settingsMenu,
  settingsText,
  successText
} from "./telegram-ui";
import type {
  CompletedPackRecord,
  Env,
  Language,
  SessionRecord,
  StickerItem,
  StickerImportMode,
  TelegramCallbackQuery,
  TelegramMessage,
  TelegramUpdate
} from "./telegram-types";

const BOT_COMMANDS = [
  { command: "start", description: "نمایش منوی اصلی" },
  { command: "newpack", description: "شروع پک جدید" },
  { command: "add", description: "افزودن به پک موجود" },
  { command: "done", description: "ساخت فوری پک" },
  { command: "cancel", description: "لغو جمع‌آوری" },
  { command: "count", description: "آمار استیکرها" },
  { command: "mypacks", description: "پک‌های ساخته‌شده" },
  { command: "export", description: "خروجی تاریخچه پک‌ها" },
  { command: "help", description: "راهنما" },
  { command: "settings", description: "تنظیمات" },
  { command: "status", description: "وضعیت فعلی" },
  { command: "admin", description: "پنل مدیریت ادمین" }
];

interface StatsUserRow {
  user_id: number;
  username: string | null;
  first_seen_at: number;
  last_seen_at: number;
  collection_count: number;
  pack_count: number;
  sticker_count: number;
}

interface StatsCollectionRow {
  collection_id: string;
  user_id: number;
  username: string | null;
  title: string;
  recorded_at: number;
  pack_count: number;
  sticker_count: number;
  static_count: number;
  animated_count: number;
  video_count: number;
  packs_json: string;
  stickers_json: string;
}

interface AdminSnapshot {
  session: SessionRecord | null;
  stickers: StickerItem[];
  completed_packs: CompletedPackRecord[];
}

export class StickerSession extends DurableObject<Env> {
  private readonly store: SessionStore;
  private readonly api: TelegramApi;
  private readonly packBuilder: PackBuilder;

  constructor(
    ctx: DurableObjectState<Env>,
    env: Env
  ) {
    super(ctx, env);
    this.store = new SessionStore(ctx.storage);
    this.api = new TelegramApi(env);
    this.packBuilder = new PackBuilder(
      this.api,
      this.store,
      env.BOT_USERNAME
    );

    ctx.blockConcurrencyWhile(async () => {
      this.store.initialize();
      await this.store.migrateLegacySession();

      const session = this.store.getSession();
      if (!session) return;

      if (
        session.phase === "collecting" &&
        this.store.getStickerCount() > 0
      ) {
        await ctx.storage.setAlarm(
          Math.max(
            session.last_activity + 10_000,
            Date.now() + 1_000
          )
        );
      } else if (
        session.phase === "finalizing" ||
        session.phase === "creating" ||
        session.phase === "completed"
      ) {
        await ctx.storage.setAlarm(Date.now() + 1_000);
      }
    });
  }

  async fetch(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      if (url.pathname === "/admin") {
        const secret = request.headers.get("X-Admin-Secret");
        if (!safeSecretCompare(secret, this.env.WEBHOOK_SECRET)) {
          return new Response("Unauthorized", { status: 401 });
        }

        const body = await request.json() as {
          action: "get" | "delete" | "delete_collection";
          collection_id?: string;
        };

        if (body.action === "get") {
          return Response.json(this.store.getAdminSnapshot());
        }
        if (body.action === "delete") {
          this.store.clearUserData();
          return new Response("OK");
        }
        if (
          body.action === "delete_collection" &&
          body.collection_id
        ) {
          this.store.deleteCollection(body.collection_id);
          return new Response("OK");
        }

        return new Response("Invalid action", { status: 400 });
      }

      const update = await request.json() as TelegramUpdate;

      if (!this.store.claimUpdate(update.update_id)) {
        return new Response("OK");
      }

      try {
        await this.handleUpdate(update);
        this.store.markUpdateProcessed(update.update_id);
      } catch (error) {
        this.store.releaseUpdate(update.update_id);
        throw error;
      }

      return new Response("OK");
    } catch (error) {
      logError("durable_object_request_failed", error);
      return new Response("Internal Error", { status: 500 });
    }
  }

  async alarm(): Promise<void> {
    const session = this.store.getSession();
    if (!session) {
      return;
    }

    if (
      session.phase === "finalizing" ||
      session.phase === "creating" ||
      session.phase === "completed"
    ) {
      await this.finishCollection(undefined, true);
      return;
    }

    if (
      session.phase !== "collecting" ||
      this.store.getStickerCount() === 0
    ) {
      return;
    }

    const remaining =
      session.last_activity + 10_000 - Date.now();

    if (remaining > 0) {
      await this.ctx.storage.setAlarm(Date.now() + remaining);
      return;
    }

    await this.finishCollection();
  }

  private async handleUpdate(update: TelegramUpdate): Promise<void> {
    const userId =
      update.message?.from?.id ??
      update.callback_query?.from.id;
    const username =
      update.message?.from?.username ??
      update.callback_query?.from.username;
    if (userId) {
      await this.touchStats(userId, username);
    }

    if (update.message) {
      await this.handleMessage(update.message);
      return;
    }

    if (update.callback_query) {
      await this.handleCallbackQuery(update.callback_query);
    }
  }

  private async touchStats(
    userId: number,
    username?: string
  ): Promise<void> {
    try {
      const stub = this.env.STATS.get(
        this.env.STATS.idFromName("global")
      );
      const response = await stub.fetch(
        "https://stats.internal/touch",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "touch",
            user_id: userId,
            username
          })
        }
      );
      if (!response.ok) throw new Error("Stats touch failed");
    } catch (error) {
      logError("stats_touch_failed", error);
    }
  }

  private async handleMessage(message: TelegramMessage): Promise<void> {
    const userId = message.from?.id;
    const chatId = message.chat.id;

    if (!userId || userId !== chatId) {
      return;
    }

    const text = message.text?.trim() ?? "";
    const command = normalizeCommand(text);

    if (command === "/start") {
      await this.showMainMenu(chatId);
      return;
    }
    if (command === "/newpack") {
      await this.startNewPack(userId, chatId);
      return;
    }
    if (command === "/add") {
      await this.sendMessage(
        chatId,
        "روش افزودن را انتخاب کن:",
        addModeMenu(this.language(chatId))
      );
      return;
    }
    if (command === "/done") {
      await this.finishCollection(chatId);
      return;
    }
    if (command === "/cancel") {
      await this.cancelCollection(chatId);
      return;
    }
    if (command === "/count") {
      await this.showCount(chatId);
      return;
    }
    if (command === "/mypacks") {
      await this.showMyPacks(chatId);
      return;
    }
    if (command === "/export") {
      await this.exportHistory(chatId);
      return;
    }
    if (command === "/admin") {
      await this.showAdminPanel(chatId);
      return;
    }
    if (command === "/help") {
      await this.sendMessage(
        chatId,
        helpText(this.language(chatId)),
        this.back(chatId)
      );
      return;
    }
    if (command === "/settings") {
      await this.showSettings(chatId);
      return;
    }
    if (command === "/status") {
      await this.showStatus(chatId);
      return;
    }

    const session = this.store.getSession();
    if (
      session?.waiting_for_pack_link &&
      text &&
      !text.startsWith("/")
    ) {
      await this.handlePackLink(userId, chatId, text);
      return;
    }

    if (
      session?.waiting_for_title &&
      text &&
      !text.startsWith("/")
    ) {
      await this.setTitle(chatId, text);
      return;
    }

    if (message.sticker) {
      await this.collectSticker(
        userId,
        chatId,
        message.sticker
      );
      return;
    }

    if (text.startsWith("/")) {
      await this.sendMessage(
        chatId,
        this.t(chatId, "unknown_command"),
        this.back(chatId)
      );
      return;
    }

    if (text) {
      await this.sendMessage(
        chatId,
        this.t(chatId, "no_session"),
        this.back(chatId)
      );
    }
  }

  private async handleCallbackQuery(
    query: TelegramCallbackQuery
  ): Promise<void> {
    const chatId = query.message?.chat.id;
    const userId = query.from.id;

    if (!chatId || userId !== chatId) {
      return;
    }

    try {
      await this.api.answerCallbackQuery(query.id);
    } catch (error) {
      logError("answer_callback_query_failed", error);
    }

    if (query.data) {
      if (query.data.startsWith("admin")) {
        await this.handleAdminCallback(chatId, query.data);
        return;
      }

      const completedPack =
        this.store.getCompletedPack(query.data);

      if (completedPack) {
        await this.startAppendToPack(
          userId,
          chatId,
          completedPack
        );
        return;
      }
    }

    switch (query.data) {
      case "main":
        await this.showMainMenu(chatId);
        break;
      case "newpack":
        await this.startNewPack(userId, chatId);
        break;
      case "newpack_confirm":
        await this.resetCollection(userId, chatId);
        break;
      case "add_link":
        await this.sendMessage(
          chatId,
          "روش افزودن را انتخاب کن:",
          addModeMenu(this.language(chatId))
        );
        break;
      case "add_whole":
        await this.startLinkAdd(userId, chatId, "whole");
        break;
      case "add_single":
        await this.startLinkAdd(userId, chatId, "individual");
        break;
      case "done":
        await this.finishCollection(chatId);
        break;
      case "cancel":
        await this.cancelCollection(chatId);
        break;
      case "count":
        await this.showCount(chatId);
        break;
      case "mypacks":
        await this.showMyPacks(chatId);
        break;
      case "export_history":
        await this.exportHistory(chatId);
        break;
      case "help":
        await this.sendMessage(
          chatId,
          helpText(this.language(chatId)),
          this.back(chatId)
        );
        break;
      case "settings":
        await this.showSettings(chatId);
        break;
      case "lang_fa":
        await this.setLanguage(chatId, "fa");
        break;
      case "lang_en":
        await this.setLanguage(chatId, "en");
        break;
      case "status":
        await this.showStatus(chatId);
        break;
      case "set_title":
        await this.requestTitleChange(chatId);
        break;
      default:
        await this.sendMessage(
          chatId,
          this.t(chatId, "unknown_command"),
          this.back(chatId)
        );
    }
  }

  private async showMainMenu(chatId: number): Promise<void> {
    const language = this.language(chatId);
    await this.sendMessage(
      chatId,
      mainMenuText(language),
      mainMenu(language)
    );
  }

  private async startNewPack(
    userId: number,
    chatId: number
  ): Promise<void> {
    const session = this.store.getSession();

    if (
      session &&
      session.phase === "collecting"
    ) {
      await this.sendMessage(
        chatId,
        this.t(chatId, "collection_active"),
        confirmNewPack(this.language(chatId))
      );
      return;
    }

    if (
      session &&
      (session.phase === "finalizing" ||
        session.phase === "creating")
    ) {
      await this.sendMessage(
        chatId,
        this.t(chatId, "pack_in_progress"),
        this.back(chatId)
      );
      return;
    }

    await this.resetCollection(userId, chatId);
  }

  private async startLinkAdd(
    userId: number,
    chatId: number,
    importMode: StickerImportMode
  ): Promise<void> {
    const current = this.store.getSession();

    if (
      current &&
      (current.phase === "finalizing" ||
        current.phase === "creating")
    ) {
      await this.sendMessage(
        chatId,
        this.t(chatId, "pack_in_progress"),
        this.back(chatId)
      );
      return;
    }

    if (current?.phase === "collecting") {
      await this.sendMessage(
        chatId,
        this.t(chatId, "active_collection_append"),
        this.back(chatId)
      );
      return;
    }

    await this.ctx.storage.deleteAlarm();
    this.store.resetSession(userId, chatId, {
      mode: "append",
      importMode,
      waitingForPackLink: true
    });

    await this.sendMessage(
      chatId,
      this.t(chatId, "link_prompt"),
      this.back(chatId)
    );
  }

  private async handlePackLink(
    userId: number,
    chatId: number,
    text: string
  ): Promise<void> {
    const packName = parseStickerPackLink(text);

    if (!packName) {
      await this.sendMessage(
        chatId,
        this.t(chatId, "invalid_link"),
        this.back(chatId)
      );
      return;
    }

    try {
      const set = await this.api.getStickerSet(packName);

      if (set.sticker_type !== "regular") {
        await this.sendMessage(
          chatId,
          this.t(chatId, "pack_not_regular"),
          this.back(chatId)
        );
        return;
      }

      if (set.stickers.length >= 120) {
        await this.sendMessage(
          chatId,
          this.t(chatId, "pack_full"),
          this.back(chatId)
        );
        return;
      }

      const targetPack: CompletedPackRecord = {
        pack_name: set.name,
        collection_id: "",
        title: set.title,
        format: "mixed",
        sticker_count: set.stickers.length,
        link: `https://t.me/addstickers/${set.name}`,
        created_at: Date.now()
      };

      this.store.resetSession(userId, chatId, {
        mode: "append",
        targetPack
      });

      await this.sendMessage(
        chatId,
        this.t(chatId, "pack_found", {
          title: set.title,
          count: set.stickers.length
        }),
        this.back(chatId)
      );
    } catch (error) {
      logError("get_sticker_set_failed", error);
      await this.sendMessage(
        chatId,
        this.t(chatId, "pack_not_found"),
        this.back(chatId)
      );
    }
  }

  private async startAppendToPack(
    userId: number,
    chatId: number,
    pack: CompletedPackRecord
  ): Promise<void> {
    const current = this.store.getSession();

    if (pack.sticker_count >= 120) {
      await this.sendMessage(
        chatId,
        this.t(chatId, "pack_full"),
        this.back(chatId)
      );
      return;
    }

    if (
      current &&
      (current.phase === "finalizing" ||
        current.phase === "creating")
    ) {
      await this.sendMessage(
        chatId,
        this.t(chatId, "pack_in_progress"),
        this.back(chatId)
      );
      return;
    }

    if (current?.phase === "collecting") {
      await this.sendMessage(
        chatId,
        this.t(chatId, "active_collection_append"),
        this.back(chatId)
      );
      return;
    }

    await this.ctx.storage.deleteAlarm();
    this.store.resetSession(userId, chatId, {
      mode: "append",
      targetPack: pack
    });

    await this.sendMessage(
      chatId,
      this.t(chatId, "append_started", { title: pack.title }),
      this.back(chatId)
    );
  }

  private async resetCollection(
    userId: number,
    chatId: number
  ): Promise<void> {
    const current = this.store.getSession();
    if (
      current &&
      (current.phase === "finalizing" ||
        current.phase === "creating")
    ) {
      await this.sendMessage(
        chatId,
        this.t(chatId, "pack_in_progress"),
        this.back(chatId)
      );
      return;
    }

    await this.ctx.storage.deleteAlarm();
    this.store.resetSession(userId, chatId);
    await this.sendMessage(
      chatId,
      this.t(chatId, "title_prompt")
    );
  }

  private async setTitle(
    chatId: number,
    text: string
  ): Promise<void> {
    const result = validateTitle(text);

    if (!result.valid) {
      if (result.reason === "too_long") {
        await this.sendMessage(
          chatId,
          this.t(chatId, "title_too_long")
        );
      } else if (result.reason === "command") {
        await this.sendMessage(
          chatId,
          this.t(chatId, "title_command")
        );
      } else {
        await this.sendMessage(
          chatId,
          this.t(chatId, "title_empty")
        );
      }
      return;
    }

    this.store.setTitle(result.title);
    await this.sendMessage(
      chatId,
      this.t(chatId, "title_saved", { title: result.title }),
      this.back(chatId)
    );
  }

  private async requestTitleChange(chatId: number): Promise<void> {
    const session = this.store.getSession();

    if (
      !session ||
      session.phase !== "collecting"
    ) {
      await this.sendMessage(
        chatId,
        this.t(chatId, "no_session"),
        this.back(chatId)
      );
      return;
    }

    if (session.mode === "append") {
      await this.sendMessage(
        chatId,
        this.t(chatId, "title_change_forbidden"),
        this.back(chatId)
      );
      return;
    }

    this.store.setWaitingForTitle();
    await this.sendMessage(
      chatId,
      this.t(chatId, "title_change_prompt")
    );
  }

  private async collectSticker(
    userId: number,
    chatId: number,
    sticker: NonNullable<TelegramMessage["sticker"]>
  ): Promise<void> {
    const session = this.store.getSession();

    if (!session) {
      await this.sendMessage(
        chatId,
        this.t(chatId, "no_session"),
        this.back(chatId)
      );
      return;
    }

    if (session.waiting_for_title || !session.title) {
      await this.sendMessage(
        chatId,
        this.t(chatId, "no_title"),
        this.back(chatId)
      );
      return;
    }

    if (session.phase !== "collecting") {
      await this.sendMessage(
        chatId,
        this.t(chatId, "pack_in_progress"),
        this.back(chatId)
      );
      return;
    }

    if (
      session.mode === "append" &&
      session.import_mode === "individual"
    ) {
      await this.addStickerIndividually(
        session,
        chatId,
        sticker
      );
      return;
    }

    if (sticker.type && sticker.type !== "regular") {
      await this.sendMessage(
        chatId,
        this.t(chatId, "sticker_not_regular"),
        this.back(chatId)
      );
      return;
    }

    if (
      sticker.set_name &&
      session.import_mode === "whole"
    ) {
      await this.importStickerSet(
        chatId,
        session,
        sticker.set_name
      );
      return;
    }

    const format = detectFormat(sticker);
    const counts = this.store.getFormatCounts();
    const collectionCount = this.store.getStickerCount();
    const existingCount = session.mode === "append"
      ? session.target_pack_sticker_count ?? 0
      : 0;
    const reachedLimit = session.mode === "append"
      ? existingCount + collectionCount >= 120
      : counts[format] >= 120;

    if (reachedLimit) {
      await this.sendMessage(
        chatId,
        this.t(chatId, "limit_reached"),
        this.back(chatId)
      );
      return;
    }

    const item: StickerItem = {
      file_id: sticker.file_id,
      unique_id: sticker.file_unique_id,
      format,
      emoji: sticker.emoji || "✨",
      position: collectionCount
    };

    if (!this.store.addSticker(item)) {
      await this.sendMessage(
        chatId,
        this.t(chatId, "duplicate_sticker"),
        this.back(chatId)
      );
      return;
    }

    await this.ctx.storage.setAlarm(Date.now() + 10_000);

    const updatedCounts = this.store.getFormatCounts();
    await this.sendMessage(
      chatId,
      this.t(chatId, "sticker_added", {
        count: updatedCounts.total,
        format: formatLabel(item.format, this.language(chatId))
      }),
      this.back(chatId)
    );
  }

  private async addStickerIndividually(
    session: SessionRecord,
    chatId: number,
    sticker: NonNullable<TelegramMessage["sticker"]>
  ): Promise<void> {
    if (sticker.type && sticker.type !== "regular") {
      await this.sendMessage(
        chatId,
        this.t(chatId, "sticker_not_regular"),
        this.back(chatId)
      );
      return;
    }

    const targetPackName = session.target_pack_name;
    if (!targetPackName) {
      throw new Error("Target sticker pack is missing");
    }

    const existingCount =
      session.target_pack_sticker_count ?? 0;
    if (existingCount >= 120) {
      await this.sendMessage(
        chatId,
        this.t(chatId, "limit_reached"),
        this.back(chatId)
      );
      return;
    }

    const format = detectFormat(sticker);
    const item: StickerItem = {
      file_id: sticker.file_id,
      unique_id: sticker.file_unique_id,
      format,
      emoji: sticker.emoji || "✨",
      position: existingCount
    };

    try {
      await this.api.addStickerToSet(
        session.user_id,
        targetPackName,
        {
          sticker: item.file_id,
          format: item.format,
          emoji_list: [item.emoji]
        }
      );
    } catch (error) {
      if (isDuplicateStickerError(error)) {
        await this.sendMessage(
          chatId,
          this.t(chatId, "duplicate_sticker"),
          this.back(chatId)
        );
        return;
      }
      throw error;
    }

    const updated = this.store.incrementTargetPackStickerCount();
    await this.sendMessage(
      chatId,
      this.t(chatId, "sticker_added", {
        count: updated.target_pack_sticker_count ?? 1,
        format: formatLabel(item.format, this.language(chatId))
      }),
      this.back(chatId)
    );
  }

  private async importStickerSet(
    chatId: number,
    session: SessionRecord,
    setName: string
  ): Promise<void> {
    await this.sendMessage(
      chatId,
      this.t(chatId, "pack_importing", {
        title: setName
      }),
      this.back(chatId)
    );

    try {
      const set = await this.api.getStickerSet(setName);

      if (set.sticker_type !== "regular") {
        await this.sendMessage(
          chatId,
          this.t(chatId, "pack_not_regular"),
          this.back(chatId)
        );
        return;
      }

      const currentCount = this.store.getStickerCount();
      const existingCount = session.mode === "append"
        ? session.target_pack_sticker_count ?? 0
        : 0;
      const remaining = Math.max(
        0,
        120 - existingCount - currentCount
      );

      if (remaining === 0) {
        await this.sendMessage(
          chatId,
          this.t(chatId, "limit_reached"),
          this.back(chatId)
        );
        return;
      }

      const candidates = stickerSetToItems(
        set.stickers,
        currentCount
      ).slice(0, remaining);
      const result = this.store.addStickers(candidates);

      if (result.added > 0) {
        if (
          session.mode === "append" &&
          session.import_mode === "whole"
        ) {
          await this.finishCollection(chatId);
          return;
        }

        await this.ctx.storage.setAlarm(Date.now() + 10_000);
      }

      await this.sendMessage(
        chatId,
        this.t(chatId, "pack_imported", {
          added: result.added,
          title: set.title,
          duplicates: result.duplicates,
          omitted: set.stickers.length - candidates.length
        }),
        this.back(chatId)
      );
    } catch (error) {
      logError("pack_import_failed", error);
      await this.sendMessage(
        chatId,
        this.t(chatId, "pack_import_failed"),
        this.back(chatId)
      );
    }
  }

  private async finishCollection(
    chatId?: number,
    recover = false
  ): Promise<void> {
    const session = this.store.getSession();

    if (!session) {
      await this.sendMessage(
        chatId ?? 0,
        this.t(chatId ?? 0, "no_active_collection"),
        this.back(chatId ?? 0)
      );
      return;
    }

    if (
      !recover &&
      (session.phase === "finalizing" ||
        session.phase === "creating")
    ) {
      await this.sendMessage(
        session.chat_id,
        this.t(session.chat_id, "pack_in_progress"),
        this.back(session.chat_id)
      );
      return;
    }

    if (session.phase === "completed") {
      await this.sendCompletedResult(session);
      return;
    }

    if (!session.title) {
      await this.sendMessage(
        session.chat_id,
        this.t(session.chat_id, "no_title"),
        this.back(session.chat_id)
      );
      return;
    }

    if (this.store.getStickerCount() === 0) {
      await this.sendMessage(
        session.chat_id,
        this.t(session.chat_id, "no_stickers"),
        this.back(session.chat_id)
      );
      return;
    }

    this.store.setPhase("finalizing");
    await this.ctx.storage.deleteAlarm();

    await this.sendMessage(
      session.chat_id,
      session.mode === "append"
        ? this.t(session.chat_id, "building", {
            count: this.store.getStickerCount()
          })
        : this.t(session.chat_id, "building", {
            count: this.store.getStickerCount()
          })
    );

    try {
      const creatingSession = this.store.setPhase("creating");
      const completed = await this.packBuilder.build(creatingSession);
      await this.recordStats(creatingSession, completed);
      const completedSession = this.store.getSession();

      if (!completedSession) {
        throw new Error("Session disappeared during pack creation");
      }

      await this.sendMessage(
        completedSession.chat_id,
        successText(
          this.language(completedSession.chat_id),
          completedSession.title ?? "Sticker Pack",
          completed
        ),
        this.back(completedSession.chat_id)
      );

      this.store.markSuccessSent();
      this.store.clearSession();
      await this.ctx.storage.deleteAlarm();
    } catch (error) {
      const code =
        error instanceof TelegramApiError
          ? error.code
          : "INTERNAL_ERROR";

      this.store.setPhase("failed", code, "Pack creation failed");
      logError("pack_creation_failed", error);

      await this.sendMessage(
        session.chat_id,
        this.t(session.chat_id, "build_failed"),
        this.back(session.chat_id)
      );
    }
  }

  private async sendCompletedResult(
    session: SessionRecord
  ): Promise<void> {
    const packs = this.store.getCompletedPacks(20);

    if (session.success_sent) {
      this.store.clearSession();
      await this.ctx.storage.deleteAlarm();
      return;
    }

    await this.sendMessage(
      session.chat_id,
      successText(
        this.language(session.chat_id),
        session.title ?? "Sticker Pack",
        packs
      ),
      this.back(session.chat_id)
    );
    this.store.markSuccessSent();
    this.store.clearSession();
    await this.ctx.storage.deleteAlarm();
  }

  private async recordStats(
    session: SessionRecord,
    completed: CompletedPackRecord[]
  ): Promise<void> {
    const counts = this.store.getFormatCounts();

    try {
      const stub = this.env.STATS.get(
        this.env.STATS.idFromName("global")
      );
      const response = await stub.fetch(
        "https://stats.internal/record",
        {
          method: "POST",
          body: JSON.stringify({
            action: "record",
            user_id: session.user_id,
            collection_id: session.collection_id,
            title: session.title,
            sticker_count: counts.total,
            pack_count: completed.length,
            static_count: counts.static,
            animated_count: counts.animated,
            video_count: counts.video,
            packs: completed,
            stickers: this.store.getStickers()
          })
        }
      );

      if (!response.ok) {
        throw new Error("Stats record failed");
      }
    } catch (error) {
      logError("stats_record_failed", error);
    }
  }

  private async cancelCollection(chatId: number): Promise<void> {
    const session = this.store.getSession();

    if (
      session &&
      (session.phase === "finalizing" ||
        session.phase === "creating")
    ) {
      await this.sendMessage(
        chatId,
        this.t(chatId, "pack_in_progress"),
        this.back(chatId)
      );
      return;
    }

    if (!session) {
      await this.sendMessage(
        chatId,
        this.t(chatId, "no_collection_cancel"),
        this.back(chatId)
      );
      return;
    }

    this.store.clearSession();
    await this.ctx.storage.deleteAlarm();
    await this.sendMessage(
      chatId,
      this.t(chatId, "collection_cancelled"),
      this.back(chatId)
    );
  }

  private async showCount(chatId: number): Promise<void> {
    const session = this.store.getSession();
    if (!session) {
      await this.sendMessage(
        chatId,
        this.t(chatId, "no_active_collection"),
        this.back(chatId)
      );
      return;
    }

    const counts = this.store.getFormatCounts();
    await this.sendMessage(
      chatId,
      formatCountsText(
        this.language(chatId),
        counts.total,
        counts.static,
        counts.animated,
        counts.video
      ),
      this.back(chatId)
    );
  }

  private async showMyPacks(chatId: number): Promise<void> {
    const packs = this.store.getCompletedPacks(20);

    if (packs.length === 0) {
      await this.sendMessage(
        chatId,
        this.t(chatId, "no_packs"),
        this.back(chatId)
      );
      return;
    }

    const lines = packs.map(pack =>
      `${formatLabel(pack.format, this.language(chatId))} — ${pack.title}\n${pack.link}`
    );

    await this.sendMessage(
      chatId,
      this.t(chatId, "pack_list", {
        packs: lines.join("\n\n")
      }),
      completedPacksMenu(packs, this.language(chatId))
    );
  }

  private async showSettings(chatId: number): Promise<void> {
    const language = this.language(chatId);
    await this.sendMessage(
      chatId,
      settingsText(language),
      settingsMenu(language)
    );
  }

  private async exportHistory(chatId: number): Promise<void> {
    const packs = this.store.getCompletedPacks(100);

    if (packs.length === 0) {
      await this.sendMessage(
        chatId,
        this.t(chatId, "export_empty"),
        this.back(chatId)
      );
      return;
    }

    const content = JSON.stringify({
      exported_at: new Date().toISOString(),
      total_packs: packs.length,
      packs
    }, null, 2);

    await this.api.sendDocument(
      chatId,
      `sticker-history-${Date.now()}.json`,
      content
    );

    await this.sendMessage(
      chatId,
      this.t(chatId, "export_sent"),
      this.back(chatId)
    );
  }

  private async handleAdminCallback(
    chatId: number,
    data: string
  ): Promise<void> {
    if (!this.isAdmin(chatId)) {
      await this.sendMessage(
        chatId,
        this.t(chatId, "admin_unauthorized"),
        this.back(chatId)
      );
      return;
    }

    if (data === "admin") {
      await this.showAdminPanel(chatId);
      return;
    }
    if (data === "admin_users") {
      await this.showAdminUsers(chatId, 1);
      return;
    }
    if (data.startsWith("admin_users_")) {
      await this.showAdminUsers(
        chatId,
        Number(data.slice("admin_users_".length))
      );
      return;
    }
    if (data === "admin_collections") {
      await this.showAdminCollections(chatId, 1);
      return;
    }
    if (data.startsWith("admin_collections_")) {
      await this.showAdminCollections(
        chatId,
        Number(data.slice("admin_collections_".length))
      );
      return;
    }
    if (data.startsWith("admin_user_")) {
      await this.showAdminUser(
        chatId,
        Number(data.slice("admin_user_".length))
      );
      return;
    }
    if (data.startsWith("admin_col_")) {
      await this.showAdminCollection(
        chatId,
        data.slice("admin_col_".length)
      );
      return;
    }
    if (data.startsWith("admin_delete_user_")) {
      await this.showAdminDeleteConfirmation(
        chatId,
        "user",
        Number(data.slice("admin_delete_user_".length))
      );
      return;
    }
    if (data.startsWith("admin_delete_col_")) {
      await this.showAdminDeleteConfirmation(
        chatId,
        "collection",
        data.slice("admin_delete_col_".length)
      );
      return;
    }
    if (data.startsWith("admin_confirm_user_")) {
      await this.deleteAdminUser(
        chatId,
        Number(data.slice("admin_confirm_user_".length))
      );
      return;
    }
    if (data.startsWith("admin_confirm_col_")) {
      await this.deleteAdminCollection(
        chatId,
        data.slice("admin_confirm_col_".length)
      );
      return;
    }
    if (data.startsWith("admin_export_user_")) {
      await this.exportAdminUser(
        chatId,
        Number(data.slice("admin_export_user_".length))
      );
      return;
    }
    if (data.startsWith("admin_export_col_")) {
      await this.exportAdminCollection(
        chatId,
        data.slice("admin_export_col_".length)
      );
      return;
    }
    if (data.startsWith("admin_view_col_")) {
      await this.viewAdminCollectionStickers(
        chatId,
        data.slice("admin_view_col_".length)
      );
      return;
    }

    await this.sendMessage(
      chatId,
      this.t(chatId, "unknown_command"),
      adminDashboardMenu()
    );
  }

  private async showAdminPanel(chatId: number): Promise<void> {
    if (!this.isAdmin(chatId)) {
      await this.sendMessage(
        chatId,
        this.t(chatId, "admin_unauthorized"),
        this.back(chatId)
      );
      return;
    }

    const stats = await this.fetchStats("get") as {
      users: number;
      collections: number;
      packs: number;
      stickers: number;
      static: number;
      animated: number;
      video: number;
    };

    await this.sendMessage(
      chatId,
      "🛡 پنل مدیریت ربات\n\n" +
        adminStatsText(this.language(chatId), stats),
      adminDashboardMenu()
    );
  }

  private async showAdminUsers(
    chatId: number,
    page: number
  ): Promise<void> {
    const result = await this.fetchStats("list_users", {
      page: Number.isFinite(page) ? page : 1
    }) as {
      users: StatsUserRow[];
      page: number;
      pages: number;
    };

    await this.sendMessage(
      chatId,
      `👥 کاربران ربات\n\nصفحه ${result.page}/${result.pages}`,
      adminUsersMenu(result.users, result.page, result.pages)
    );
  }

  private async showAdminUser(
    chatId: number,
    userId: number
  ): Promise<void> {
    const result = await this.fetchStats("get_user", {
      user_id: userId
    }) as {
      user: StatsUserRow | null;
      collections: StatsCollectionRow[];
    };

    if (!result.user) {
      await this.sendMessage(
        chatId,
        "یوزر پیدا نشد.",
        adminDashboardMenu()
      );
      return;
    }

    const snapshot =
      await this.fetchUserAdmin(userId, { action: "get" }) as
        AdminSnapshot;
    const active = snapshot.session;
    const activeText = active
      ? `\nفعلی: ${active.phase} • ${snapshot.stickers.length} استیکر` +
        (active.title ? ` • ${active.title}` : "")
      : "\nفعلی: هیچ collection فعالی";

    const username =
      result.user.username ??
      await this.lookupUsername(userId);
    if (username && !result.user.username) {
      await this.fetchStats("set_username", {
        user_id: userId,
        username
      });
    }

    const packs = snapshot.completed_packs.length
      ? snapshot.completed_packs
      : result.collections.flatMap(collection =>
          parseJsonArray(collection.packs_json) as
            CompletedPackRecord[]
        );
    const packLines = packs.slice(0, 8).map(pack =>
      `• ${pack.title} — ${pack.sticker_count} استیکر\n${pack.link}`
    );
    const collectionLines = packs.slice(0, 8).map(
      pack =>
        `• ${pack.title || "بدون عنوان"} — ` +
        `${pack.sticker_count} استیکر`
    );

    await this.sendMessage(
      chatId,
      `👤 یوزر ${userId}\n\n` +
        `نام یوزر: ${username ? `@${username}` : "نامشخص"}\n` +
        `مجموعه‌ها: ${result.user.collection_count}\n` +
        `پک‌ها: ${result.user.pack_count}\n` +
        `استیکرها: ${result.user.sticker_count}\n` +
        `اولین فعالیت: ${formatTimestamp(result.user.first_seen_at)}\n` +
        `آخرین فعالیت: ${formatTimestamp(result.user.last_seen_at)}\n` +
        `تاریخچه تکمیل‌شده: ${snapshot.completed_packs.length}` +
        activeText +
        (collectionLines.length
          ? `\n\nمجموعه‌های ثبت‌شده:\n${collectionLines.join("\n")}`
          : "\n\nمجموعه ثبت‌شده‌ای برای این یوزر وجود ندارد.") +
        (packLines.length
          ? `\n\nپک‌های ساخته‌شده:\n${packLines.join("\n\n")}`
          : ""),
      adminUserDetailMenu(userId, packs)
    );
  }

  private async showAdminCollections(
    chatId: number,
    page: number
  ): Promise<void> {
    const result = await this.fetchStats("list_collections", {
      page: Number.isFinite(page) ? page : 1
    }) as {
      collections: StatsCollectionRow[];
      page: number;
      pages: number;
    };

    const userIds = [
      ...new Set(result.collections.map(collection =>
        collection.user_id ||
        parseCollectionUserId(collection.collection_id)
      ).filter((userId): userId is number => userId !== null))
    ];
    const snapshots = await runWithConcurrency(
      userIds,
      8,
      async userId => ({
        userId,
        snapshot: await this.fetchUserAdmin(userId, {
          action: "get"
        }) as AdminSnapshot
      })
    );
    const snapshotByUser = new Map(
      snapshots.map(result => [result.userId, result.snapshot])
    );

    const enrichedCollections = result.collections.map(collection => {
      const userId =
        collection.user_id ||
        parseCollectionUserId(collection.collection_id);
      const snapshot = userId
        ? snapshotByUser.get(userId)
        : undefined;
      const storedPacks = parseJsonArray(
        collection.packs_json
      ) as CompletedPackRecord[];
      const completedPack =
        snapshot?.completed_packs.find(pack =>
          pack.collection_id === collection.collection_id
        ) ??
        storedPacks.find(pack =>
          pack.collection_id === collection.collection_id
        );
      const activeSession =
        snapshot?.session?.collection_id === collection.collection_id
          ? snapshot.session
          : null;

      return {
        ...collection,
        title:
          collection.title ||
          completedPack?.title ||
          activeSession?.title ||
          "",
        sticker_count:
          collection.sticker_count ||
          completedPack?.sticker_count ||
          (activeSession ? snapshot?.stickers.length ?? 0 : 0)
      };
    });

    await this.sendMessage(
      chatId,
      `🎨 مجموعه‌های ثبت‌شده\n\nصفحه ${result.page}/${result.pages}`,
      adminCollectionsMenu(
        enrichedCollections,
        result.page,
        result.pages
      )
    );
  }

  private async showAdminCollection(
    chatId: number,
    collectionId: string
  ): Promise<void> {
    const collection = await this.fetchStats(
      "get_collection",
      { collection_id: collectionId }
    ) as StatsCollectionRow | null;

    const parsedUserId = parseCollectionUserId(collectionId);
    const snapshot = parsedUserId
      ? await this.fetchUserAdmin(parsedUserId, {
          action: "get"
        }) as AdminSnapshot
      : null;
    const storedPacks = collection
      ? parseJsonArray(collection.packs_json) as
        CompletedPackRecord[]
      : [];
    const completedPack =
      snapshot?.completed_packs.find(pack =>
        pack.collection_id === collectionId
      ) ??
      storedPacks.find(pack =>
        pack.collection_id === collectionId
      );

    if (!collection && !completedPack) {
      await this.sendMessage(
        chatId,
        "مجموعه پیدا نشد.",
        adminDashboardMenu()
      );
      return;
    }

    let stickers = collection
      ? parseJsonArray(collection.stickers_json) as StickerItem[]
      : snapshot?.session?.collection_id === collectionId
        ? snapshot.stickers
        : [];

    if (
      stickers.length === 0 &&
      completedPack
    ) {
      const set = await this.api.getStickerSet(
        completedPack.pack_name
      );
      stickers = stickerSetToItems(set.stickers, 0);
    }
    const preview = stickers.slice(0, 12).map(sticker =>
      `#${sticker.position + 1} ${sticker.format} ${sticker.emoji}`
    ).join("\n");

    const userId = collection?.user_id || parsedUserId || 0;
    const username =
      collection?.username ??
      (userId ? await this.lookupUsername(userId) : null);

    await this.sendMessage(
      chatId,
      `🎨 مجموعه ${completedPack?.title || collection?.title || "بدون عنوان"}\n\n` +
        `ID: ${collectionId}\n` +
        `یوزر: ${username ? `@${username}` : userId || "نامشخص"}\n` +
        `تاریخ: ${formatTimestamp(
          collection?.recorded_at ?? completedPack?.created_at ?? 0
        )}\n` +
        `پک‌ها: ${collection?.pack_count || (completedPack ? 1 : 0)}\n` +
        `استیکرها: ${collection?.sticker_count || completedPack?.sticker_count || stickers.length}\n` +
        `Static: ${collection?.static_count ?? 0} • ` +
        `Animated: ${collection?.animated_count ?? 0} • ` +
        `Video: ${collection?.video_count ?? 0}\n` +
        (completedPack ? `لینک: ${completedPack.link}\n` : "") +
        "\n" +
        (preview || "استیکری ثبت نشده است."),
      adminDetailMenu("collection", collectionId)
    );
  }

  private async showAdminDeleteConfirmation(
    chatId: number,
    kind: "user" | "collection",
    id: number | string
  ): Promise<void> {
    await this.sendMessage(
      chatId,
      kind === "user"
        ? `⚠️ همه داده‌های یوزر ${id} حذف شود؟`
        : `⚠️ مجموعه ${id} حذف شود؟`,
      adminConfirmMenu(kind, id)
    );
  }

  private async deleteAdminUser(
    chatId: number,
    userId: number
  ): Promise<void> {
    await this.fetchUserAdmin(userId, { action: "delete" });
    await this.fetchStats("delete_user", { user_id: userId });
    await this.sendMessage(
      chatId,
      `✅ داده‌های یوزر ${userId} حذف شد.`,
      adminDashboardMenu()
    );
  }

  private async deleteAdminCollection(
    chatId: number,
    collectionId: string
  ): Promise<void> {
    const collection = await this.fetchStats(
      "get_collection",
      { collection_id: collectionId }
    ) as StatsCollectionRow | null;
    if (!collection) {
      await this.sendMessage(
        chatId,
        "مجموعه پیدا نشد.",
        adminDashboardMenu()
      );
      return;
    }

    await this.fetchUserAdmin(collection.user_id, {
      action: "delete_collection",
      collection_id: collectionId
    });
    await this.fetchStats("delete_collection", {
      collection_id: collectionId
    });
    await this.sendMessage(
      chatId,
      `✅ مجموعه ${collectionId} حذف شد.`,
      adminDashboardMenu()
    );
  }

  private async exportAdminUser(
    chatId: number,
    userId: number
  ): Promise<void> {
    const stats = await this.fetchStats("get_user", {
      user_id: userId
    });
    const snapshot = await this.fetchUserAdmin(userId, {
      action: "get"
    });
    await this.api.sendDocument(
      chatId,
      `admin-user-${userId}-${Date.now()}.json`,
      JSON.stringify({ stats, snapshot }, null, 2)
    );
  }

  private async exportAdminCollection(
    chatId: number,
    collectionId: string
  ): Promise<void> {
    const collection = await this.fetchStats(
      "get_collection",
      { collection_id: collectionId }
    );
    await this.api.sendDocument(
      chatId,
      `admin-collection-${Date.now()}.json`,
      JSON.stringify(collection, null, 2)
    );
  }

  private async viewAdminCollectionStickers(
    chatId: number,
    collectionId: string
  ): Promise<void> {
    const collection = await this.fetchStats(
      "get_collection",
      { collection_id: collectionId }
    ) as StatsCollectionRow | null;

    const parsedUserId = parseCollectionUserId(collectionId);
    const snapshot = parsedUserId
      ? await this.fetchUserAdmin(parsedUserId, {
          action: "get"
        }) as AdminSnapshot
      : null;
    const completedPack = snapshot?.completed_packs.find(
      pack => pack.collection_id === collectionId
    );

    if (!collection && !completedPack) {
      await this.sendMessage(
        chatId,
        "مجموعه پیدا نشد.",
        adminDashboardMenu()
      );
      return;
    }

    let stickers = collection
      ? parseJsonArray(collection.stickers_json) as StickerItem[]
      : snapshot?.session?.collection_id === collectionId
        ? snapshot.stickers
        : [];

    if (
      stickers.length === 0 &&
      completedPack
    ) {
      const set = await this.api.getStickerSet(
        completedPack.pack_name
      );
      stickers = stickerSetToItems(set.stickers, 0);
    }
    if (stickers.length === 0) {
      await this.sendMessage(
        chatId,
        "این مجموعه استیکر ذخیره‌شده‌ای ندارد.",
        adminDetailMenu("collection", collectionId)
      );
      return;
    }

    await this.sendMessage(
      chatId,
      `▶️ در حال ارسال ${stickers.length} استیکر مجموعه «${completedPack?.title || collection?.title || "بدون عنوان"}»...`,
      adminDetailMenu("collection", collectionId)
    );

    const results = await runWithConcurrency(
      stickers,
      8,
      async sticker => {
        try {
          await this.api.sendSticker(chatId, sticker.file_id);
          return { success: true, position: sticker.position + 1 };
        } catch (error) {
          if (error instanceof TelegramApiError) {
            logError("admin_send_sticker_failed", error);
          } else {
            throw error;
          }
          return { success: false, position: sticker.position + 1 };
        }
      }
    );
    const failed = results
      .filter(result => !result.success)
      .map(result => result.position);
    const sent = results.length - failed.length;

    await this.sendMessage(
      chatId,
      `✅ ارسال تمام شد.\nارسال‌شده: ${sent}\nناموفق: ${failed.length}` +
        (failed.length
          ? `\nشماره‌های ناموفق: ${failed.join(", ")}`
          : "")
    );
  }

  private async lookupUsername(
    userId: number
  ): Promise<string | null> {
    try {
      const chat = await this.api.getChat(userId);
      return chat.username ?? null;
    } catch (error) {
      if (error instanceof TelegramApiError) {
        logError("admin_lookup_username_failed", error);
      } else {
        throw error;
      }
      return null;
    }
  }

  private async fetchStats(
    action: string,
    params: Record<string, unknown> = {}
  ): Promise<unknown> {
    const stub = this.env.STATS.get(
      this.env.STATS.idFromName("global")
    );
    const response = await stub.fetch(
      "https://stats.internal/admin",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...params })
      }
    );
    if (!response.ok) throw new Error("Stats request failed");
    return response.json();
  }

  private async fetchUserAdmin(
    userId: number,
    body: Record<string, unknown>
  ): Promise<unknown> {
    const stub = this.env.SESSIONS.get(
      this.env.SESSIONS.idFromName(`user-${userId}`)
    );
    const response = await stub.fetch(
      "https://session.internal/admin",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Admin-Secret": this.env.WEBHOOK_SECRET
        },
        body: JSON.stringify(body)
      }
    );
    if (!response.ok) throw new Error("User admin request failed");
    if (body.action === "get") return response.json();
    return undefined;
  }

  private isAdmin(chatId: number): boolean {
    return String(chatId) === this.env.ADMIN_USER_ID;
  }

  private async setLanguage(
    chatId: number,
    language: Language
  ): Promise<void> {
    this.store.setLanguage(chatId, language);
    await this.showSettings(chatId);
  }

  private async showStatus(chatId: number): Promise<void> {
    const session = this.store.getSession();

    if (!session) {
      await this.sendMessage(
        chatId,
        this.t(chatId, "no_active_collection"),
        this.back(chatId)
      );
      return;
    }

    if (session.phase === "collecting") {
      const counts = this.store.getFormatCounts();
      await this.sendMessage(
        chatId,
        (this.language(chatId) === "fa"
          ? "📊 وضعیت جمع‌آوری\n\n"
          : "📊 Collection status\n\n") +
        (session.mode === "append"
          ? (this.language(chatId) === "fa"
              ? "افزودن به پک: "
              : "Appending to: ") +
            (session.target_pack_title ?? session.title) + "\n"
          : (this.language(chatId) === "fa"
              ? "عنوان: "
              : "Title: ") +
            (session.title ?? (this.language(chatId) === "fa"
              ? "هنوز مشخص نشده"
              : "Not set")) + "\n") +
        formatCountsText(
          this.language(chatId),
          counts.total,
          counts.static,
          counts.animated,
          counts.video
        ),
        this.back(chatId)
      );
      return;
    }

    if (session.phase === "failed") {
      await this.sendMessage(
        chatId,
        this.t(chatId, "status_failed"),
        this.back(chatId)
      );
      return;
    }

    await this.sendMessage(
      chatId,
      this.t(chatId, "status_building"),
      this.back(chatId)
    );
  }

  private async sendMessage(
    chatId: number,
    text: string,
    replyMarkup?: Parameters<TelegramApi["sendMessage"]>[2]
  ): Promise<void> {
    await this.api.sendMessage(chatId, text, replyMarkup);
  }

  private language(chatId: number): Language {
    return this.store.getSettings(chatId).interface_language;
  }

  private t(
    chatId: number,
    key: Parameters<typeof message>[1],
    values?: Parameters<typeof message>[2]
  ): string {
    return message(this.language(chatId), key, values);
  }

  private back(chatId: number) {
    return backMenu(this.language(chatId));
  }

}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (
      request.method === "GET" &&
      url.pathname === "/__telegram_test"
    ) {
      const secret = request.headers.get(
        "X-Telegram-Bot-Api-Secret-Token"
      );

      if (!safeSecretCompare(secret, env.WEBHOOK_SECRET)) {
        return new Response("Unauthorized", { status: 401 });
      }

      try {
        const response = await fetch(
          `https://api.telegram.org/bot${env.BOT_TOKEN}/getMe`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({})
          }
        );

        return new Response(
          JSON.stringify({
            telegram_status: response.status,
            telegram_ok: response.ok
          }),
          {
            status: response.ok ? 200 : 502,
            headers: { "Content-Type": "application/json" }
          }
        );
      } catch {
        return new Response(
          JSON.stringify({ telegram_status: "network_error" }),
          {
            status: 502,
            headers: { "Content-Type": "application/json" }
          }
        );
      }
    }

    if (request.method !== "POST") {
      return new Response("Sticker Maker Bot is running!", {
        status: 200
      });
    }

    const contentLength = Number(
      request.headers.get("content-length") ?? "0"
    );
    if (contentLength > 1_000_000) {
      return new Response("Payload Too Large", { status: 413 });
    }

    const secret = request.headers.get(
      "X-Telegram-Bot-Api-Secret-Token"
    );

    if (!safeSecretCompare(secret, env.WEBHOOK_SECRET)) {
      return new Response("Unauthorized", { status: 401 });
    }

    try {
      const update = await request.json() as TelegramUpdate;
      const userId =
        update.message?.from?.id ??
        update.callback_query?.from.id;

      if (!userId) {
        return new Response("OK");
      }

      const id = env.SESSIONS.idFromName(`user-${userId}`);
      const stub = env.SESSIONS.get(id);

      return await stub.fetch(
        "https://session.internal/update",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(update)
        }
      );
    } catch (error) {
      logError("worker_request_failed", error);
      return new Response("Internal Error", { status: 500 });
    }
  }
};

function normalizeCommand(text: string): string {
  if (!text) return "";
  const command = text.split(/\s+/)[0].toLowerCase();
  return command.replace(/@\w+$/, "");
}

function formatTimestamp(timestamp: number): string {
  return new Date(timestamp).toISOString().replace("T", " ").slice(0, 19);
}

function parseJsonArray(value: string): unknown[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    throw new Error("Invalid stored admin JSON");
  }
}

function parseCollectionUserId(collectionId: string): number | null {
  const prefix = collectionId.split("-", 1)[0];
  const userId = Number(prefix);
  return Number.isSafeInteger(userId) && userId > 0
    ? userId
    : null;
}

function isDuplicateStickerError(error: unknown): boolean {
  if (!(error instanceof TelegramApiError)) return false;
  const description = error.message.toLowerCase();
  return (
    error.status === 400 &&
    (
      description.includes("already added") ||
      description.includes("already exists") ||
      description.includes("duplicate")
    )
  );
}

function safeSecretCompare(
  provided: string | null,
  expected: string
): boolean {
  if (!provided || provided.length !== expected.length) {
    return false;
  }

  const providedBytes = new TextEncoder().encode(provided);
  const expectedBytes = new TextEncoder().encode(expected);
  let mismatch = 0;

  for (let i = 0; i < providedBytes.length; i++) {
    mismatch |= providedBytes[i] ^ expectedBytes[i];
  }

  return mismatch === 0;
}

function logError(event: string, error: unknown): void {
  if (error instanceof TelegramApiError) {
    console.error(JSON.stringify({
      event,
      error_code: error.code,
      http_status: error.status,
      cause_code: error.causeCode
    }));
    return;
  }

  console.error(JSON.stringify({
    event,
    error_type:
      error instanceof Error ? error.name : "UnknownError"
  }));
}

export { BOT_COMMANDS };
export { StatsStore } from "./stats-store";
