import type {
  CompletedPackRecord,
  CollectionMode,
  CollectionPhase,
  Language,
  PackFormat,
  StickerImportMode,
  PackPartRecord,
  SessionRecord,
  StickerFormat,
  StickerItem
} from "./telegram-types";

interface SessionRow {
  [key: string]: SqlStorageValue;
  user_id: number;
  chat_id: number;
  collection_id: string;
  title: string | null;
  waiting_for_title: number;
  waiting_for_pack_link: number;
  mode: CollectionMode;
  import_mode: StickerImportMode;
  target_pack_name: string | null;
  target_pack_title: string | null;
  target_pack_format: PackFormat | null;
  target_pack_sticker_count: number | null;
  phase: CollectionPhase;
  last_activity: number;
  created_at: number;
  updated_at: number;
  success_sent: number;
  error_code: string | null;
  error_message: string | null;
}

interface StickerRow {
  [key: string]: SqlStorageValue;
  file_id: string;
  unique_id: string;
  format: StickerFormat;
  emoji: string;
  position: number;
}

interface PackPartRow {
  [key: string]: SqlStorageValue;
  collection_id: string;
  format: PackFormat;
  pack_name: string;
  status: "pending" | "creating" | "completed" | "failed";
  next_index: number;
  sticker_count: number;
  error_code: string | null;
  error_message: string | null;
  updated_at: number;
}

interface CompletedPackRow {
  [key: string]: SqlStorageValue;
  pack_name: string;
  collection_id: string;
  title: string;
  format: PackFormat;
  sticker_count: number;
  link: string;
  created_at: number;
}

interface LegacySession {
  userId: number;
  chatId: number;
  title: string | null;
  waitingForTitle: boolean;
  stickers: Array<{
    file_id: string;
    unique_id: string;
    format: StickerFormat;
    emoji: string;
  }>;
  lastActivity: number;
}

interface ColumnRow {
  [key: string]: SqlStorageValue;
  name: string;
}

export class SessionStore {
  constructor(private readonly storage: DurableObjectStorage) {}

  initialize(): void {
    this.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS session (
        user_id INTEGER PRIMARY KEY,
        chat_id INTEGER NOT NULL,
        collection_id TEXT NOT NULL,
        title TEXT,
        waiting_for_title INTEGER NOT NULL DEFAULT 0,
        waiting_for_pack_link INTEGER NOT NULL DEFAULT 0,
        mode TEXT NOT NULL DEFAULT 'create',
        import_mode TEXT NOT NULL DEFAULT 'whole',
        target_pack_name TEXT,
        target_pack_title TEXT,
        target_pack_format TEXT,
        target_pack_sticker_count INTEGER,
        phase TEXT NOT NULL,
        last_activity INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        success_sent INTEGER NOT NULL DEFAULT 0,
        error_code TEXT,
        error_message TEXT
      )
    `);

    this.ensureColumn(
      "session",
      "mode",
      "TEXT NOT NULL DEFAULT 'create'"
    );
    this.ensureColumn(
      "session",
      "import_mode",
      "TEXT NOT NULL DEFAULT 'whole'"
    );
    this.ensureColumn(
      "session",
      "waiting_for_pack_link",
      "INTEGER NOT NULL DEFAULT 0"
    );
    this.ensureColumn("session", "target_pack_name", "TEXT");
    this.ensureColumn("session", "target_pack_title", "TEXT");
    this.ensureColumn("session", "target_pack_format", "TEXT");
    this.ensureColumn(
      "session",
      "target_pack_sticker_count",
      "INTEGER"
    );

    this.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS stickers (
        unique_id TEXT PRIMARY KEY,
        file_id TEXT NOT NULL,
        format TEXT NOT NULL,
        emoji TEXT NOT NULL,
        position INTEGER NOT NULL
      )
    `);

