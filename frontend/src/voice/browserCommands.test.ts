import { describe, expect, it } from "vitest";
import { parseBrowserVoiceCommand, normalizeUrl } from "./browserCommands";

describe("Browser Commands Voice & Text Parser", () => {
  it("normalizes known websites to full URLs", () => {
    expect(normalizeUrl("youtube")).toBe("https://www.youtube.com");
    expect(normalizeUrl("google")).toBe("https://www.google.com");
    expect(normalizeUrl("github")).toBe("https://github.com");
    expect(normalizeUrl("reddit")).toBe("https://www.reddit.com");
    expect(normalizeUrl("https://example.com")).toBe("https://example.com");
    expect(normalizeUrl("ai.google.dev")).toBe("https://ai.google.dev");
  });

  it("normalizes search query when not a url", () => {
    expect(normalizeUrl("quantum computers")).toContain("google.com/search?q=quantum%20computers");
  });

  it("parses open commands", () => {
    const cmd1 = parseBrowserVoiceCommand("open youtube");
    expect(cmd1).not.toBeNull();
    expect(cmd1?.action).toBe("open");
    expect(cmd1?.url).toBe("https://www.youtube.com");

    const cmd2 = parseBrowserVoiceCommand("navigate to github.com");
    expect(cmd2).not.toBeNull();
    expect(cmd2?.action).toBe("navigate");
    expect(cmd2?.url).toBe("https://github.com");
  });

  it("routes browser apps, URL commands, and web searches to the floating browser", () => {
    expect(parseBrowserVoiceCommand("open youtube.com")?.action).toBe("open");
    expect(parseBrowserVoiceCommand("open youtube.com.")?.action).toBe("open");
    expect(parseBrowserVoiceCommand("go to youtube.com")?.action).toBe("navigate");
    expect(parseBrowserVoiceCommand("open chrome")?.action).toBe("open");
    expect(parseBrowserVoiceCommand("open edge")?.action).toBe("open");
    expect(parseBrowserVoiceCommand("open browser")?.action).toBe("open");
    expect(parseBrowserVoiceCommand("open youtube.com")?.url).toBe("https://youtube.com");
    expect(parseBrowserVoiceCommand("open youtube.com.")?.url).toBe("https://youtube.com");
    expect(parseBrowserVoiceCommand("search for python tutorials")?.url).toBe(
      "https://www.google.com/search?q=python%20tutorials"
    );
    expect(parseBrowserVoiceCommand("google python tutorials")?.url).toBe(
      "https://www.google.com/search?q=python%20tutorials"
    );
  });

  it("parses window management commands", () => {
    expect(parseBrowserVoiceCommand("minimize browser")?.action).toBe("hide");
    expect(parseBrowserVoiceCommand("hide browser")?.action).toBe("hide");
    expect(parseBrowserVoiceCommand("show browser")?.action).toBe("show");
    expect(parseBrowserVoiceCommand("restore browser")?.action).toBe("show");
    expect(parseBrowserVoiceCommand("maximize browser")?.action).toBe("maximize");
    expect(parseBrowserVoiceCommand("expand browser")?.action).toBe("maximize");
    expect(parseBrowserVoiceCommand("close browser")?.action).toBe("close");
    expect(parseBrowserVoiceCommand("float browser")?.action).toBe("float");
    expect(parseBrowserVoiceCommand("keep browser always on top")?.action).toBe("always-on-top");
    expect(parseBrowserVoiceCommand("keep browser always on top")?.alwaysOnTop).toBe(true);
    expect(parseBrowserVoiceCommand("unpin browser")?.alwaysOnTop).toBe(false);
  });

  it("parses snap positions", () => {
    expect(parseBrowserVoiceCommand("move browser to the right")?.snapPosition).toBe("right-half");
    expect(parseBrowserVoiceCommand("move browser to the left")?.snapPosition).toBe("left-half");
    expect(parseBrowserVoiceCommand("move browser to top right")?.snapPosition).toBe("top-right");
    expect(parseBrowserVoiceCommand("center browser")?.snapPosition).toBe("center");
  });
});

