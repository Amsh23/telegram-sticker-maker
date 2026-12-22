
import { DurableObject } from "cloudflare:workers";

interface Env {
  BOT_TOKEN: string;
  BOT_USERNAME: string;
  WEBHOOK_SECRET: string;
  SESSIONS: DurableObjectNamespace<StickerSession>;
}

type StickerFormat = "static" | "animated" | "video";

interface StickerItem {
  file_id: string;
  unique_id: string;
  format: StickerFormat;
  emoji: string;
}

interface Session {
  userId: number;
  chatId: number;
  title: string | null;
  waitingForTitle: boolean;
  stickers: StickerItem[];
  lastActivity: number;
}

interface TelegramMessage {
  message_id: number;
  chat: { id: number };
  from?: { id: number };
  text?: string;
  sticker?: {
    file_id: string;
    file_unique_id: string;
    is_animated: boolean;
    is_video: boolean;
    emoji?: string;
    type?: string;
  };
}

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
}

async function api(
  env: Env,
  method: string,
  data: Record<string, unknown>
): Promise<any> {
  const url =
    `https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`;

  let response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });

  let result: any = await response.json();

  // Handle Telegram rate limits
  if (!result.ok && result.error_code === 429) {
    const delay =
      Number(result.parameters?.retry_after || 2);

    await new Promise(resolve =>
      setTimeout(resolve, delay * 1000)
    );

    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data)
    });

    result = await response.json();
  }

  if (!result.ok) {
    throw new Error(
      result.description || `Telegram ${method} failed`
    );
  }

  return result.result;
}

async function sendMessage(
  env: Env,
  chatId: number,
  text: string
) {
  return api(env, "sendMessage", {
    chat_id: chatId,
    text
  });
}

function detectFormat(
  sticker: NonNullable<TelegramMessage["sticker"]>
): StickerFormat {
  if (sticker.is_video) return "video";
  if (sticker.is_animated) return "animated";
  return "static";
}

function createPackName(
  userId: number,
  botUsername: string
): string {
  const bot = botUsername.replace(/^@/, "").toLowerCase();

  // Telegram name: English letters, numbers and underscores.
  return `p${userId}_${Date.now()}_by_${bot}`;
}

export class StickerSession extends DurableObject<Env> {

  private async getSession(): Promise<Session | null> {
    return await this.ctx.storage.get<Session>("session")
      || null;
  }

  private async saveSession(session: Session) {
    await this.ctx.storage.put("session", session);
  }

  private async clearSession() {
    await this.ctx.storage.delete("session");
    await this.ctx.storage.deleteAlarm();
  }

  async fetch(request: Request): Promise<Response> {
    const update = await request.json() as TelegramUpdate;

    const message = update.message;

    if (!message?.from) {
      return new Response("Ignored");
    }

    const userId = message.from.id;
    const chatId = message.chat.id;

    // Only private chats
    if (userId !== chatId) {
      return new Response("Ignored");
    }

    let session = await this.getSession();

    const text = message.text?.trim() || "";

    // START
    if (text === "/start") {
      session = {
        userId,
        chatId,
        title: null,
        waitingForTitle: true,
        stickers: [],
        lastActivity: Date.now()
      };

      await this.saveSession(session);

      await sendMessage(
        this.env,
        chatId,
        "👋 Welcome to Sticker Maker!\n\n" +
        "First, send me your sticker pack name.\n\n" +
        "You can use Persian or English for the title."
      );

      return new Response("OK");
    }

    // Initialize missing session
    if (!session) {
      await sendMessage(
        this.env,
        chatId,
        "برای شروع دستور /start رو بفرست."
      );

      return new Response("OK");
    }

    // CANCEL
    if (text === "/cancel") {
      await this.clearSession();

      await sendMessage(
        this.env,
        chatId,
        "🗑 Sticker collection cancelled."
      );

      return new Response("OK");
    }

    // COUNT
    if (text === "/count") {
      const s = session.stickers;

      const staticCount =
        s.filter(x => x.format === "static").length;

      const animatedCount =
        s.filter(x => x.format === "animated").length;

      const videoCount =
        s.filter(x => x.format === "video").length;

      await sendMessage(
        this.env,
        chatId,
        `📦 Total: ${s.length}\n\n` +
        `🖼 Static: ${staticCount}\n` +
        `🎞 Animated: ${animatedCount}\n` +
        `🎬 Video: ${videoCount}`
      );

      return new Response("OK");
    }

    // DONE
    if (text === "/done") {
      await this.finishCollection(session);
      return new Response("OK");
    }

    // WAITING FOR PACK TITLE
    if (session.waitingForTitle && text) {
      if (text.startsWith("/")) {
        await sendMessage(
          this.env,
          chatId,
          "لطفاً اسم پک رو به‌صورت متن معمولی بفرست."
        );

        return new Response("OK");
      }

      if (text.length > 64) {
        await sendMessage(
          this.env,
          chatId,
          "❌ اسم پک باید حداکثر ۶۴ کاراکتر باشه."
        );

        return new Response("OK");
      }

      session.title = text;
      session.waitingForTitle = false;
      session.lastActivity = Date.now();

      await this.saveSession(session);

      await sendMessage(
        this.env,
        chatId,
        "✅ Pack name saved!\n\n" +
        `📦 ${text}\n\n` +
        "حالا استیکرها رو یکی‌یکی یا گروهی برام Forward کن.\n\n" +
        "⏱️ بعد از ۱۰ ثانیه توقف، پک خودکار ساخته می‌شه.\n" +
        "یا برای ساخت فوری /done رو بفرست."
      );

      return new Response("OK");
    }

    // RECEIVE STICKER
    if (message.sticker) {
      if (session.waitingForTitle || !session.title) {
        await sendMessage(
          this.env,
          chatId,
          "اول با /start شروع کن و اسم پک رو مشخص کن."
        );

        return new Response("OK");
      }

      const sticker = message.sticker;

      // Only regular stickers in this version
      if (sticker.type && sticker.type !== "regular") {
        await sendMessage(
          this.env,
          chatId,
          "⚠️ این استیکر از نوع Mask یا Custom Emoji است. نسخه فعلی فقط پک‌های معمولی رو مدیریت می‌کنه."
        );

        return new Response("OK");
      }

      // Duplicate check
      if (
        session.stickers.some(
          item => item.unique_id === sticker.file_unique_id
        )
      ) {
        await sendMessage(
          this.env,
          chatId,
          "⚠️ این استیکر قبلاً دریافت شده."
        );

        return new Response("OK");
      }

      // Telegram normal sticker set limit
      if (session.stickers.length >= 120) {
        await sendMessage(
          this.env,
          chatId,
          "❌ سقف ۱۲۰ استیکر این پک پر شده. /done رو بزن تا پک ساخته بشه."
        );

        return new Response("OK");
      }

      const item: StickerItem = {
        file_id: sticker.file_id,
        unique_id: sticker.file_unique_id,
        format: detectFormat(sticker),
        emoji: sticker.emoji || "✨"
      };

      session.stickers.push(item);
      session.lastActivity = Date.now();

      await this.saveSession(session);

      // Reset inactivity timer to 10 seconds
      await this.ctx.storage.setAlarm(
        Date.now() + 10_000
      );

      await sendMessage(
        this.env,
        chatId,
        `✅ Sticker added!\n\n` +
        `📦 Total: ${session.stickers.length}/120\n` +
        `🎨 Format: ${item.format}\n\n` +
        `برای ساخت فوری /done رو بزن.\n` +
        `در غیر این صورت ۱۰ ثانیه بعد از آخرین استیکر، خودکار ساخته می‌شه.`
      );

      return new Response("OK");
    }

    return new Response("Ignored");
  }

