import { describe, expect, it } from "vitest";

import { isBrowserCoveredByOverlay, resolveTab } from "./browserStore";
import type { BrowserState, BrowserTab } from "@/types/browser";

const tabs: BrowserTab[] = [
  { id: "t1", url: "https://www.youtube.com/watch?v=abc" },
  { id: "t2", url: "https://mail.google.com/mail/u/0" },
  { id: "t3", url: "https://stackoverflow.com/questions/1" },
  { id: "t4", url: "https://www.google.com/search?q=lofi" },
];

describe("resolveTab", () => {
  it("finds tabs by position", () => {
    expect(resolveTab(tabs, "t1", 2)?.id).toBe("t2");
    expect(resolveTab(tabs, "t1", -1)?.id).toBe("t4");
    expect(resolveTab(tabs, "t1", 9)).toBeNull();
    expect(resolveTab(tabs, "t4", "next")?.id).toBe("t1");
    expect(resolveTab(tabs, "t1", "previous")?.id).toBe("t4");
  });

  it("finds tabs by site name", () => {
    expect(resolveTab(tabs, "t1", "youtube")?.id).toBe("t1");
    expect(resolveTab(tabs, "t1", "gmail")?.id).toBe("t2");
    expect(resolveTab(tabs, "t1", "stack overflow")?.id).toBe("t3");
    expect(resolveTab(tabs, "t1", "the google")?.id).toBe("t4");
    expect(resolveTab(tabs, "t1", "netflix")).toBeNull();
    expect(resolveTab([], null, "youtube")).toBeNull();
  });
});

describe("isBrowserCoveredByOverlay", () => {
  const state = { alwaysOnTop: false } as BrowserState;

  it("hides the browser only while a sheet sits above it", () => {
    expect(isBrowserCoveredByOverlay({ overlayCount: 0, raisedAboveOverlays: false, state })).toBe(false);
    expect(isBrowserCoveredByOverlay({ overlayCount: 1, raisedAboveOverlays: false, state })).toBe(true);
    expect(isBrowserCoveredByOverlay({ overlayCount: 1, raisedAboveOverlays: true, state })).toBe(false);
    expect(
      isBrowserCoveredByOverlay({ overlayCount: 1, raisedAboveOverlays: false, state: { ...state, alwaysOnTop: true } })
    ).toBe(false);
  });
});
