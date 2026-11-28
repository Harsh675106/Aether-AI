import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useImageSearch } from "@/components/image-search";
import { parseBrowserVoiceCommand } from "@/voice/browserCommands";
import { useBrowserStore } from "@/stores/browserStore";
import { getChatSessionId, startNewChatSession } from "@/services/chatSession";
import { useVideoSearch } from "@/components/videos";
import type { BrowserCommand, PageAction, PageSnapshot } from "@/types/browser";
import type { ChatMessage, ChatRouteMode } from "@/types/chat";

const API_URL = import.meta.env.VITE_AETHER_API_URL ?? "http://localhost:8001/api/v1";
const MAX_PAGE_CONTEXT_CHARS = 8000;

type SendMessageOptions = {
  conversationId?: string;
  source?: "text" | "voice";
  onDelta?: (delta: string, accumulated: string) => void;
};

const ROUTE_MODES: ReadonlySet<string> = new Set([
  "web",
  "local",
  "browser",
  "image",
  "direct",
  "page",
  "video",
]);

function describePageAction(action: PageAction): string {
  switch (action.kind) {
    case "scroll":
      return action.direction === "top"
        ? "Scrolled to the top of the page."
        : action.direction === "bottom"
          ? "Scrolled to the bottom of the page."
          : `Scrolling ${action.direction}.`;
    case "click-text":
      return `Clicking “${action.text}”.`;
    case "fill":
      return action.submit ? `Searching this site for “${action.text}”.` : `Typed “${action.text}”.`;
    case "find":
      return `Highlighting “${action.text}” on the page.`;
    case "open-result":
      return `Opening result #${action.index}.`;
    case "media": {
      const labels: Record<string, string> = {
        play: "Playing.",
        pause: "Paused.",
        toggle: "Toggled playback.",
        mute: "Muted.",
        unmute: "Unmuted.",
        restart: "Restarting from the beginning.",
        next: "Skipping to the next video.",
        "volume-up": "Volume up.",
        "volume-down": "Volume down.",
      };
      if (action.op === "forward") return `Skipped ahead ${action.value ?? 10} seconds.`;
      if (action.op === "rewind") return `Went back ${action.value ?? 10} seconds.`;
      if (action.op === "speed") return `Playback speed set to ${action.value ?? 1}×.`;
      if (action.op === "volume") return `Volume set to ${action.value ?? 50}%.`;
      return labels[action.op] ?? "Done.";
    }
  }
}

function hostLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Server timestamps are UTC; naive ones (SQLite) carry no zone suffix. */
function parseServerTime(value?: string | null): number {
  if (!value) return Date.now();
  const withZone = /(?:[zZ]|[+-]\d\d:?\d\d)$/.test(value) ? value : `${value}Z`;
  return Date.parse(withZone) || Date.now();
}

const NO_TABS_OPEN = "There are no tabs open in the floating browser.";

function describeOpenTabs(tabs: { url: string }[]): string {
  const labels = tabs.map((tab, index) => `${index + 1}. ${hostLabel(tab.url)}`);
  return `Open tabs: ${labels.join(", ")}.`;
}

/**
 * Tab commands the backend agent planner hands to the desktop shell
 * (`metadata.browser_command`), since only the shell owns the native tabs.
 */
function backendBrowserCommand(raw: unknown): BrowserCommand | null {
  if (!raw || typeof raw !== "object") return null;
  const { action, target } = raw as { action?: unknown; target?: unknown };
  const tabTarget = typeof target === "number" && Number.isInteger(target) ? target : undefined;
  const tabQuery = typeof target === "string" && target.trim() ? target.trim() : undefined;
  switch (action) {
    case "close_tab":
      return { action: "close-tab", tabTarget, tabQuery };
    case "close_other_tabs":
      return { action: "close-other-tabs" };
    case "close_all_tabs":
      return { action: "close-all-tabs" };
    default:
      return null;
  }
}

