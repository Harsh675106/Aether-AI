import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MonitorPanel } from "./MonitorPanel";
import { ChatPanelAether } from "@/components/chat/ChatPanelAether";
import { ImageSearchProvider } from "@/components/image-search";
import { VideoSearchProvider } from "@/components/videos";
import { useMonitoringStore } from "@/stores/monitoringStore";
import type { MonitoringEvent } from "@/types/monitoring";

function event(partial: Partial<MonitoringEvent>): MonitoringEvent {
  return {
    event_id: crypto.randomUUID(),
    event_type: "test",
    subsystem: "chat",
    severity: "info",
    category: "chat",
    title: "Event",
    description: "",
    status: "complete",
    timestamp: Date.now(),
    ...partial,
  };
}

describe("Activity panel", () => {
  beforeEach(() => {
    useMonitoringStore.setState({ events: [] });
  });

  it("filters by subsystem and expands event details", async () => {
    render(<MonitorPanel />);
    await act(async () => {
      useMonitoringStore.getState().push(
        event({ subsystem: "voice", category: "voice", event_type: "voice_started", title: "Voice Engine Started" })
      );
      useMonitoringStore.getState().push(
        event({
          subsystem: "web",
          category: "search",
          event_type: "web.search_results",
          title: "Search results received",
          details: { result_count: 7 },
        })
      );
    });

    expect(screen.getByText("Voice Engine Started")).toBeInTheDocument();
    expect(screen.getByText("Search results received")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Voice/ }));
    await waitFor(() => expect(screen.queryByText("Search results received")).not.toBeInTheDocument());
    expect(screen.getByText("Voice Engine Started")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Browser/ }));
    expect(await screen.findByText(/No browser activity yet/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Web/ }));
    const row = await screen.findByText("Search results received");
    fireEvent.click(row.closest("button") as HTMLElement);
    const details = await screen.findByText("result_count");
    expect(within(details.closest("dl") as HTMLElement).getByText("7")).toBeInTheDocument();
  });
});

describe("Chat panel", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }))
    );
  });

  it("runs a suggestion chip through the chat and shows the reply", async () => {
    render(
      <ImageSearchProvider>
        <VideoSearchProvider>
          <ChatPanelAether />
        </VideoSearchProvider>
      </ImageSearchProvider>
    );

    expect(screen.getByText("Ready when you are")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Play lofi beats on YouTube/ }));

    expect(await screen.findByText(/Playing .*lofi beats.* in the floating browser/)).toBeInTheDocument();
    // The user's message bubble (the suggestion chip may still be animating out).
    expect(screen.getAllByText("Play lofi beats on YouTube").some((element) => element.tagName === "P")).toBe(true);
  });
});
