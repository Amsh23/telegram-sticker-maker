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

interface StatsRequest {
  action: "record" | "get";
  user_id?: number;
  collection_id?: string;
  sticker_count?: number;
  pack_count?: number;
  static_count?: number;
  animated_count?: number;
  video_count?: number;
}

export class StatsStore extends DurableObject<Env> {
  constructor(
    ctx: DurableObjectState<Env>,
    env: Env
  ) {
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

      this.ctx.storage.sql.exec(`
        INSERT OR IGNORE INTO stats (
          id, updated_at
        ) VALUES (1, ?)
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

      if (body.action === "get") {
        const stats = this.getStats();
        return Response.json(stats);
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
          collection_id, recorded_at
        ) VALUES (?, ?)
      `, body.collection_id, now);

      if (collection.rowsWritten === 0) {
        return;
      }

      this.ctx.storage.sql.exec(`
        INSERT INTO stats_users (
          user_id, first_seen_at, last_seen_at
        ) VALUES (?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          last_seen_at = excluded.last_seen_at
      `, body.user_id, now, now);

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
}
