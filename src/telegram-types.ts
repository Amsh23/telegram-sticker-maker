export interface Env {
  BOT_TOKEN: string;
  BOT_USERNAME: string;
  WEBHOOK_SECRET: string;
  ADMIN_USER_ID: string;
  SESSIONS: DurableObjectNamespace;
  STATS: DurableObjectNamespace;
}

export type StickerFormat = "static" | "animated" | "video";
export type Language = "fa" | "en";
export type PackFormat = StickerFormat | "mixed";
export type StickerType = "regular" | "mask" | "custom_emoji";
export type CollectionMode = "create" | "append";
export type StickerImportMode = "whole" | "individual";
export type CollectionPhase =
  | "collecting"
  | "finalizing"
  | "creating"
  | "completed"
  | "failed";

export interface TelegramSticker {
  file_id: string;
  file_unique_id: string;
  type?: StickerType;
  is_animated?: boolean;
  is_video?: boolean;
  emoji?: string;
  set_name?: string;
}

export interface TelegramMessage {
  message_id: number;
  chat: { id: number; type?: string };
  from?: {
    id: number;
    username?: string;
    first_name?: string;
  };
  text?: string;
  sticker?: TelegramSticker;
}

export interface TelegramCallbackQuery {
  id: string;
  from: {
    id: number;
    username?: string;
    first_name?: string;
  };
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

export interface StickerItem {
  file_id: string;
  unique_id: string;
  format: StickerFormat;
  emoji: string;
  position: number;
}

export interface SessionRecord {
  user_id: number;
  chat_id: number;
  collection_id: string;
  title: string | null;
  waiting_for_title: boolean;
  waiting_for_pack_link: boolean;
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
  success_sent: boolean;
  error_code: string | null;
  error_message: string | null;
}

export interface PackPartRecord {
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

export interface CompletedPackRecord {
  pack_name: string;
  collection_id: string;
  title: string;
  format: PackFormat;
  sticker_count: number;
  link: string;
  created_at: number;
}

export interface TelegramStickerSet {
  name: string;
  title: string;
  sticker_type: "regular" | "mask" | "custom_emoji";
  stickers: TelegramSticker[];
}

export interface InputSticker {
  sticker: string;
  format: PackFormat;
  emoji_list: string[];
}

export interface InlineKeyboardButton {
  text: string;
  callback_data?: string;
  url?: string;
}

export interface InlineKeyboardMarkup {
  inline_keyboard: InlineKeyboardButton[][];
}
