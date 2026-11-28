import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const API = "http://localhost:8001/api/v1";

describe("auth fetch interceptor", () => {
  let calls: { url: string; auth: string | null }[];

  beforeEach(() => {
    vi.resetModules();
    window.localStorage.clear();
    calls = [];
    window.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push({ url, auth: new Headers(init?.headers).get("Authorization") });
      if (url.endsWith("/auth/login")) {
        return new Response(
          JSON.stringify({ token: "tok-1", expires_at: "2027-01-01T00:00:00Z", user: { id: "u1", email: "a@b.co", name: "A" } }),
          { status: 200 }
        );
      }
      if (url.endsWith("/memory")) return new Response("{}", { status: 401 });
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it("adds the token to Aether API calls only, and signs out on 401", async () => {
    const { installAuthFetch, useAuthStore } = await import("./auth");
    installAuthFetch();
    await useAuthStore.getState().signIn("a@b.co", "secret123");
    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(window.localStorage.getItem("aether.auth.token")).toBe("tok-1");

    await fetch(`${API}/videos/saved`);
    await fetch("http://localhost:11434/api/tags");
    expect(calls.find((c) => c.url.endsWith("/videos/saved"))?.auth).toBe("Bearer tok-1");
    expect(calls.find((c) => c.url.includes("11434"))?.auth).toBeNull();

    await fetch(`${API}/memory`);
    expect(useAuthStore.getState().status).toBe("signed-out");
    expect(useAuthStore.getState().notice).toMatch(/session has ended/i);
    expect(window.localStorage.getItem("aether.auth.token")).toBeNull();
  });

  it("restores nothing when no session is stored", async () => {
    const { useAuthStore } = await import("./auth");
    await useAuthStore.getState().restore();
    expect(useAuthStore.getState().status).toBe("signed-out");
  });
});

describe("one-time local data reset", () => {
  it("clears old aether.* keys once and keeps other keys", async () => {
    window.localStorage.clear();
    window.localStorage.setItem("aether.tasks.v1", "[1]");
    window.localStorage.setItem("aether.settings.v1", "{}");
    window.localStorage.setItem("other.app", "keep");
    const { resetLocalDataIfOutdated } = await import("./localData");

    resetLocalDataIfOutdated();
    expect(window.localStorage.getItem("aether.tasks.v1")).toBeNull();
    expect(window.localStorage.getItem("aether.settings.v1")).toBeNull();
    expect(window.localStorage.getItem("other.app")).toBe("keep");

    window.localStorage.setItem("aether.tasks.v1", "[2]");
    resetLocalDataIfOutdated(); // already on the current version: no wipe
    expect(window.localStorage.getItem("aether.tasks.v1")).toBe("[2]");
  });
});
