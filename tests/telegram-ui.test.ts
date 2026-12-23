import { describe, expect, it } from "vitest";
import {
  addModeMenu,
  adminDashboardMenu,
  adminDetailMenu,
  adminUserDetailMenu
} from "../src/telegram-ui";

describe("admin and add menus", () => {
  it("shows only the two explicit add modes", () => {
    const menu = addModeMenu("fa");
    const callbacks = menu.inline_keyboard
      .flat()
      .map(button => button.callback_data);

    expect(callbacks).toContain("add_whole");
    expect(callbacks).toContain("add_single");
    expect(callbacks).not.toContain("add_link");
  });

  it("keeps the admin dashboard to one clear action group", () => {
    const menu = adminDashboardMenu();
    expect(menu.inline_keyboard).toHaveLength(1);
    expect(menu.inline_keyboard[0].map(button =>
      button.callback_data
    )).toEqual(["admin_users", "admin_collections"]);
  });

  it("offers sticker viewing only for collections", () => {
    expect(adminDetailMenu("user", 123).inline_keyboard
      .flat()
      .map(button => button.callback_data)
    ).not.toContain("admin_view_col_123");

    expect(adminDetailMenu("collection", "collection-id")
      .inline_keyboard.flat().map(button => button.callback_data)
    ).toContain("admin_view_col_collection-id");
  });

  it("adds collection buttons to the user detail menu", () => {
    const menu = adminUserDetailMenu(123, [{
      collection_id: "collection-1",
      title: "Test pack",
      sticker_count: 12
    }]);

    expect(menu.inline_keyboard.flat().map(button =>
      button.callback_data
    )).toContain("admin_col_collection-1");
  });
});