describe("Extended browser automation commands", () => {
  it("searches specific sites", () => {
    expect(parseBrowserVoiceCommand("search lofi beats on youtube")?.url).toBe(
      "https://www.youtube.com/results?search_query=lofi%20beats"
    );
    expect(parseBrowserVoiceCommand("find wireless earbuds on amazon")?.url).toContain("amazon.in/s?k=wireless%20earbuds");
    expect(parseBrowserVoiceCommand("open youtube and search for react tutorial")?.url).toBe(
      "https://www.youtube.com/results?search_query=react%20tutorial"
    );
    expect(parseBrowserVoiceCommand("Hey Aether, can you search python on github please")?.url).toContain(
      "github.com/search?q=python"
    );
  });

  it("plays a song on YouTube by opening the first result", () => {
    const cmd = parseBrowserVoiceCommand("play believer on youtube");
    expect(cmd?.action).toBe("open");
    expect(cmd?.url).toBe("https://www.youtube.com/results?search_query=believer");
    expect(cmd?.followUp).toEqual({ kind: "open-result", index: 1 });
    expect(parseBrowserVoiceCommand("play shape of you song")?.followUp?.kind).toBe("open-result");
  });

  it("maps in-page and media commands", () => {
    expect(parseBrowserVoiceCommand("scroll down")?.pageAction).toEqual({ kind: "scroll", direction: "down" });
    expect(parseBrowserVoiceCommand("go to the top of the page")?.pageAction).toEqual({ kind: "scroll", direction: "top" });
    expect(parseBrowserVoiceCommand("open the second result")?.pageAction).toEqual({ kind: "open-result", index: 2 });
    expect(parseBrowserVoiceCommand("play the first video")?.pageAction).toEqual({ kind: "open-result", index: 1 });
    expect(parseBrowserVoiceCommand("pause")?.pageAction).toEqual({ kind: "media", op: "pause", value: undefined });
    expect(parseBrowserVoiceCommand("pause the video")?.requiresOpenBrowser).toBe(true);
    expect(parseBrowserVoiceCommand("skip 30 seconds")?.pageAction).toEqual({ kind: "media", op: "forward", value: 30 });
    expect(parseBrowserVoiceCommand("go back 10 seconds")?.pageAction).toEqual({ kind: "media", op: "rewind", value: 10 });
    expect(parseBrowserVoiceCommand("set speed to 1.5x")?.pageAction).toEqual({ kind: "media", op: "speed", value: 1.5 });
    expect(parseBrowserVoiceCommand("click sign in")?.pageAction).toEqual({ kind: "click-text", text: "sign in" });
    expect(parseBrowserVoiceCommand("type hello world and search")?.pageAction).toEqual({
      kind: "fill",
      text: "hello world",
      submit: true,
    });
    expect(parseBrowserVoiceCommand("zoom in")?.action).toBe("zoom");
  });

  it("handles tabs", () => {
    expect(parseBrowserVoiceCommand("open a new tab")?.action).toBe("new-tab");
    expect(parseBrowserVoiceCommand("open github in a new tab")?.url).toBe("https://github.com");
    expect(parseBrowserVoiceCommand("close this tab")?.action).toBe("close-tab");
    expect(parseBrowserVoiceCommand("next tab")?.tabTarget).toBe("next");
    expect(parseBrowserVoiceCommand("switch to tab 2")?.tabTarget).toBe(2);
  });

  it("closes tabs like a desktop browser", () => {
    const action = (phrase: string) => parseBrowserVoiceCommand(phrase)?.action;
    for (const phrase of [
      "close all tabs",
      "close all the tabs",
      "close all open tabs",
      "please close all of my tabs",
      "close every tab",
      "close the tabs",
      "close all tabs in the browser",
      "get rid of all tabs",
    ]) {
      expect(action(phrase), phrase).toBe("close-all-tabs");
    }
    for (const phrase of ["close other tabs", "close all other tabs", "close every other tab", "close the other tabs"]) {
      expect(action(phrase), phrase).toBe("close-other-tabs");
    }
    for (const phrase of ["close tab", "close this tab", "close the current tab", "close the browser tab", "close my tab"]) {
      const command = parseBrowserVoiceCommand(phrase);
      expect(command?.action, phrase).toBe("close-tab");
      expect(command?.tabTarget, phrase).toBeUndefined();
      expect(command?.tabQuery, phrase).toBeUndefined();
    }
    expect(parseBrowserVoiceCommand("close tab 2")?.tabTarget).toBe(2);
    expect(parseBrowserVoiceCommand("close tab number three")?.tabTarget).toBe(3);
    expect(parseBrowserVoiceCommand("close the second tab")?.tabTarget).toBe(2);
    expect(parseBrowserVoiceCommand("close the last tab")?.tabTarget).toBe(-1);
    expect(parseBrowserVoiceCommand("close the next tab")?.tabTarget).toBe("next");
    expect(parseBrowserVoiceCommand("close the youtube tab")?.tabQuery).toBe("youtube");
    expect(parseBrowserVoiceCommand("close the stack overflow tab")?.tabQuery).toBe("stack overflow");
    // Tab commands work even when the browser is closed (the executor answers).
    expect(parseBrowserVoiceCommand("close all tabs")?.requiresOpenBrowser).toBeFalsy();
    // Closing the browser itself is still its own command.
    expect(action("close the browser")).toBe("close");
  });

  it("recognises questions about the current page", () => {
    expect(parseBrowserVoiceCommand("summarize this page")?.action).toBe("page-question");
    expect(parseBrowserVoiceCommand("what is this video about")?.action).toBe("page-question");
    expect(parseBrowserVoiceCommand("explain this article")?.action).toBe("page-question");
  });

  it("leaves chat requests, desktop apps, and Aether panels alone", () => {
    expect(parseBrowserVoiceCommand("write a poem about the sea")).toBeNull();
    expect(parseBrowserVoiceCommand("continue")).toBeNull();
    expect(parseBrowserVoiceCommand("open calculator")).toBeNull();
    expect(parseBrowserVoiceCommand("open my downloads folder")).toBeNull();
    expect(parseBrowserVoiceCommand("start a timer")).toBeNull();
    expect(parseBrowserVoiceCommand("go to sleep")).toBeNull();
    expect(parseBrowserVoiceCommand("what is github")).toBeNull();
    expect(parseBrowserVoiceCommand("explain recursion")).toBeNull();
    expect(parseBrowserVoiceCommand("open a new chat")).toBeNull();
  });

  it("opens well-known apps and brand names", () => {
    expect(parseBrowserVoiceCommand("open gmail")?.url).toBe("https://mail.google.com");
    expect(parseBrowserVoiceCommand("launch whatsapp")?.url).toBe("https://web.whatsapp.com");
    expect(parseBrowserVoiceCommand("take me to github.com")?.url).toBe("https://github.com");
    expect(parseBrowserVoiceCommand("open hackerrank")?.url).toContain("duckduckgo.com/?q=%5Chackerrank");
  });
});
