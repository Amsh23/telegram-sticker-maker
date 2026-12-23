import { DurableObject } from "cloudflare:workers";
import type { Env } from "./telegram-types";

interface StatsRow {
  [key: string]: SqlStorageValue;
  total_collections: number;
  total_packs: number;
  total_stickers: number;
  static_stickers: number;
  animated_stickers: number;
  video_stickers: number;
  updated_at: number;
}

interface UserRow {
  [key: string]: SqlStorageValue;
  user_id: number;
  username: string | null;
  first_seen_at: number;
  last_seen_at: number;
  collection_count: number;
  pack_count: number;
  sticker_count: number;
}

interface CollectionRow {
  [key: string]: SqlStorageValue;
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

interface StatsRequest {
  action:
    | "record"
    | "touch"
    | "set_username"
    | "get"
    | "list_users"
    | "get_user"
    | "list_collections"
    | "get_collection"
    | "delete_collection"
    | "delete_user";
  user_id?: number;
  username?: string;
  collection_id?: string;
  title?: string;
  sticker_count?: number;
  pack_count?: number;
  static_count?: number;
  animated_count?: number;
  video_count?: number;
  packs?: unknown;
  stickers?: unknown;
  page?: number;
}

export class StatsStore extends DurableObject<Env> {
  constructor(ctx: DurableObjectState<Env>, env: Env) {
    super(ctx, env);

    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS stats (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          total_collections INTEGER NOT NULL DEFAULT 0,
          total_packs INTEGER NOT NULL DEFAULT 0,
          total_stickers INTEGER NOT NULL DEFAULT 0,
          static_stickers INTEGER NOT NULL DEFAULT 0,
          animated_stickers INTEGER NOT NULL DEFAULT 0,
          video_stickers INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL
        )
      `);

      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS stats_users (
          user_id INTEGER PRIMARY KEY,
          first_seen_at INTEGER NOT NULL,
          last_seen_at INTEGER NOT NULL
        )
      `);

      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS stats_collections (
          collection_id TEXT PRIMARY KEY,
          recorded_at INTEGER NOT NULL
        )
      `);

      this.ensureColumn(
        "stats_users",
        "username",
        "TEXT"
      );
      this.ensureColumn(
        "stats_users",
        "collection_count",
        "INTEGER NOT NULL DEFAULT 0"
      );
      this.ensureColumn(
        "stats_users",
        "pack_count",
        "INTEGER NOT NULL DEFAULT 0"
      );
      this.ensureColumn(
        "stats_users",
        "sticker_count",
        "INTEGER NOT NULL DEFAULT 0"
      );
      this.ensureColumn(
        "stats_collections",
        "user_id",
        "INTEGER NOT NULL DEFAULT 0"
      );
      this.ensureColumn(
        "stats_collections",
        "title",
        "TEXT NOT NULL DEFAULT ''"
      );
      this.ensureColumn(
        "stats_collections",
        "pack_count",
        "INTEGER NOT NULL DEFAULT 0"
      );
      this.ensureColumn(
        "stats_collections",
        "sticker_count",
        "INTEGER NOT NULL DEFAULT 0"
      );
      this.ensureColumn(
        "stats_collections",
        "static_count",
        "INTEGER NOT NULL DEFAULT 0"
      );
      this.ensureColumn(
        "stats_collections",
        "animated_count",
        "INTEGER NOT NULL DEFAULT 0"
      );
      this.ensureColumn(
        "stats_collections",
        "video_count",
        "INTEGER NOT NULL DEFAULT 0"
      );
      this.ensureColumn(
        "stats_collections",
        "packs_json",
        "TEXT NOT NULL DEFAULT '[]'"
      );
      this.ensureColumn(
        "stats_collections",
        "stickers_json",
        "TEXT NOT NULL DEFAULT '[]'"
      );

      this.ctx.storage.sql.exec(`
        CREATE INDEX IF NOT EXISTS stats_users_last_seen
        ON stats_users(last_seen_at DESC)
      `);
      this.ctx.storage.sql.exec(`
        CREATE INDEX IF NOT EXISTS stats_collections_recorded
        ON stats_collections(recorded_at DESC)
      `);

      this.ctx.storage.sql.exec(`
        INSERT OR IGNORE INTO stats (id, updated_at)
        VALUES (1, ?)
      `, Date.now());
    });
  }

  async fetch(request: Request): Promise<Response> {
    try {
      const body = await request.json() as StatsRequest;

      if (body.action === "record") {
        this.record(body);
        return new Response("OK");
      }
      if (body.action === "touch") {
        this.touch(body.user_id, body.username);
        return new Response("OK");
      }
      if (body.action === "set_username") {
        this.setUsername(body.user_id, body.username);
        return new Response("OK");
      }
      if (body.action === "get") {
        return Response.json(this.getStats());
      }
      if (body.action === "list_users") {
        return Response.json(this.listUsers(body.page ?? 1));
      }
      if (body.action === "get_user") {
        return Response.json(this.getUser(body.user_id));
      }
      if (body.action === "list_collections") {
        return Response.json(this.listCollections(body.page ?? 1));
      }
      if (body.action === "get_collection") {
        return Response.json(this.getCollection(body.collection_id));
      }
      if (body.action === "delete_collection") {
        this.deleteCollection(body.collection_id);
        return new Response("OK");
      }
      if (body.action === "delete_user") {
        this.deleteUser(body.user_id);
        return new Response("OK");
      }

      return new Response("Invalid action", { status: 400 });
    } catch (error) {
      console.error(JSON.stringify({
        event: "stats_store_failed",
        error_type:
          error instanceof Error ? error.name : "UnknownError"
      }));
      return new Response("Internal Error", { status: 500 });
    }
  }

  private record(body: StatsRequest): void {
    if (
      typeof body.user_id !== "number" ||
      typeof body.collection_id !== "string" ||
      typeof body.sticker_count !== "number" ||
      typeof body.pack_count !== "number"
    ) {
      throw new Error("Invalid stats record");
    }

    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      const collection = this.ctx.storage.sql.exec(`
        INSERT OR IGNORE INTO stats_collections (
          collection_id, user_id, title, recorded_at,
          pack_count, sticker_count, static_count,
          animated_count, video_count, packs_json, stickers_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
        body.collection_id,
        body.user_id,
        body.title ?? "",
        now,
        body.pack_count,
        body.sticker_count,
        body.static_count ?? 0,
        body.animated_count ?? 0,
        body.video_count ?? 0,
        JSON.stringify(body.packs ?? []),
        JSON.stringify(body.stickers ?? [])
      );

