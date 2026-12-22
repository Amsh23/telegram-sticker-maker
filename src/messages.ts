import type { Language } from "./telegram-types";

export type MessageKey =
  | "unknown_command"
  | "no_session"
  | "no_active_collection"
  | "collection_active"
  | "pack_in_progress"
  | "title_prompt"
  | "title_saved"
  | "title_too_long"
  | "title_command"
  | "title_empty"
  | "title_change_prompt"
  | "title_change_forbidden"
  | "sticker_not_regular"
  | "limit_reached"
  | "duplicate_sticker"
  | "sticker_added"
  | "pack_importing"
  | "pack_imported"
  | "pack_import_failed"
  | "no_title"
  | "no_stickers"
  | "building"
  | "build_failed"
  | "collection_cancelled"
  | "no_collection_cancel"
  | "no_packs"
  | "pack_list"
  | "status_failed"
  | "status_building"
  | "link_prompt"
  | "invalid_link"
  | "pack_not_found"
  | "pack_not_regular"
  | "pack_full"
  | "pack_found"
  | "append_started"
  | "active_collection_append"
  | "export_empty"
  | "export_sent"
  | "admin_unauthorized"
  | "admin_stats";

type MessageValues = Record<string, string | number>;

const MESSAGES: Record<
  Language,
  Record<MessageKey, string>
