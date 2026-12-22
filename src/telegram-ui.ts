import type {
  InlineKeyboardMarkup,
  PackFormat
} from "./telegram-types";

export const MAIN_MENU_TEXT =
  "👋 سلام! به Sticker Maker خوش اومدی.\n\n" +
  "از منوی زیر یکی از گزینه‌ها رو انتخاب کن.";

export const MAIN_MENU: InlineKeyboardMarkup = {
  inline_keyboard: [
    [
      { text: "🆕 پک جدید", callback_data: "newpack" },
      { text: "📊 وضعیت", callback_data: "status" }
    ],
    [
      { text: "🔢 تعداد", callback_data: "count" },
      { text: "📚 پک‌های من", callback_data: "mypacks" }
    ],
    [
      { text: "➕ افزودن به پک", callback_data: "add_link" },
      { text: "❓ راهنما", callback_data: "help" }
    ],
    [
      { text: "⚙️ تنظیمات", callback_data: "settings" }
    ]
  ]
};

export const CONFIRM_NEW_PACK: InlineKeyboardMarkup = {
  inline_keyboard: [
    [
      { text: "✅ بله، پک جدید بساز", callback_data: "newpack_confirm" },
      { text: "❌ منصرف شدم", callback_data: "main" }
    ]
  ]
};

export const SETTINGS_MENU: InlineKeyboardMarkup = {
  inline_keyboard: [
    [
      { text: "✏️ تغییر عنوان پک", callback_data: "set_title" },
      { text: "🏠 منوی اصلی", callback_data: "main" }
    ]
  ]
};

export const BACK_MENU: InlineKeyboardMarkup = {
  inline_keyboard: [
    [{ text: "🏠 منوی اصلی", callback_data: "main" }]
  ]
};

export function completedPacksMenu(
  packs: Array<{ pack_name: string; title: string }>
): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      ...packs.map(pack => [{
        text: `➕ ${pack.title}`,
        callback_data: pack.pack_name
      }]),
      [{ text: "🏠 منوی اصلی", callback_data: "main" }]
    ]
  };
}

export function formatLabel(format: PackFormat): string {
  if (format === "static") return "🖼 Static / WEBP";
  if (format === "animated") return "🎞 Animated / TGS";
  if (format === "mixed") return "🔀 Mixed / All formats";
  return "🎬 Video / WEBM";
}

export function formatCountsText(
  total: number,
  staticCount: number,
  animatedCount: number,
  videoCount: number
): string {
  return (
    `📦 مجموع: ${total}\n\n` +
    `🖼 Static: ${staticCount}\n` +
    `🎞 Animated: ${animatedCount}\n` +
    `🎬 Video: ${videoCount}`
  );
}

export function helpText(): string {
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
    "/status — وضعیت فعلی\n" +
    "/settings — تنظیمات\n" +
    "/help — این راهنما"
  );
}

export function settingsText(): string {
  return (
    "⚙️ تنظیمات\n\n" +
    "• زبان رابط: فارسی\n" +
    "• ساخت خودکار: ۱۰ ثانیه بی‌حرکتی\n" +
    "• حداکثر هر فرمت: ۱۲۰ استیکر\n\n" +
    "برای تغییر عنوان پک فعلی از دکمه زیر استفاده کن."
  );
}

export function successText(
  title: string,
  packs: Array<{ format: PackFormat; link: string; sticker_count: number }>
): string {
  const lines = packs.map(
    pack =>
      `${formatLabel(pack.format)} (${pack.sticker_count})\n${pack.link}`
  );

  return (
    "🎉 پک‌های شما آماده‌اند!\n\n" +
    `📦 عنوان: ${title}\n\n` +
    lines.join("\n\n")
  );
}