      if (collection.rowsWritten === 0) return;

      this.ctx.storage.sql.exec(`
        INSERT INTO stats_users (
          user_id, first_seen_at, last_seen_at,
          collection_count, pack_count, sticker_count
        ) VALUES (?, ?, ?, 1, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          last_seen_at = excluded.last_seen_at,
          collection_count = collection_count + 1,
          pack_count = pack_count + excluded.pack_count,
          sticker_count = sticker_count + excluded.sticker_count
      `, body.user_id, now, now, body.pack_count, body.sticker_count);

      this.ctx.storage.sql.exec(`
        UPDATE stats
        SET
          total_collections = total_collections + 1,
          total_packs = total_packs + ?,
          total_stickers = total_stickers + ?,
          static_stickers = static_stickers + ?,
          animated_stickers = animated_stickers + ?,
          video_stickers = video_stickers + ?,
          updated_at = ?
        WHERE id = 1
      `,
        body.pack_count,
        body.sticker_count,
        body.static_count ?? 0,
        body.animated_count ?? 0,
        body.video_count ?? 0,
        now
      );
    });
  }

  private touch(userId?: number, username?: string): void {
    if (typeof userId !== "number") {
      throw new Error("Invalid user activity");
    }
    const now = Date.now();
    this.ctx.storage.sql.exec(`
      INSERT INTO stats_users (
        user_id, username, first_seen_at, last_seen_at
      ) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        username = COALESCE(excluded.username, username),
        last_seen_at = excluded.last_seen_at
    `, userId, username ?? null, now, now);
  }

  private setUsername(
    userId?: number,
    username?: string
  ): void {
    if (
      typeof userId !== "number" ||
      typeof username !== "string" ||
      !username
    ) {
      throw new Error("Invalid username");
    }
    this.ctx.storage.sql.exec(`
      UPDATE stats_users
      SET username = ?
      WHERE user_id = ?
    `, username, userId);
  }

  private getStats(): {
    users: number;
    collections: number;
    packs: number;
    stickers: number;
    static: number;
    animated: number;
    video: number;
  } {
    const row = this.ctx.storage.sql.exec<StatsRow>(`
      SELECT
        total_collections, total_packs, total_stickers,
        static_stickers, animated_stickers, video_stickers,
        updated_at
      FROM stats
      WHERE id = 1
    `).one();
    const users = this.ctx.storage.sql.exec<{ count: number }>(`
      SELECT COUNT(*) AS count FROM stats_users
    `).one().count;

    return {
      users,
      collections: row.total_collections,
      packs: row.total_packs,
      stickers: row.total_stickers,
      static: row.static_stickers,
      animated: row.animated_stickers,
      video: row.video_stickers
    };
  }

  private listUsers(page: number): {
    users: UserRow[];
    page: number;
    pages: number;
  } {
    const limit = 8;
    const safePage = Math.max(1, Math.floor(page));
    const count = this.ctx.storage.sql.exec<{ count: number }>(`
      SELECT COUNT(*) AS count FROM stats_users
    `).one().count;
    const users = this.ctx.storage.sql.exec<UserRow>(`
      SELECT
        user_id, username, first_seen_at, last_seen_at,
        collection_count, pack_count, sticker_count
      FROM stats_users
      ORDER BY last_seen_at DESC
      LIMIT ? OFFSET ?
    `, limit, (safePage - 1) * limit).toArray();

    return {
      users,
      page: safePage,
      pages: Math.max(1, Math.ceil(count / limit))
    };
  }

  private getUser(userId?: number): {
    user: UserRow | null;
    collections: CollectionRow[];
  } {
    if (typeof userId !== "number") {
      return { user: null, collections: [] };
    }
    const user = this.ctx.storage.sql.exec<UserRow>(`
      SELECT
        user_id, username, first_seen_at, last_seen_at,
        collection_count, pack_count, sticker_count
      FROM stats_users
      WHERE user_id = ?
    `, userId).toArray()[0] ?? null;
    const collections = this.ctx.storage.sql.exec<CollectionRow>(`
      SELECT
        c.collection_id, c.user_id, u.username, c.title, c.recorded_at,
        c.pack_count, c.sticker_count, c.static_count,
        c.animated_count, c.video_count, c.packs_json, c.stickers_json
      FROM stats_collections c
      LEFT JOIN stats_users u ON u.user_id = c.user_id
      WHERE c.user_id = ?
      ORDER BY recorded_at DESC
    `, userId).toArray();

    return { user, collections };
  }

  private listCollections(page: number): {
    collections: CollectionRow[];
    page: number;
    pages: number;
  } {
    const limit = 8;
    const safePage = Math.max(1, Math.floor(page));
    const count = this.ctx.storage.sql.exec<{ count: number }>(`
      SELECT COUNT(*) AS count FROM stats_collections
    `).one().count;
    const collections = this.ctx.storage.sql.exec<CollectionRow>(`
      SELECT
        c.collection_id, c.user_id, u.username, c.title, c.recorded_at,
        c.pack_count, c.sticker_count, c.static_count,
        c.animated_count, c.video_count, c.packs_json, c.stickers_json
      FROM stats_collections c
      LEFT JOIN stats_users u ON u.user_id = c.user_id
      ORDER BY recorded_at DESC
      LIMIT ? OFFSET ?
    `, limit, (safePage - 1) * limit).toArray();

    return {
      collections,
      page: safePage,
      pages: Math.max(1, Math.ceil(count / limit))
    };
  }

  private getCollection(collectionId?: string): CollectionRow | null {
    if (!collectionId) return null;
    return this.ctx.storage.sql.exec<CollectionRow>(`
      SELECT
        c.collection_id, c.user_id, u.username, c.title, c.recorded_at,
        c.pack_count, c.sticker_count, c.static_count,
        c.animated_count, c.video_count, c.packs_json, c.stickers_json
      FROM stats_collections c
      LEFT JOIN stats_users u ON u.user_id = c.user_id
      WHERE c.collection_id = ?
    `, collectionId).toArray()[0] ?? null;
  }

  private deleteCollection(collectionId?: string): void {
    if (!collectionId) throw new Error("Missing collection id");

    this.ctx.storage.transactionSync(() => {
      const row = this.ctx.storage.sql.exec<{
        user_id: number;
        pack_count: number;
        sticker_count: number;
        static_count: number;
        animated_count: number;
        video_count: number;
      }>(`
        SELECT
          user_id, pack_count, sticker_count,
          static_count, animated_count, video_count
        FROM stats_collections
        WHERE collection_id = ?
      `, collectionId).toArray()[0];
      if (!row) return;

      this.ctx.storage.sql.exec(`
        DELETE FROM stats_collections WHERE collection_id = ?
      `, collectionId);
      this.ctx.storage.sql.exec(`
        UPDATE stats_users
        SET
          collection_count = MAX(0, collection_count - 1),
          pack_count = MAX(0, pack_count - ?),
          sticker_count = MAX(0, sticker_count - ?)
        WHERE user_id = ?
      `, row.pack_count, row.sticker_count, row.user_id);
      this.ctx.storage.sql.exec(`
        UPDATE stats
        SET
          total_collections = MAX(0, total_collections - 1),
          total_packs = MAX(0, total_packs - ?),
          total_stickers = MAX(0, total_stickers - ?),
          static_stickers = MAX(0, static_stickers - ?),
          animated_stickers = MAX(0, animated_stickers - ?),
          video_stickers = MAX(0, video_stickers - ?),
          updated_at = ?
        WHERE id = 1
      `,
        row.pack_count,
        row.sticker_count,
        row.static_count,
        row.animated_count,
        row.video_count,
        Date.now()
      );
    });
  }

  private deleteUser(userId?: number): void {
    if (typeof userId !== "number") {
      throw new Error("Missing user id");
    }
    this.ctx.storage.transactionSync(() => {
      const totals = this.ctx.storage.sql.exec<{
        collections: number;
        packs: number;
        stickers: number;
        static_count: number;
        animated_count: number;
        video_count: number;
      }>(`
        SELECT
          COUNT(*) AS collections,
          COALESCE(SUM(pack_count), 0) AS packs,
          COALESCE(SUM(sticker_count), 0) AS stickers,
          COALESCE(SUM(static_count), 0) AS static_count,
          COALESCE(SUM(animated_count), 0) AS animated_count,
          COALESCE(SUM(video_count), 0) AS video_count
        FROM stats_collections
        WHERE user_id = ?
      `, userId).one();

      this.ctx.storage.sql.exec(`
        DELETE FROM stats_collections WHERE user_id = ?
      `, userId);
      this.ctx.storage.sql.exec(`
        DELETE FROM stats_users WHERE user_id = ?
      `, userId);
      this.ctx.storage.sql.exec(`
        UPDATE stats
        SET
          total_collections =
            MAX(0, total_collections - ?),
          total_packs = MAX(0, total_packs - ?),
          total_stickers = MAX(0, total_stickers - ?),
          static_stickers = MAX(0, static_stickers - ?),
          animated_stickers = MAX(0, animated_stickers - ?),
          video_stickers = MAX(0, video_stickers - ?),
          updated_at = ?
        WHERE id = 1
      `,
        totals.collections,
        totals.packs,
        totals.stickers,
        totals.static_count,
        totals.animated_count,
        totals.video_count,
        Date.now()
      );
    });
  }

  private ensureColumn(
    table: "stats_users" | "stats_collections",
    column: string,
    definition: string
  ): void {
    const columns = this.ctx.storage.sql.exec<{ name: string }>(
      `PRAGMA table_info(${table})`
    ).toArray();
    if (columns.some(row => row.name === column)) return;
    this.ctx.storage.sql.exec(
      `ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`
    );
  }
}
