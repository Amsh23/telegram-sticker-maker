import type {
  InlineKeyboardMarkup,
  Language,
  PackFormat
} from "./telegram-types";
import { message } from "./messages";

export function mainMenuText(language: Language): string {
  return language === "fa"
    ? "👋 سلام! به Sticker Maker خوش اومدی.\n\nاز منوی زیر یکی از گزینه‌ها رو انتخاب کن."
    : "👋 Welcome to Sticker Maker!\n\nChoose an option from the menu.";
}

export function mainMenu(language: Language): InlineKeyboardMarkup {
  const fa = language === "fa";
  return {
    inline_keyboard: [
      [
        { text: fa ? "🆕 پک جدید" : "🆕 New pack", callback_data: "newpack" },
        { text: fa ? "📊 وضعیت" : "📊 Status", callback_data: "status" }
      ],
      [
        { text: fa ? "🔢 تعداد" : "🔢 Count", callback_data: "count" },
        { text: fa ? "📚 پک‌های من" : "📚 My packs", callback_data: "mypacks" }
      ],
      [
        { text: fa ? "➕ افزودن به پک" : "➕ Add to pack", callback_data: "add_link" },
        { text: fa ? "❓ راهنما" : "❓ Help", callback_data: "help" }
      ],
      [
        { text: fa ? "⚙️ تنظیمات" : "⚙️ Settings", callback_data: "settings" }
      ]
    ]
  };
}

export function confirmNewPack(language: Language): InlineKeyboardMarkup {
  const fa = language === "fa";
  return {
    inline_keyboard: [
      [
        {
          text: fa ? "✅ بله، پک جدید بساز" : "✅ Create new pack",
          callback_data: "newpack_confirm"
        },
        {
          text: fa ? "❌ منصرف شدم" : "❌ Cancel",
          callback_data: "main"
        }
      ]
    ]
  };
}

export function settingsMenu(language: Language): InlineKeyboardMarkup {
  const fa = language === "fa";
  return {
    inline_keyboard: [
      [
        { text: fa ? "فارسی" : "Persian", callback_data: "lang_fa" },
        { text: "English", callback_data: "lang_en" }
      ],
      [
        {
          text: fa ? "✏️ تغییر عنوان پک" : "✏️ Change pack title",
          callback_data: "set_title"
        },
        {
          text: fa ? "🏠 منوی اصلی" : "🏠 Main menu",
          callback_data: "main"
        }
      ]
    ]
  };
}

export function backMenu(language: Language): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [{
        text: language === "fa" ? "🏠 منوی اصلی" : "🏠 Main menu",
        callback_data: "main"
      }]
    ]
  };
}

export function completedPacksMenu(
  packs: Array<{ pack_name: string; title: string }>,
  language: Language
): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      ...packs.map(pack => [{
        text: `➕ ${pack.title}`,
        callback_data: pack.pack_name
      }]),
      [{
        text: language === "fa" ? "📄 خروجی تاریخچه" : "📄 Export history",
        callback_data: "export_history"
      }],
      [{
        text: language === "fa" ? "🏠 منوی اصلی" : "🏠 Main menu",
        callback_data: "main"
      }]
    ]
  };
}

export function formatLabel(format: PackFormat, language: Language): string {
  if (format === "static") return "🖼 Static / WEBP";
  if (format === "animated") return "🎞 Animated / TGS";
  if (format === "mixed") return "🔀 Mixed / All formats";
  return "🎬 Video / WEBM";
}

export function formatCountsText(
  language: Language,
  total: number,
  staticCount: number,
  animatedCount: number,
  videoCount: number
): string {
  const prefix = language === "fa" ? "مجموع" : "Total";
  return (
    `📦 ${prefix}: ${total}\n\n` +
    `🖼 Static: ${staticCount}\n` +
    `🎞 Animated: ${animatedCount}\n` +
    `🎬 Video: ${videoCount}`
  );
}

export function helpText(language: Language): string {
  if (language === "en") {
    return (
      "📖 Sticker Maker Help\n\n" +
      "1️⃣ Send /newpack and enter a title.\n" +
      "2️⃣ Forward static, animated, and video stickers.\n" +
      "3️⃣ The pack is created after 10 seconds of inactivity.\n" +
      "4️⃣ Send /done to create immediately.\n\n" +
      "/newpack — Start a pack\n/add — Append using a link\n/done — Create now\n/cancel — Cancel\n/count — Statistics\n/mypacks — Completed packs\n/export — Export history\n/status — Current status\n/settings — Settings\n/help — Help"
    );
  }

  return (
    "📖 راهنمای Sticker Maker\n\n" +
    "1️⃣ /newpack را بزن و عنوان پک را بفرست.\n" +
    "2️⃣ استیکرهای Static، Animated و Video را یکی‌یکی Forward کن.\n" +
    "   همه فرمت‌ها در یک پک واحد جمع می‌شوند.\n" +
    "3️⃣ بعد از ۱۰ ثانیه بی‌حرکتی پک خودکار ساخته می‌شود.\n" +
    "4️⃣ برای ساخت فوری /done را بزن.\n\n" +
    "دستورات:\n" +
    "/newpack — شروع پک جدید\n" +
    "/add — افزودن به پک موجود با لینک\n" +
    "/done — ساخت فوری\n" +
    "/cancel — لغو جمع‌آوری\n" +
    "/count — آمار استیکرها\n" +
    "/mypacks — پک‌های ساخته‌شده\n" +
    "/export — خروجی تاریخچه\n" +
    "/status — وضعیت فعلی\n" +
    "/settings — تنظیمات\n" +
    "/help — این راهنما"
  );
}

export function settingsText(language: Language): string {
  if (language === "en") {
    return (
      "⚙️ Settings\n\n" +
      "• Interface language: English\n" +
      "• Auto-finalization: 10 seconds\n" +
      "• Telegram regular pack limit: 120 stickers\n\n" +
      "Use the buttons below to change language or pack title."
    );
  }

  return (
    "⚙️ تنظیمات\n\n" +
    "• زبان رابط: فارسی\n" +
    "• ساخت خودکار: ۱۰ ثانیه بی‌حرکتی\n" +
    "• حداکثر هر فرمت: ۱۲۰ استیکر\n\n" +
    "برای تغییر عنوان پک فعلی از دکمه زیر استفاده کن."
  );
}

export function successText(
  language: Language,
  title: string,
  packs: Array<{ format: PackFormat; link: string; sticker_count: number }>
): string {
  const lines = packs.map(
    pack =>
      `${formatLabel(pack.format, language)} (${pack.sticker_count})\n${pack.link}`
  );

  const heading =
    language === "fa" ? "🎉 پک‌های شما آماده‌اند!" : "🎉 Your packs are ready!";
  const titleLabel = language === "fa" ? "عنوان" : "Title";

  return (
    heading + "\n\n" +
    `📦 ${titleLabel}: ${title}\n\n` +
    lines.join("\n\n")
  );
}

export function adminStatsText(
  language: Language,
  values: {
    users: number;
    collections: number;
    packs: number;
    stickers: number;
    static: number;
    animated: number;
    video: number;
  }
): string {
  return message(language, "admin_stats", values);
}
