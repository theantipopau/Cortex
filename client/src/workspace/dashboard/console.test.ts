import { beforeEach, describe, expect, it } from "vitest";
import {
  CONSOLE_HEIGHT_KEY, CONSOLE_MAX, CONSOLE_MIN, CONSOLE_WIDTH_KEY, clampConsoleWidth, consoleStatusWord, defaultConsoleHeight, defaultConsoleWidth, isConsoleDrawer,
  readConsoleHeight, readConsoleWidth, saveConsoleHeight, saveConsoleWidth,
} from "./console";

beforeEach(() => { localStorage.clear(); });

describe("console geometry", () => {
  it("defaults to 30% and exactly 400 px at 1366", () => {
    expect(defaultConsoleWidth(1366)).toBe(400);
    expect(defaultConsoleWidth(1600)).toBe(480);
    expect(defaultConsoleWidth(2560)).toBe(CONSOLE_MAX);
  });

  it("clamps the splitter to 380–720 px", () => {
    expect(clampConsoleWidth(100)).toBe(CONSOLE_MIN);
    expect(clampConsoleWidth(500)).toBe(500);
    expect(clampConsoleWidth(900)).toBe(CONSOLE_MAX);
  });

  it("persists and restores a clamped width", () => {
    saveConsoleWidth(1000);
    expect(localStorage.getItem(CONSOLE_WIDTH_KEY)).toBe(String(CONSOLE_MAX));
    expect(readConsoleWidth(1366)).toBe(CONSOLE_MAX);
    saveConsoleWidth(444);
    expect(readConsoleWidth(2560)).toBe(444);
  });

  it("switches to the bottom drawer below 1280 and defaults it to 35%", () => {
    expect(isConsoleDrawer(1279)).toBe(true);
    expect(isConsoleDrawer(1280)).toBe(false);
    expect(defaultConsoleHeight(800)).toBe(280);
    expect(defaultConsoleHeight(400)).toBe(180);
  });

  it("persists and restores the drawer height", () => {
    saveConsoleHeight(333);
    expect(localStorage.getItem(CONSOLE_HEIGHT_KEY)).toBe("333");
    expect(readConsoleHeight(800)).toBe(333);
    expect(readConsoleHeight(400)).toBe(220);
  });

  it("uses only READY, DELEGATING or SWITCHING", () => {
    expect(consoleStatusWord("ready", "idle")).toBe("READY");
    expect(consoleStatusWord("working", "running")).toBe("READY");
    expect(consoleStatusWord("delegating", "idle")).toBe("DELEGATING");
    expect(consoleStatusWord("starting", "starting")).toBe("SWITCHING");
  });
});