  // Automatic 10-second inactivity timer
  async alarm(): Promise<void> {
    const session = await this.getSession();

    if (!session || session.stickers.length === 0) {
      return;
    }

    const remaining =
      session.lastActivity + 10_000 - Date.now();

    if (remaining > 0) {
      await this.ctx.storage.setAlarm(
        Date.now() + remaining
      );

      return;
    }

    await this.finishCollection(session);
  }

  private async finishCollection(session: Session) {
    const { userId, chatId, title, stickers } = session;

    if (!title) {
      await sendMessage(
        this.env,
        chatId,
        "اول اسم پک رو مشخص کن."
      );

      return;
    }

    if (stickers.length === 0) {
      await sendMessage(
        this.env,
        chatId,
        "هنوز استیکری دریافت نکردم!"
      );

      return;
    }

    await this.ctx.storage.deleteAlarm();

    await sendMessage(
      this.env,
      chatId,
      "⏳ Building your sticker pack...\n" +
      `📦 ${stickers.length} stickers`
    );

    try {
      const packName = createPackName(
        userId,
        this.env.BOT_USERNAME
      );

      const inputStickers = stickers.map(item => ({
        sticker: item.file_id,
        format: item.format,
        emoji_list: [item.emoji]
      }));

      // Telegram accepts up to 50 initial stickers
      await api(this.env, "createNewStickerSet", {
        user_id: userId,
        name: packName,
        title: title,
        stickers: inputStickers.slice(0, 50),
        sticker_type: "regular"
      });

      // Add the remaining stickers
      for (const sticker of inputStickers.slice(50)) {
        await api(this.env, "addStickerToSet", {
          user_id: userId,
          name: packName,
          sticker
        });
      }

      const link =
        `https://t.me/addstickers/${packName}`;

      await sendMessage(
        this.env,
        chatId,
        "🎉 YOUR STICKER PACK IS READY!\n\n" +
        `📦 ${title}\n` +
        `🎨 Stickers: ${stickers.length}\n\n` +
        `🔗 ${link}\n\n` +
        "❤️ Enjoy your stickers!"
      );

      await this.clearSession();

    } catch (error) {
      console.error("Pack creation error:", error);

      await sendMessage(
        this.env,
        chatId,
        "❌ Failed to create the pack.\n\n" +
        `${String(error).slice(0, 2500)}\n\n` +
        "اطلاعات استیکرها نگه داشته شده. می‌تونی دوباره /done رو امتحان کنی."
      );
    }
  }
}

export default {
  async fetch(
    request: Request,
    env: Env
  ): Promise<Response> {

    if (request.method !== "POST") {
      return new Response(
        "Sticker Maker Bot is running!",
        { status: 200 }
      );
    }

    // Verify Telegram webhook secret
    const secret = request.headers.get(
      "X-Telegram-Bot-Api-Secret-Token"
    );

    if (secret !== env.WEBHOOK_SECRET) {
      return new Response("Unauthorized", {
        status: 401
      });
    }

    try {
      const update =
        await request.json() as TelegramUpdate;

      const userId = update.message?.from?.id;

      if (!userId) {
        return new Response("OK");
      }

      // Each Telegram user gets an isolated Durable Object
      const id = env.SESSIONS.idFromName(
        `user-${userId}`
      );

      const stub = env.SESSIONS.get(id);

      return await stub.fetch(
        "https://session.internal/update",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify(update)
        }
      );

    } catch (error) {
      console.error(error);

      return new Response("Internal Error", {
        status: 500
      });
    }
  }
};