    this.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS pack_parts (
        collection_id TEXT NOT NULL,
        format TEXT PRIMARY KEY,
        pack_name TEXT NOT NULL,
        status TEXT NOT NULL,
        next_index INTEGER NOT NULL DEFAULT 0,
        sticker_count INTEGER NOT NULL,
        error_code TEXT,
        error_message TEXT,
        updated_at INTEGER NOT NULL
      )
    `);

    this.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS completed_packs (
        pack_name TEXT PRIMARY KEY,
        collection_id TEXT NOT NULL,
        title TEXT NOT NULL,
        format TEXT NOT NULL,
        sticker_count INTEGER NOT NULL,
        link TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )
    `);

    this.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS processed_updates (
        update_id INTEGER PRIMARY KEY,
        processed_at INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'processing'
      )
    `);

    this.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        user_id INTEGER PRIMARY KEY,
        interface_language TEXT NOT NULL DEFAULT 'fa',
        auto_finalize INTEGER NOT NULL DEFAULT 1
      )
    `);

    this.storage.sql.exec(`
      CREATE INDEX IF NOT EXISTS completed_packs_created_at
      ON completed_packs(created_at DESC)
    `);
  }

  async migrateLegacySession(): Promise<void> {
    const legacy =
      await this.storage.get<LegacySession>("session");

    if (!legacy) return;

    const now = Date.now();
    const collectionId =
      `${legacy.userId}-${legacy.lastActivity}-${randomSuffix()}`;

    this.storage.transactionSync(() => {
      this.storage.sql.exec(`
        INSERT OR IGNORE INTO session (
          user_id, chat_id, collection_id, title,
          waiting_for_title, waiting_for_pack_link,
          mode, import_mode, target_pack_name,
          target_pack_title, target_pack_format,
          target_pack_sticker_count, phase,
          last_activity, created_at, updated_at, success_sent
        ) VALUES (?, ?, ?, ?, ?, 0, 'create', 'whole', NULL, NULL, NULL, NULL,
          'collecting', ?, ?, ?, 0)
      `,
        legacy.userId,
        legacy.chatId,
        collectionId,
        legacy.title,
        legacy.waitingForTitle ? 1 : 0,
        legacy.lastActivity,
        now,
        now
      );

      legacy.stickers.forEach((sticker, position) => {
        this.storage.sql.exec(`
          INSERT OR IGNORE INTO stickers (
            unique_id, file_id, format, emoji, position
          ) VALUES (?, ?, ?, ?, ?)
        `,
          sticker.unique_id,
          sticker.file_id,
          sticker.format,
          sticker.emoji,
          position
        );
      });
    });

    await this.storage.delete("session");
  }

  getSession(): SessionRecord | null {
    const row = this.storage.sql.exec<SessionRow>(`
      SELECT
        user_id, chat_id, collection_id, title,
        waiting_for_title, waiting_for_pack_link,
        mode, import_mode, target_pack_name,
        target_pack_title, target_pack_format,
        target_pack_sticker_count, phase,
        last_activity,
        created_at, updated_at, success_sent,
        error_code, error_message
      FROM session
      LIMIT 1
    `).toArray()[0];

    return row ? deserializeSession(row) : null;
  }

  resetSession(
    userId: number,
    chatId: number,
    options: {
      waitingForTitle?: boolean;
      waitingForPackLink?: boolean;
      mode?: CollectionMode;
      importMode?: StickerImportMode;
      targetPack?: CompletedPackRecord;
    } = {}
  ): SessionRecord {
    const now = Date.now();
    const collectionId =
      `${userId}-${now}-${randomSuffix()}`;
    const mode = options.mode ?? "create";
    const importMode = options.importMode ?? "whole";
    const targetPack = options.targetPack;
    const waitingForTitle =
      mode === "append"
        ? false
        : options.waitingForTitle ?? true;
    const waitingForPackLink =
      options.waitingForPackLink ?? false;

    this.storage.transactionSync(() => {
      this.storage.sql.exec("DELETE FROM stickers");
      this.storage.sql.exec("DELETE FROM pack_parts");
      this.storage.sql.exec("DELETE FROM session");
      this.storage.sql.exec(`
        INSERT INTO session (
          user_id, chat_id, collection_id, title,
          waiting_for_title, waiting_for_pack_link,
          mode, import_mode, target_pack_name,
          target_pack_title, target_pack_format,
          target_pack_sticker_count, phase,
          last_activity, created_at, updated_at, success_sent
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'collecting',
          ?, ?, ?, 0)
      `,
        userId,
        chatId,
        collectionId,
        mode === "append"
          ? targetPack?.title ?? null
          : null,
        waitingForTitle ? 1 : 0,
        waitingForPackLink ? 1 : 0,
        mode,
        importMode,
        targetPack?.pack_name ?? null,
        targetPack?.title ?? null,
        targetPack?.format ?? null,
        targetPack?.sticker_count ?? null,
        now,
        now,
        now
      );
    });

    return this.getSession()!;
  }

  setTitle(title: string): SessionRecord {
    const now = Date.now();
    this.storage.sql.exec(`
      UPDATE session
      SET title = ?, waiting_for_title = 0,
          last_activity = ?, updated_at = ?
    `, title, now, now);

    return this.getSession()!;
  }

  incrementTargetPackStickerCount(): SessionRecord {
    const now = Date.now();
    this.storage.sql.exec(`
      UPDATE session
      SET
        target_pack_sticker_count =
          COALESCE(target_pack_sticker_count, 0) + 1,
        last_activity = ?,
        updated_at = ?
    `, now, now);

    return this.getSession()!;
  }

  setWaitingForTitle(): SessionRecord {
    const now = Date.now();
    this.storage.sql.exec(`
      UPDATE session
      SET waiting_for_title = 1,
          last_activity = ?, updated_at = ?
    `, now, now);

    return this.getSession()!;
  }

  addSticker(sticker: StickerItem): boolean {
    let inserted = false;

    this.storage.transactionSync(() => {
      const cursor = this.storage.sql.exec(`
        INSERT OR IGNORE INTO stickers (
          unique_id, file_id, format, emoji, position
        ) VALUES (?, ?, ?, ?, ?)
      `,
        sticker.unique_id,
        sticker.file_id,
        sticker.format,
        sticker.emoji,
        sticker.position
      );

      inserted = cursor.rowsWritten > 0;

      if (inserted) {
        const now = Date.now();
        this.storage.sql.exec(`
          UPDATE session
          SET last_activity = ?, updated_at = ?
        `, now, now);
      }

    });

    return inserted;
  }

  addStickers(stickers: StickerItem[]): {
    added: number;
    duplicates: number;
  } {
    let added = 0;

    this.storage.transactionSync(() => {
      for (const sticker of stickers) {
        const cursor = this.storage.sql.exec(`
          INSERT OR IGNORE INTO stickers (
            unique_id, file_id, format, emoji, position
          ) VALUES (?, ?, ?, ?, ?)
        `,
          sticker.unique_id,
          sticker.file_id,
          sticker.format,
          sticker.emoji,
          sticker.position
        );

        if (cursor.rowsWritten > 0) {
          added++;
        }
      }

      if (added > 0) {
        const now = Date.now();
        this.storage.sql.exec(`
          UPDATE session
          SET last_activity = ?, updated_at = ?
        `, now, now);
      }
    });

    return {
      added,
      duplicates: stickers.length - added
    };
  }

  getStickers(format?: StickerFormat): StickerItem[] {
    const rows = format
      ? this.storage.sql.exec<StickerRow>(`
          SELECT file_id, unique_id, format, emoji, position
          FROM stickers
          WHERE format = ?
          ORDER BY position
        `, format).toArray()
      : this.storage.sql.exec<StickerRow>(`
          SELECT file_id, unique_id, format, emoji, position
          FROM stickers
          ORDER BY position
        `).toArray();

    return rows.map(row => ({
      file_id: row.file_id,
      unique_id: row.unique_id,
      format: row.format,
      emoji: row.emoji,
      position: row.position
    }));
  }

  getStickerCount(): number {
    return this.storage.sql.exec<{ count: number }>(`
      SELECT COUNT(*) AS count FROM stickers
    `).one().count;
  }

  getFormatCounts(): {
    total: number;
    static: number;
    animated: number;
    video: number;
  } {
    const rows = this.storage.sql.exec<{
      format: StickerFormat;
      count: number;
    }>(`
      SELECT format, COUNT(*) AS count
      FROM stickers
      GROUP BY format
    `).toArray();

    const counts = { total: 0, static: 0, animated: 0, video: 0 };
    for (const row of rows) {
      counts[row.format] = row.count;
      counts.total += row.count;
    }
    return counts;
  }

  setPhase(
    phase: CollectionPhase,
    errorCode: string | null = null,
    errorMessage: string | null = null
  ): SessionRecord {
    const now = Date.now();
    this.storage.sql.exec(`
      UPDATE session
      SET phase = ?, error_code = ?, error_message = ?,
          updated_at = ?
    `, phase, errorCode, errorMessage, now);

    return this.getSession()!;
  }

  markSuccessSent(): SessionRecord {
    this.storage.sql.exec(`
      UPDATE session
      SET success_sent = 1, updated_at = ?
    `, Date.now());

    return this.getSession()!;
  }

  preparePackParts(
    collectionId: string,
    parts: Array<{
      format: PackFormat;
      packName: string;
      stickerCount: number;
    }>
  ): void {
    const now = Date.now();
    this.storage.transactionSync(() => {
      this.storage.sql.exec("DELETE FROM pack_parts");
      for (const part of parts) {
        this.storage.sql.exec(`
          INSERT INTO pack_parts (
            collection_id, format, pack_name, status,
            next_index, sticker_count, updated_at
          ) VALUES (?, ?, ?, 'pending', 0, ?, ?)
        `,
          collectionId,
          part.format,
          part.packName,
          part.stickerCount,
          now
        );
      }
    });
  }

  getPackParts(): PackPartRecord[] {
    return this.storage.sql.exec<PackPartRow>(`
      SELECT
        collection_id, format, pack_name, status,
        next_index, sticker_count, error_code,
        error_message, updated_at
      FROM pack_parts
      ORDER BY
        CASE format
          WHEN 'static' THEN 1
          WHEN 'animated' THEN 2
          ELSE 3
        END
    `).toArray().map(row => ({
      collection_id: row.collection_id,
      format: row.format,
      pack_name: row.pack_name,
      status: row.status,
      next_index: row.next_index,
      sticker_count: row.sticker_count,
      error_code: row.error_code,
      error_message: row.error_message,
      updated_at: row.updated_at
    }));
  }

  updatePackPart(
    format: PackFormat,
    update: {
      status?: PackPartRecord["status"];
      nextIndex?: number;
      errorCode?: string | null;
      errorMessage?: string | null;
    }
  ): void {
    const current = this.getPackParts()
      .find(part => part.format === format);

    if (!current) {
      throw new Error("Pack part not found");
    }

    this.storage.sql.exec(`
      UPDATE pack_parts
      SET status = ?, next_index = ?, error_code = ?,
          error_message = ?, updated_at = ?
      WHERE format = ?
    `,
      update.status ?? current.status,
      update.nextIndex ?? current.next_index,
      update.errorCode !== undefined
        ? update.errorCode
        : current.error_code,
      update.errorMessage !== undefined
        ? update.errorMessage
        : current.error_message,
      Date.now(),
      format
    );
  }

  saveCompletedPack(pack: CompletedPackRecord): void {
    this.storage.sql.exec(`
      INSERT OR REPLACE INTO completed_packs (
        pack_name, collection_id, title, format,
        sticker_count, link, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `,
      pack.pack_name,
      pack.collection_id,
      pack.title,
      pack.format,
      pack.sticker_count,
      pack.link,
      pack.created_at
    );
  }

  getCompletedPacks(limit = 20): CompletedPackRecord[] {
    return this.storage.sql.exec<CompletedPackRow>(`
      SELECT
        pack_name, collection_id, title, format,
        sticker_count, link, created_at
      FROM completed_packs
      ORDER BY created_at DESC
      LIMIT ?
    `, limit).toArray().map(row => ({
      pack_name: row.pack_name,
      collection_id: row.collection_id,
      title: row.title,
      format: row.format,
      sticker_count: row.sticker_count,
      link: row.link,
      created_at: row.created_at
    }));
  }

  getCompletedPack(packName: string): CompletedPackRecord | null {
    const row = this.storage.sql.exec<CompletedPackRow>(`
      SELECT
        pack_name, collection_id, title, format,
        sticker_count, link, created_at
      FROM completed_packs
      WHERE pack_name = ?
      LIMIT 1
    `, packName).toArray()[0];

    if (!row) return null;

    return {
      pack_name: row.pack_name,
      collection_id: row.collection_id,
      title: row.title,
      format: row.format,
      sticker_count: row.sticker_count,
      link: row.link,
      created_at: row.created_at
    };
  }

  claimUpdate(updateId: number): boolean {
    const now = Date.now();
    let claimed = false;

    this.storage.transactionSync(() => {
      this.storage.sql.exec(`
        DELETE FROM processed_updates
        WHERE status = 'processing'
          AND processed_at < ?
      `, now - 60_000);

      const cursor = this.storage.sql.exec(`
        INSERT OR IGNORE INTO processed_updates (
          update_id, processed_at, status
        ) VALUES (?, ?, 'processing')
      `, updateId, now);

      claimed = cursor.rowsWritten > 0;
    });

    return claimed;
  }

  markUpdateProcessed(updateId: number): void {
    const now = Date.now();
    this.storage.transactionSync(() => {
      this.storage.sql.exec(`
        UPDATE processed_updates
        SET status = 'processed', processed_at = ?
        WHERE update_id = ?
      `, now, updateId);

      this.storage.sql.exec(`
        DELETE FROM processed_updates
        WHERE processed_at < ?
      `, now - 30 * 24 * 60 * 60 * 1000);
    });
  }

  releaseUpdate(updateId: number): void {
    this.storage.sql.exec(`
      DELETE FROM processed_updates
      WHERE update_id = ? AND status = 'processing'
    `, updateId);
  }

  clearSession(): void {
    this.storage.transactionSync(() => {
      this.storage.sql.exec("DELETE FROM stickers");
      this.storage.sql.exec("DELETE FROM pack_parts");
      this.storage.sql.exec("DELETE FROM session");
    });
  }

  getAdminSnapshot(): {
    session: SessionRecord | null;
    stickers: StickerItem[];
    completed_packs: CompletedPackRecord[];
  } {
    return {
      session: this.getSession(),
      stickers: this.getStickers(),
      completed_packs: this.getCompletedPacks(100)
    };
  }

  deleteCollection(collectionId: string): void {
    this.storage.transactionSync(() => {
      this.storage.sql.exec(`
        DELETE FROM completed_packs
        WHERE collection_id = ?
      `, collectionId);

      const session = this.getSession();
      if (session?.collection_id !== collectionId) return;

      this.storage.sql.exec("DELETE FROM stickers");
      this.storage.sql.exec("DELETE FROM pack_parts");
      this.storage.sql.exec("DELETE FROM session");
    });
  }

  clearUserData(): void {
    this.storage.transactionSync(() => {
      this.storage.sql.exec("DELETE FROM stickers");
      this.storage.sql.exec("DELETE FROM pack_parts");
      this.storage.sql.exec("DELETE FROM session");
      this.storage.sql.exec("DELETE FROM completed_packs");
      this.storage.sql.exec("DELETE FROM settings");
    });
  }

  getSettings(userId: number): {
    interface_language: Language;
    auto_finalize: boolean;
  } {
    this.storage.sql.exec(`
      INSERT OR IGNORE INTO settings (
        user_id, interface_language, auto_finalize
      )
      SELECT ?, 'fa', 1
    `, userId);

    const row = this.storage.sql.exec<{
      interface_language: Language;
      auto_finalize: number;
    }>(`
      SELECT interface_language, auto_finalize
      FROM settings
      WHERE user_id = ?
    `, userId).toArray()[0];

    return {
      interface_language:
        row?.interface_language === "en" ? "en" : "fa",
      auto_finalize: row?.auto_finalize === 1
    };
  }

  setLanguage(userId: number, language: Language): void {
    this.storage.sql.exec(`
      INSERT INTO settings (
        user_id, interface_language, auto_finalize
      ) VALUES (?, ?, 1)
      ON CONFLICT(user_id) DO UPDATE SET
        interface_language = excluded.interface_language
    `, userId, language);
  }

  private ensureColumn(
    table: "session",
    column: string,
    definition: string
  ): void {
    const columns = this.storage.sql.exec<ColumnRow>(
      `PRAGMA table_info(${table})`
    ).toArray();

    if (columns.some(row => row.name === column)) {
      return;
    }

    this.storage.sql.exec(
      `ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`
    );
  }
}

function deserializeSession(row: SessionRow): SessionRecord {
  return {
    user_id: row.user_id,
    chat_id: row.chat_id,
    collection_id: row.collection_id,
    title: row.title,
    waiting_for_title: row.waiting_for_title === 1,
    waiting_for_pack_link: row.waiting_for_pack_link === 1,
    mode: row.mode,
    import_mode:
      row.import_mode === "individual" ? "individual" : "whole",
    target_pack_name: row.target_pack_name,
    target_pack_title: row.target_pack_title,
    target_pack_format: row.target_pack_format,
    target_pack_sticker_count:
      row.target_pack_sticker_count,
    phase: row.phase,
    last_activity: row.last_activity,
    created_at: row.created_at,
    updated_at: row.updated_at,
    success_sent: row.success_sent === 1,
    error_code: row.error_code,
    error_message: row.error_message
  };
}

function randomSuffix(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return [...bytes]
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");
}
