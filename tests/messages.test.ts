import { describe, expect, it } from "vitest";
import { message } from "../src/messages";

describe("localized messages", () => {
  it("returns Persian and English variants", () => {
    expect(message("fa", "no_packs")).toContain("هنوز");
    expect(message("en", "no_packs")).toContain("No completed");
  });

  it("replaces template variables", () => {
    expect(message("en", "title_saved", {
      title: "Test Pack"
    })).toContain("Test Pack");
  });
});
