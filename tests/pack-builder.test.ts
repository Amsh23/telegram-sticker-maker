import { describe, expect, it } from "vitest";
import {
  createPackName,
  detectFormat,
  groupStickersByFormat,
  parseStickerPackLink,
  validateTitle
} from "../src/pack-builder";
import type { StickerItem, TelegramSticker } from "../src/telegram-types";

describe("sticker format detection", () => {
  it("detects static, animated, and video stickers", () => {
    expect(detectFormat({
      file_id: "static",
      file_unique_id: "static"
    } satisfies TelegramSticker)).toBe("static");

    expect(detectFormat({
      file_id: "animated",
      file_unique_id: "animated",
      is_animated: true
    } satisfies TelegramSticker)).toBe("animated");

    expect(detectFormat({
      file_id: "video",
      file_unique_id: "video",
      is_video: true,
      is_animated: true
    } satisfies TelegramSticker)).toBe("video");
  });
});

describe("title validation", () => {
  it("uses Unicode code points for the 64-character limit", () => {
    expect(validateTitle("🙂".repeat(64)).valid).toBe(true);
    expect(validateTitle("🙂".repeat(65)).reason).toBe("too_long");
  });

  describe("sticker pack link parsing", () => {
    it("accepts Telegram links and bare pack names", () => {
      expect(parseStickerPackLink(
        "https://t.me/addstickers/MyPack_by_TestBot"
      )).toBe("MyPack_by_TestBot");
      expect(parseStickerPackLink(
        "t.me/addstickers/MyPack_by_TestBot"
      )).toBe("MyPack_by_TestBot");
      expect(parseStickerPackLink(
        "MyPack_by_TestBot"
      )).toBe("MyPack_by_TestBot");
    });

    it("rejects invalid links", () => {
      expect(parseStickerPackLink(
        "https://example.com/addstickers/MyPack"
      )).toBeNull();
      expect(parseStickerPackLink(
        "123_pack"
      )).toBeNull();
    });
  });

  it("rejects commands and empty titles", () => {
    expect(validateTitle("/done").reason).toBe("command");
    expect(validateTitle("   ").reason).toBe("empty");
  });
});

describe("pack name generation", () => {
  it("creates a Telegram-compatible name", () => {
    const name = createPackName(
      1234567890,
      "@MyBot",
      1_800_000_000_000,
      "abcdef01"
    );

    expect(name).toMatch(/^p1234567890_[a-z0-9]+_[a-f0-9]{6}_by_mybot$/);
    expect(name.length).toBeLessThanOrEqual(64);
  });
});

describe("format grouping", () => {
  it("groups stickers without changing their order", () => {
    const stickers: StickerItem[] = [
      {
        file_id: "a",
        unique_id: "a",
        format: "animated",
        emoji: "✨",
        position: 0
      },
      {
        file_id: "b",
        unique_id: "b",
        format: "static",
        emoji: "✨",
        position: 1
      }
    ];

    const grouped = groupStickersByFormat(stickers);
    expect(grouped.static.map(sticker => sticker.unique_id)).toEqual(["b"]);
    expect(grouped.animated.map(sticker => sticker.unique_id)).toEqual(["a"]);
    expect(grouped.video).toEqual([]);
  });
});
