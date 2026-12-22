import { DurableObject } from "cloudflare:workers";
import {
  PackBuilder,
  detectFormat,
  parseStickerPackLink,
  validateTitle
} from "./pack-builder";
import { SessionStore } from "./session-store";
import { TelegramApi, TelegramApiError } from "./telegram-api";
import {
  BACK_MENU,
  CONFIRM_NEW_PACK,
  MAIN_MENU,
  MAIN_MENU_TEXT,
  SETTINGS_MENU,
  completedPacksMenu,
  formatCountsText,
  formatLabel,
  helpText,
  settingsText,
  successText
} from "./telegram-ui";
import type {
  CompletedPackRecord,
  Env,
  SessionRecord,
  StickerItem,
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
  { command: "help", description: "راهنما" },
  { command: "settings", description: "تنظیمات" },
  { command: "status", description: "وضعیت فعلی" }
];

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
    if (update.message) {
      await this.handleMessage(update.message);
      return;
    }

    if (update.callback_query) {
      await this.handleCallbackQuery(update.callback_query);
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
      await this.startLinkAdd(userId, chatId);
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
    if (command === "/help") {
      await this.sendMessage(chatId, helpText(), BACK_MENU);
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
        "دستور ناشناخته است. برای دیدن دستورات /help را بزن.",
        BACK_MENU
      );
      return;
    }

    if (text) {
      await this.sendMessage(
        chatId,
        "برای شروع /newpack را بزن، یا یک استیکر Forward کن.",
        BACK_MENU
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
        await this.startLinkAdd(userId, chatId);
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
      case "help":
        await this.sendMessage(chatId, helpText(), BACK_MENU);
        break;
      case "settings":
        await this.showSettings(chatId);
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
          "این گزینه دیگر قابل استفاده نیست.",
          BACK_MENU
        );
    }
  }

  private async showMainMenu(chatId: number): Promise<void> {
    await this.sendMessage(chatId, MAIN_MENU_TEXT, MAIN_MENU);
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
        "یک پک فعلی در حال جمع‌آوری است. آیا می‌خواهی آن را لغو و پک جدیدی شروع کنی؟",
        CONFIRM_NEW_PACK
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
        "پک فعلی در حال ساخته شدن است. لطفاً کمی صبر کن.",
        BACK_MENU
      );
      return;
    }

    await this.resetCollection(userId, chatId);
  }

  private async startLinkAdd(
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
        "پک فعلی در حال ساخته شدن است. لطفاً صبر کن.",
        BACK_MENU
      );
      return;
    }

    if (current?.phase === "collecting") {
      await this.sendMessage(
        chatId,
        "یک collection فعال داری. برای افزودن به پک، ابتدا /cancel را بزن.",
        BACK_MENU
      );
      return;
    }

    await this.ctx.storage.deleteAlarm();
    this.store.resetSession(userId, chatId, {
      mode: "append",
      waitingForPackLink: true
    });

    await this.sendMessage(
      chatId,
      "لینک پک Telegram را بفرست.\n\n" +
      "مثال:\nhttps://t.me/addstickers/PackName_by_BotUsername",
      BACK_MENU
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
        "لینک پک معتبر نیست. لینک t.me/addstickers/... را بفرست.",
        BACK_MENU
      );
      return;
    }

    try {
      const set = await this.api.getStickerSet(packName);

      if (set.sticker_type !== "regular") {
        await this.sendMessage(
          chatId,
          "این پک از نوع mask یا custom emoji است و قابل افزودن نیست.",
          BACK_MENU
        );
        return;
      }

      if (set.stickers.length >= 120) {
        await this.sendMessage(
          chatId,
          "این پک به سقف ۱۲۰ استیکر Telegram رسیده است.",
          BACK_MENU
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
        `✅ پک پیدا شد: ${set.title}\n\n` +
        `📦 تعداد فعلی: ${set.stickers.length}/120\n` +
        "اکنون استیکرهای جدید را Forward کن.\n" +
        "بعد از ۱۰ ثانیه بی‌حرکتی، استیکرها به همین پک اضافه می‌شوند.",
        BACK_MENU
      );
    } catch (error) {
      logError("get_sticker_set_failed", error);
      await this.sendMessage(
        chatId,
        "پک پیدا نشد یا قابل دسترسی نیست. لینک را بررسی کن.",
        BACK_MENU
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
        "این پک به سقف ۱۲۰ استیکر Telegram رسیده و امکان افزودن بیشتر ندارد.",
        BACK_MENU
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
        "پک فعلی در حال ساخته شدن است. لطفاً صبر کن.",
        BACK_MENU
      );
      return;
    }

    if (current?.phase === "collecting") {
      await this.sendMessage(
        chatId,
        "یک collection فعال داری. برای شروع افزودن، ابتدا /cancel را بزن.",
        BACK_MENU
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
      `➕ افزودن به پک «${pack.title}» شروع شد.\n\n` +
      "استیکرهای جدید را Forward کن.\n" +
      "بعد از ۱۰ ثانیه بی‌حرکتی، استیکرها به همین پک اضافه می‌شوند.",
      BACK_MENU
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
        "پک فعلی در حال ساخته شدن است و قابل جایگزینی نیست.",
        BACK_MENU
      );
      return;
    }

    await this.ctx.storage.deleteAlarm();
    this.store.resetSession(userId, chatId);
    await this.sendMessage(
      chatId,
      "🆕 پک جدید شروع شد.\n\n" +
      "عنوان پک را بفرست.\n" +
      "حداکثر ۶۴ کاراکتر."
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
          "عنوان پک باید حداکثر ۶۴ کاراکتر باشد."
        );
      } else if (result.reason === "command") {
        await this.sendMessage(
          chatId,
          "لطفاً عنوان پک را به‌صورت متن معمولی بفرست."
        );
      } else {
        await this.sendMessage(chatId, "عنوان پک نمی‌تواند خالی باشد.");
      }
      return;
    }

    this.store.setTitle(result.title);
    await this.sendMessage(
      chatId,
      `✅ عنوان ذخیره شد: ${result.title}\n\n` +
      "اکنون استیکرها را Forward کن.\n" +
      "۱۰ ثانیه بعد از آخرین استیکر پک ساخته می‌شود.",
      BACK_MENU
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
        "برای تغییر عنوان ابتدا /newpack را بزن.",
        BACK_MENU
      );
      return;
    }

    if (session.mode === "append") {
      await this.sendMessage(
        chatId,
        "در حالت افزودن به پک، عنوان پک قبلی قابل تغییر نیست.",
        BACK_MENU
      );
      return;
    }

    this.store.setWaitingForTitle();
    await this.sendMessage(
      chatId,
      "عنوان جدید پک را بفرست.\nحداکثر ۶۴ کاراکتر."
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
        "برای شروع /newpack را بزن.",
        BACK_MENU
      );
      return;
    }

    if (session.waiting_for_title || !session.title) {
      await this.sendMessage(
        chatId,
        "ابتدا عنوان پک را بفرست.",
        BACK_MENU
      );
      return;
    }

    if (session.phase !== "collecting") {
      await this.sendMessage(
        chatId,
        "پک فعلی در حال ساخته شدن است. لطفاً صبر کن.",
        BACK_MENU
      );
      return;
    }

    if (sticker.type && sticker.type !== "regular") {
      await this.sendMessage(
        chatId,
        "این استیکر Mask یا Custom Emoji است و در نسخه فعلی پشتیبانی نمی‌شود.",
        BACK_MENU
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
        "سقف ۱۲۰ استیکر این پک پر شده است. /done را بزن.",
        BACK_MENU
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
        "⚠️ این استیکر قبلاً اضافه شده است.",
        BACK_MENU
      );
      return;
    }

    await this.ctx.storage.setAlarm(Date.now() + 10_000);

    const updatedCounts = this.store.getFormatCounts();
    await this.sendMessage(
      chatId,
      `✅ استیکر اضافه شد.\n\n` +
      `📦 مجموع: ${updatedCounts.total}\n` +
      `🎨 فرمت: ${formatLabel(item.format)}\n\n` +
      "برای ساخت فوری /done را بزن.",
      BACK_MENU
    );
  }

  private async finishCollection(
    chatId?: number,
    recover = false
  ): Promise<void> {
    const session = this.store.getSession();

    if (!session) {
      await this.sendMessage(
        chatId ?? 0,
        "پک فعالی وجود ندارد. برای شروع /newpack را بزن.",
        BACK_MENU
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
        "پک در حال ساخته شدن است. لطفاً صبر کن.",
        BACK_MENU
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
        "ابتدا عنوان پک را بفرست.",
        BACK_MENU
      );
      return;
    }

    if (this.store.getStickerCount() === 0) {
      await this.sendMessage(
        session.chat_id,
        "هنوز استیکری اضافه نشده است.",
        BACK_MENU
      );
      return;
    }

    this.store.setPhase("finalizing");
    await this.ctx.storage.deleteAlarm();

    await this.sendMessage(
      session.chat_id,
      (session.mode === "append"
        ? "⏳ در حال افزودن استیکرها به پک...\n"
        : "⏳ در حال ساخت پک...\n") +
      `📦 تعداد استیکرها: ${this.store.getStickerCount()}`
    );

    try {
      const creatingSession = this.store.setPhase("creating");
      const completed = await this.packBuilder.build(creatingSession);
      const completedSession = this.store.getSession();

      if (!completedSession) {
        throw new Error("Session disappeared during pack creation");
      }

      await this.sendMessage(
        completedSession.chat_id,
        successText(
          completedSession.title ?? "Sticker Pack",
          completed
        ),
        BACK_MENU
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
        (session.mode === "append"
          ? "❌ افزودن به پک ناموفق بود.\n\n"
          : "❌ ساخت پک ناموفق بود.\n\n") +
        "اطلاعات جمع‌آوری‌شده حفظ شده است. دوباره /done را بزن.",
        BACK_MENU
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
      successText(session.title ?? "Sticker Pack", packs),
      BACK_MENU
    );
    this.store.markSuccessSent();
    this.store.clearSession();
    await this.ctx.storage.deleteAlarm();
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
        "پک در حال ساخته شدن است و نمی‌توان آن را لغو کرد.",
        BACK_MENU
      );
      return;
    }

    if (!session) {
      await this.sendMessage(
        chatId,
        "پک فعالی برای لغو وجود ندارد.",
        BACK_MENU
      );
      return;
    }

    this.store.clearSession();
    await this.ctx.storage.deleteAlarm();
    await this.sendMessage(
      chatId,
      "🗑 جمع‌آوری لغو شد.",
      BACK_MENU
    );
  }

  private async showCount(chatId: number): Promise<void> {
    const session = this.store.getSession();
    if (!session) {
      await this.sendMessage(
        chatId,
        "پک فعالی وجود ندارد.",
        BACK_MENU
      );
      return;
    }

    const counts = this.store.getFormatCounts();
    await this.sendMessage(
      chatId,
      formatCountsText(
        counts.total,
        counts.static,
        counts.animated,
        counts.video
      ),
      BACK_MENU
    );
  }

  private async showMyPacks(chatId: number): Promise<void> {
    const packs = this.store.getCompletedPacks(20);

    if (packs.length === 0) {
      await this.sendMessage(
        chatId,
        "هنوز پک ساخته‌شده‌ای ثبت نشده است.",
        BACK_MENU
      );
      return;
    }

    const lines = packs.map(pack =>
      `${formatLabel(pack.format)} — ${pack.title}\n${pack.link}`
    );

    await this.sendMessage(
      chatId,
      "📚 پک‌های ساخته‌شده:\n\n" +
      `${lines.join("\n\n")}\n\n` +
      "روی «➕» هر پک بزن تا استیکرهای جدید به آن اضافه شوند.",
      completedPacksMenu(packs)
    );
  }

  private async showSettings(chatId: number): Promise<void> {
    this.store.getSettings();
    await this.sendMessage(
      chatId,
      settingsText(),
      SETTINGS_MENU
    );
  }

  private async showStatus(chatId: number): Promise<void> {
    const session = this.store.getSession();

    if (!session) {
      await this.sendMessage(
        chatId,
        "پک فعالی وجود ندارد.",
        BACK_MENU
      );
      return;
    }

    if (session.phase === "collecting") {
      const counts = this.store.getFormatCounts();
      await this.sendMessage(
        chatId,
        `📊 وضعیت جمع‌آوری\n\n` +
        (session.mode === "append"
          ? `افزودن به پک: ${session.target_pack_title ?? session.title}\n`
          : `عنوان: ${session.title ?? "هنوز مشخص نشده"}\n`) +
        formatCountsText(
          counts.total,
          counts.static,
          counts.animated,
          counts.video
        ),
        BACK_MENU
      );
      return;
    }

    if (session.phase === "failed") {
      await this.sendMessage(
        chatId,
        "❌ ساخت پک ناموفق بود.\n" +
        "اطلاعات حفظ شده است. برای تلاش دوباره /done را بزن.",
        BACK_MENU
      );
      return;
    }

    await this.sendMessage(
      chatId,
      "⏳ پک در حال ساخته شدن است.",
      BACK_MENU
    );
  }

  private async sendMessage(
    chatId: number,
    text: string,
    replyMarkup?: Parameters<TelegramApi["sendMessage"]>[2]
  ): Promise<void> {
    await this.api.sendMessage(chatId, text, replyMarkup);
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