> = {
  fa: {
    unknown_command: "دستور ناشناخته است. برای دیدن دستورات /help را بزن.",
    no_session: "برای شروع /newpack را بزن.",
    no_active_collection: "پک فعالی وجود ندارد.",
    collection_active:
      "یک پک فعلی در حال جمع‌آوری است. آیا می‌خواهی آن را لغو و پک جدیدی شروع کنی؟",
    pack_in_progress:
      "پک فعلی در حال ساخته شدن است. لطفاً کمی صبر کن.",
    title_prompt:
      "🆕 پک جدید شروع شد.\n\nعنوان پک را بفرست.\nحداکثر ۶۴ کاراکتر.",
    title_saved:
      "✅ عنوان ذخیره شد: {title}\n\nاکنون استیکرها را Forward کن.\n۱۰ ثانیه بعد از آخرین استیکر پک ساخته می‌شود.",
    title_too_long: "عنوان پک باید حداکثر ۶۴ کاراکتر باشد.",
    title_command:
      "لطفاً عنوان پک را به‌صورت متن معمولی بفرست.",
    title_empty: "عنوان پک نمی‌تواند خالی باشد.",
    title_change_prompt:
      "عنوان جدید پک را بفرست.\nحداکثر ۶۴ کاراکتر.",
    title_change_forbidden:
      "در حالت افزودن به پک، عنوان پک قبلی قابل تغییر نیست.",
    sticker_not_regular:
      "این استیکر Mask یا Custom Emoji است و در نسخه فعلی پشتیبانی نمی‌شود.",
    limit_reached:
      "سقف ۱۲۰ استیکر این پک پر شده است. /done را بزن.",
    duplicate_sticker: "⚠️ این استیکر قبلاً اضافه شده است.",
    sticker_added:
      "✅ استیکر اضافه شد.\n\n📦 مجموع: {count}\n🎨 فرمت: {format}\n\nبرای ساخت فوری /done را بزن.",
    pack_importing:
      "⏳ در حال وارد کردن کل پک «{title}»...",
    pack_imported:
      "✅ {added} استیکر از پک «{title}» اضافه شد.\n{duplicates} استیکر تکراری رد شد.\n{omitted} استیکر به دلیل سقف ۱۲۰ اضافه نشد.",
    pack_import_failed:
      "❌ وارد کردن پک ناموفق بود. لینک یا استیکر را بررسی کن.",
    no_title: "ابتدا عنوان پک را بفرست.",
    no_stickers: "هنوز استیکری اضافه نشده است.",
    building:
      "⏳ در حال ساخت پک...\n📦 تعداد استیکرها: {count}",
    build_failed:
      "❌ ساخت پک ناموفق بود.\n\nاطلاعات جمع‌آوری‌شده حفظ شده است. دوباره /done را بزن.",
    collection_cancelled: "🗑 جمع‌آوری لغو شد.",
    no_collection_cancel: "پک فعالی برای لغو وجود ندارد.",
    no_packs: "هنوز پک ساخته‌شده‌ای ثبت نشده است.",
    pack_list:
      "📚 پک‌های ساخته‌شده:\n\n{packs}\n\nروی «➕» هر پک بزن تا استیکرهای جدید به آن اضافه شوند.",
    status_failed:
      "❌ ساخت پک ناموفق بود.\nاطلاعات حفظ شده است. برای تلاش دوباره /done را بزن.",
    status_building: "⏳ پک در حال ساخته شدن است.",
    link_prompt:
      "لینک پک Telegram را بفرست.\n\nمثال:\nhttps://t.me/addstickers/PackName_by_BotUsername",
    invalid_link:
      "لینک پک معتبر نیست. لینک t.me/addstickers/... را بفرست.",
    pack_not_found:
      "پک پیدا نشد یا قابل دسترسی نیست. لینک را بررسی کن.",
    pack_not_regular:
      "این پک از نوع mask یا custom emoji است و قابل افزودن نیست.",
    pack_full: "این پک به سقف ۱۲۰ استیکر Telegram رسیده است.",
    pack_found:
      "✅ پک پیدا شد: {title}\n\n📦 تعداد فعلی: {count}/120\nاکنون استیکرهای جدید را Forward کن.\nبعد از ۱۰ ثانیه بی‌حرکتی، استیکرها به همین پک اضافه می‌شوند.",
    append_started:
      "➕ افزودن به پک «{title}» شروع شد.\n\nاستیکرهای جدید را Forward کن.\nبعد از ۱۰ ثانیه بی‌حرکتی، استیکرها به همین پک اضافه می‌شوند.",
    active_collection_append:
      "یک collection فعال داری. برای افزودن به پک، ابتدا /cancel را بزن.",
    export_empty: "هنوز تاریخچه‌ای برای خروجی وجود ندارد.",
    export_sent: "📄 خروجی تاریخچه پک‌ها آماده شد.",
    admin_unauthorized: "دسترسی این دستور فقط برای admin ربات است.",
    admin_stats:
      "📊 آمار سراسری ربات\n\n👤 کاربران: {users}\n📦 مجموعه‌ها: {collections}\n🎨 پک‌ها: {packs}\n🖼 استیکرها: {stickers}\n\nStatic: {static}\nAnimated: {animated}\nVideo: {video}"
  },
  en: {
    unknown_command: "Unknown command. Send /help to see available commands.",
    no_session: "Send /newpack to start.",
    no_active_collection: "There is no active collection.",
    collection_active:
      "A collection is active. Cancel it and start a new pack?",
    pack_in_progress:
      "The current pack is being created. Please wait.",
    title_prompt:
      "🆕 New pack started.\n\nSend the pack title.\nMaximum 64 characters.",
    title_saved:
      "✅ Title saved: {title}\n\nNow forward stickers.\nThe pack will be created 10 seconds after the last sticker.",
    title_too_long: "The pack title must be at most 64 characters.",
    title_command: "Please send the pack title as normal text.",
    title_empty: "The pack title cannot be empty.",
    title_change_prompt:
      "Send the new pack title.\nMaximum 64 characters.",
    title_change_forbidden:
      "The existing pack title cannot be changed while appending.",
    sticker_not_regular:
      "This is a mask or custom emoji sticker and is not supported.",
    limit_reached:
      "The 120-sticker Telegram limit has been reached. Send /done.",
    duplicate_sticker: "⚠️ This sticker was already added.",
    sticker_added:
      "✅ Sticker added.\n\n📦 Total: {count}\n🎨 Format: {format}\n\nSend /done to create immediately.",
    pack_importing:
      "⏳ Importing the complete «{title}» pack...",
    pack_imported:
      "✅ Added {added} stickers from «{title}».\nSkipped {duplicates} duplicates.\nDid not add {omitted} stickers because of the 120-sticker limit.",
    pack_import_failed:
      "❌ Pack import failed. Check the sticker or pack link.",
    no_title: "Send the pack title first.",
    no_stickers: "No stickers have been added yet.",
    building:
      "⏳ Creating the pack...\n📦 Sticker count: {count}",
    build_failed:
      "❌ Pack creation failed.\n\nCollection data was preserved. Send /done to retry.",
    collection_cancelled: "🗑 Collection cancelled.",
    no_collection_cancel: "There is no active collection to cancel.",
    no_packs: "No completed packs have been saved yet.",
    pack_list:
      "📚 Completed packs:\n\n{packs}\n\nTap «➕» on a pack to append stickers.",
    status_failed:
      "❌ Pack creation failed.\nData was preserved. Send /done to retry.",
    status_building: "⏳ The pack is being created.",
    link_prompt:
      "Send the Telegram pack link.\n\nExample:\nhttps://t.me/addstickers/PackName_by_BotUsername",
    invalid_link:
      "Invalid pack link. Send a t.me/addstickers/... link.",
    pack_not_found:
      "The pack was not found or is not accessible. Check the link.",
    pack_not_regular:
      "This pack is mask or custom emoji and cannot be appended.",
    pack_full: "This pack has reached Telegram's 120-sticker limit.",
    pack_found:
      "✅ Pack found: {title}\n\n📦 Current count: {count}/120\nNow forward new stickers.\nThe stickers will be added 10 seconds after the last one.",
    append_started:
      "➕ Appending to «{title}».\n\nForward new stickers.\nThey will be added 10 seconds after the last one.",
    active_collection_append:
      "A collection is active. Send /cancel before appending.",
    export_empty: "There is no history to export yet.",
    export_sent: "📄 Pack history export is ready.",
    admin_unauthorized: "This command is restricted to the bot admin.",
    admin_stats:
      "📊 Global bot statistics\n\n👤 Users: {users}\n📦 Collections: {collections}\n🎨 Packs: {packs}\n🖼 Stickers: {stickers}\n\nStatic: {static}\nAnimated: {animated}\nVideo: {video}"
  }
};

export function message(
  language: Language,
  key: MessageKey,
  values: MessageValues = {}
): string {
  let text = MESSAGES[language][key];

  for (const [name, value] of Object.entries(values)) {
    text = text.replaceAll(`{${name}}`, String(value));
  }

  return text;
}
