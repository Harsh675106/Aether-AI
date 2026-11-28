import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { BottomNavbar } from "./BottomNavbar";
import { FilesProvider } from "@/components/files";
import { ImageSearchProvider } from "@/components/image-search";
import { VideoSearchProvider } from "@/components/videos";
import { useDockStore } from "@/stores/dockStore";

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => Array.from(data.keys())[index] ?? null,
    removeItem: (key) => void data.delete(key),
    setItem: (key, value) => void data.set(key, String(value)),
  };
}

function renderDock() {
  return render(
    <ImageSearchProvider>
      <VideoSearchProvider>
        <FilesProvider>
          <BottomNavbar />
        </FilesProvider>
      </VideoSearchProvider>
    </ImageSearchProvider>
  );
}

describe("Animated dock", () => {
  beforeEach(() => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
    useDockStore.setState({ active: null, origin: null });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ memories: [], count: 0, screenshots: [], entries: [] }) }))
    );
  });

  it("opens a panel from the dock and switches to another one", async () => {
    renderDock();

    fireEvent.click(screen.getByRole("button", { name: "What Aether can do" }));
    expect(await screen.findByRole("heading", { name: "Tools" })).toBeInTheDocument();
    expect(useDockStore.getState().active).toBe("tools");

    fireEvent.click(screen.getByRole("button", { name: "Preferences" }));
    expect(await screen.findByRole("heading", { name: "Settings" })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Tools" })).not.toBeInTheDocument());
  });

  it("closes the open panel with Escape", async () => {
    renderDock();
    fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
    expect(await screen.findByRole("heading", { name: "Notifications" })).toBeInTheDocument();

    await act(async () => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(useDockStore.getState().active).toBeNull();
  });

  it("adds and completes a task", async () => {
    renderDock();
    fireEvent.click(screen.getByRole("button", { name: "Your task list" }));
    const input = await screen.findByRole("textbox", { name: "New task" });

    fireEvent.change(input, { target: { value: "Finish the report" } });
    fireEvent.click(screen.getByRole("button", { name: "Add task" }));

    expect(await screen.findByText("Finish the report")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Mark as done" }));
    await waitFor(() => expect(screen.getByText("0 open · 1 done")).toBeInTheDocument());
    expect(JSON.parse(window.localStorage.getItem("aether.tasks.v1") ?? "[]")[0].done).toBe(true);
  });
});