export function useChat() {
  const imageSearch = useImageSearch();
  const browserIsOpenState = useBrowserStore((store) => store.state.isOpen);
  const videoSearch = useVideoSearch();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // This chat session's backend conversation (text and voice share it).
  const conversationIdRef = useRef<string>(getChatSessionId());

  // After a reload (same app session) show the session's earlier messages,
  // which the backend already uses as context.
  useEffect(() => {
    const conversationId = conversationIdRef.current;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(
          `${API_URL}/chat/conversations/${encodeURIComponent(conversationId)}/messages?limit=40`,
          { signal: controller.signal, headers: { Accept: "application/json" } }
        );
        if (!response.ok) return;
        const data = (await response.json()) as {
          messages?: { role?: string; content?: string; created_at?: string | null }[];
        };
        const restored: ChatMessage[] = (data.messages ?? [])
          .filter((item) => (item.role === "user" || item.role === "assistant") && item.content?.trim())
          .map((item) => ({
            id: crypto.randomUUID(),
            role: item.role as "user" | "assistant",
            text: item.content ?? "",
            createdAt: parseServerTime(item.created_at),
          }));
        if (restored.length === 0 || conversationIdRef.current !== conversationId) return;
        setMessages((current) => (current.length === 0 ? restored : current));
      } catch {
        /* backend offline or request aborted: start with an empty chat */
      }
    })();
    return () => controller.abort();
  }, []);

  /** Executes a floating-browser command natively; returns the assistant reply. */
  const executeBrowserCommand = useCallback(
    async (command: BrowserCommand): Promise<string> => {
      const store = useBrowserStore.getState();
      const isOpen = store.state.isOpen;

      switch (command.action) {
        case "open": {
          const url = command.url ?? "https://www.google.com";
          const label = command.label ?? hostLabel(url);
          if (command.followUp && isOpen) {
            await store.navigateBrowser(url, command.followUp);
          } else {
            await store.openBrowser(url, undefined, command.followUp);
          }
          return command.followUp?.kind === "open-result"
            ? `Playing ${label} in the floating browser.`
            : `Opening ${label} in the floating browser.`;
        }
        case "navigate": {
          const url = command.url ?? "https://www.google.com";
          if (isOpen) {
            await store.navigateBrowser(url, command.followUp);
          } else {
            await store.openBrowser(url, undefined, command.followUp);
          }
          return `Navigating to ${command.label ?? hostLabel(url)}.`;
        }
        case "back":
          await store.goBack();
          return "Going back.";
        case "forward":
          await store.goForward();
          return "Going forward.";
        case "reload":
          await store.reload();
          return "Refreshing the page.";
        case "show":
        case "float":
          await store.showBrowser();
          return command.action === "float"
            ? "The browser is floating above Aether."
            : "Here's the browser again.";
        case "hide":
        case "minimize":
          await store.hideBrowser();
          return "Browser minimized — it's still running in the background.";
        case "maximize":
          await store.maximizeBrowser();
          return "Browser expanded.";
        case "close":
          await store.closeBrowser();
          return "Browser closed.";
        case "layout":
          if (command.layout) {
            await store.setLayout(command.layout);
          }
          return command.layout === "mini"
            ? "Switched to the mini browser."
            : command.layout === "integrated"
              ? "Docked the browser beside the chat."
              : "Browser restored to its normal size.";
        case "snap":
          if (command.snapPosition) {
            await store.snapTo(command.snapPosition);
            return `Browser snapped to ${command.snapPosition.replace("-", " ")}.`;
          }
          return "Tell me where to move the browser.";
        case "always-on-top":
          await store.setAlwaysOnTop(command.alwaysOnTop ?? true);
          return command.alwaysOnTop
            ? "The browser will stay on top."
            : "The browser will no longer stay on top.";
        case "new-tab":
          await store.newTab(command.url);
          return `Opened ${command.label ?? "a new tab"} in a new tab.`;
        case "close-tab": {
          const { tabs } = store.state;
          if (!isOpen || tabs.length === 0) return NO_TABS_OPEN;
          let target = tabs.find((tab) => tab.id === store.state.activeTabId) ?? null;
          if (command.tabTarget !== undefined || command.tabQuery) {
            target = store.findTab(command.tabTarget ?? command.tabQuery ?? "");
            if (!target) {
              return command.tabQuery
                ? `I couldn't find a ${command.tabQuery} tab. ${describeOpenTabs(tabs)}`
                : `There's no tab like that. ${describeOpenTabs(tabs)}`;
            }
          }
          if (!target || !(await store.closeTab(target.id))) {
            return "I couldn't close that tab.";
          }
          const remaining = useBrowserStore.getState().state.tabs.length;
          return remaining > 0
            ? `Closed the ${hostLabel(target.url)} tab.`
            : `Closed the ${hostLabel(target.url)} tab — that was the last one, so the browser is closed.`;
        }
        case "close-other-tabs": {
          if (!isOpen || store.state.tabs.length === 0) return NO_TABS_OPEN;
          const closed = await store.closeOtherTabs();
          return closed > 0
            ? `Closed ${closed} other tab${closed === 1 ? "" : "s"}.`
            : "This is the only tab open.";
        }
        case "close-all-tabs": {
          if (!isOpen || store.state.tabs.length === 0) return NO_TABS_OPEN;
          const closed = await store.closeAllTabs();
          return `Closed all ${closed} tab${closed === 1 ? "" : "s"} and the browser.`;
        }
        case "switch-tab": {
          const switched = await store.switchTabRelative(command.tabTarget ?? "next");
          return switched ? "Switched tab." : "There's no tab like that open.";
        }
        case "zoom": {
          const level = await store.setZoom(command.zoom ?? "reset");
          return `Zoom set to ${Math.round(level * 100)}%.`;
        }
        case "page": {
          if (!command.pageAction) return "I'm not sure what to do on this page.";
          const ok = await store.runPageAction(command.pageAction);
          return ok
            ? describePageAction(command.pageAction)
            : "I couldn't reach the page in the floating browser.";
        }
        case "page-question":
          return "";
      }
    },
    []
  );

  const sendMessage = useCallback(
    async (content: string, options?: SendMessageOptions) => {
      if (!content.trim()) {
        return null;
      }
      const source = options?.source ?? "text";

      // ── Floating browser commands (handled natively, no backend round-trip) ──
      const browserCmd = parseBrowserVoiceCommand(content);
      const browserIsOpen = useBrowserStore.getState().state.isOpen;
      const canRunBrowserCommand =
        browserCmd && browserCmd.action !== "page-question" && (!browserCmd.requiresOpenBrowser || browserIsOpen);

      if (canRunBrowserCommand && browserCmd) {
        const userMessage: ChatMessage = {
          id: crypto.randomUUID(),
          text: content,
          role: "user",
          source,
          createdAt: Date.now(),
        };
        let browserReply: string;
        try {
          browserReply = await executeBrowserCommand(browserCmd);
        } catch (err) {
          console.error("[useChat] browser command failed:", err);
          browserReply =
            "I couldn't complete that browser action. The floating browser may not be ready yet.";
        }

        const assistantMessage: ChatMessage = {
          id: crypto.randomUUID(),
          text: browserReply,
          role: "assistant",
          route: "browser",
          createdAt: Date.now(),
        };
        setMessages((current) => [...current, userMessage, assistantMessage]);
        options?.onDelta?.(browserReply, browserReply);
        return browserReply;
      }

      // ── "Summarize this page": read the floating browser's page first ──
      let pageContext: PageSnapshot | null = null;
      if (browserCmd?.action === "page-question" && browserIsOpen) {
        pageContext = await useBrowserStore.getState().readPage();
      }

      const userMessage: ChatMessage = {
        id: crypto.randomUUID(),
        text: content,
        role: "user",
        source,
        createdAt: Date.now(),
      };
      const assistantMessage: ChatMessage = {
        id: crypto.randomUUID(),
        text: "",
        role: "assistant",
        status: pageContext ? "reading" : "thinking",
        route: pageContext ? "page" : null,
        createdAt: Date.now(),
      };

      setMessages((current) => [...current, userMessage, assistantMessage]);
      setIsStreaming(true);
      setError(null);

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const patchAssistant = (patch: Partial<ChatMessage> | ((message: ChatMessage) => Partial<ChatMessage>)) => {
        setMessages((current) =>
          current.map((message) =>
            message.id === assistantMessage.id
              ? { ...message, ...(typeof patch === "function" ? patch(message) : patch) }
              : message
          )
        );
      };

      let assistantText = "";

      try {
        const response = await fetch(`${API_URL}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "text/event-stream",
          },
          body: JSON.stringify({
            messages: [{ role: "user", content }],
            stream: true,
            conversation_id: options?.conversationId ?? conversationIdRef.current,
            user_metadata: {
              source,
              video_results: videoSearch.view === "saved" ? videoSearch.saved : videoSearch.results,
              selected_video: videoSearch.selected,
              page_context:
                pageContext && pageContext.text.trim()
                  ? {
                      url: pageContext.url,
                      title: pageContext.title,
                      text: (pageContext.selection || pageContext.text).slice(0, MAX_PAGE_CONTEXT_CHARS),
                    }
                  : undefined,
            },
          }),
          signal: controller.signal,
        });

        if (!response.ok || !response.body) {
          throw new Error("Unable to connect to Aether chat.");
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let finished = false;

        while (!finished) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }

          buffer += decoder.decode(value, { stream: true });
          const events = buffer.split("\n\n");
          buffer = events.pop() ?? "";

          for (const event of events) {
            const dataLine = event.split("\n").find((line) => line.startsWith("data:"));
            if (!dataLine) {
              continue;
            }

            const payload = dataLine.replace(/^data:\s*/, "").trim();
            if (!payload) {
              continue;
            }

            try {
              const parsed = JSON.parse(payload);
              const metadata = parsed.metadata as Record<string, unknown> | undefined;

              const imageSearchPayload = metadata?.image_search as { results?: unknown[] } | undefined;
              if (imageSearchPayload?.results?.length) {
                imageSearch.openResults(imageSearchPayload as Parameters<typeof imageSearch.openResults>[0]);
              }
              const videoSearchPayload = metadata?.video_search as Record<string, unknown> | undefined;
              if (videoSearchPayload) {
                videoSearch.openCommandResults(videoSearchPayload);
              }

              // Backend agent asked for a native tab action (e.g. "close all tabs").
              const backendCommand = backendBrowserCommand(metadata?.browser_command);
              if (backendCommand) {
                // Awaited so a following step (e.g. browser_url) runs after it.
                await executeBrowserCommand(backendCommand).catch((err) =>
                  console.warn("[useChat] backend browser command failed:", err)
                );
              }

              // Backend browser automation opened a page → show it natively.
              const browserActionUrl = metadata?.browser_url as string | undefined;
              if (browserActionUrl) {
                const store = useBrowserStore.getState();
                if (store.state.isOpen) {
                  void store.navigateBrowser(browserActionUrl);
                } else {
                  void store.openBrowser(browserActionUrl);
                }
              }

              const route = metadata?.route as { mode?: string } | undefined;
              if (route?.mode && ROUTE_MODES.has(route.mode)) {
                patchAssistant({ route: route.mode as ChatRouteMode });
              }
              const status = metadata?.status;
              if (typeof status === "string") {
                patchAssistant({ status });
              }

              if (parsed.done) {
                finished = true;
                break;
              }

              const delta = String(parsed.delta ?? "");
              if (!delta) {
                continue;
              }

              assistantText += delta;
              options?.onDelta?.(delta, assistantText);

              patchAssistant((message) => ({ text: message.text + delta, status: null }));
            } catch {
              // Ignore malformed SSE payloads.
            }
          }
        }

        patchAssistant({ status: null });
        return assistantText;
      } catch (err) {
        if ((err as Error).name === "AbortError") {
          patchAssistant({ status: null });
          return null;
        }
        setError((err as Error).message);
        patchAssistant({
          text: "Aether is unavailable right now. Check that the backend and Ollama are running.",
          status: null,
        });
        return null;
      } finally {
        setIsStreaming(false);
      }
    },
    [imageSearch, videoSearch, executeBrowserCommand]
  );

  const addLocalResponse = useCallback((userContent: string, assistantContent: string) => {
    setMessages((current) => [
      ...current,
      { id: crypto.randomUUID(), text: userContent, role: "user", source: "voice", createdAt: Date.now() },
      { id: crypto.randomUUID(), text: assistantContent, role: "assistant", route: "direct", createdAt: Date.now() },
    ]);
  }, []);

  const stopGenerating = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  /** "New chat": clear the screen and start a new session conversation. */
  const clearMessages = useCallback(() => {
    abortRef.current?.abort();
    conversationIdRef.current = startNewChatSession();
    setMessages([]);
    setError(null);
  }, []);

  return useMemo(
    () => ({
      messages,
      isStreaming,
      error,
      sendMessage,
      addLocalResponse,
      clearMessages,
      stopGenerating,
      browserIsOpen: browserIsOpenState,
    }),
    [messages, isStreaming, error, sendMessage, addLocalResponse, clearMessages, stopGenerating, browserIsOpenState]
  );
}
