import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/ai-config", () => ({
  DEFAULT_DEEPSEEK_BASE_URL: "https://ds.example",
  getDeepSeekConfig: async () => ({ apiKey: "ds", baseUrl: "https://ds.example" }),
}));
vi.mock("@/lib/gemini-config", () => ({
  getGeminiConfig: async () => ({ enabled: true, apiKey: "gm", baseUrl: "https://gm.example" }),
}));
vi.mock("@/lib/model-call-log", () => ({
  withModelCall: (_ctx: unknown, fn: (call: unknown) => unknown) =>
    fn({ response: () => {}, usage: () => {} }),
}));

import { callListenFlash } from "./chat-listen-flash";

const reply = (text: string, ms: number, ok = true) =>
  new Promise<Response>((resolve) =>
    setTimeout(
      () =>
        resolve(
          new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), {
            status: ok ? 200 : 503,
          }),
        ),
      ms,
    ),
  );

const plan = (gemini: () => Promise<Response>, deepseek: () => Promise<Response>) =>
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => (String(url).includes("gm.example") ? gemini() : deepseek())),
  );

const opts = { maxTokens: 40, operation: "t" };

describe("quick layer hedging", () => {
  beforeEach(() => vi.useRealTimers());
  afterEach(() => vi.unstubAllGlobals());

  it("uses Hydrogen when it answers before the hedge", async () => {
    plan(() => reply("gm", 10), () => reply("ds", 10));
    await expect(callListenFlash([], opts, 100)).resolves.toBe("gm");
  });

  it("lets DeepSeek win when Hydrogen is slow", async () => {
    plan(() => reply("gm", 300), () => reply("ds", 10));
    await expect(callListenFlash([], opts, 30)).resolves.toBe("ds");
  });

  it("falls back at once when Hydrogen fails", async () => {
    plan(() => reply("", 5, false), () => reply("ds", 5));
    await expect(callListenFlash([], opts, 10_000)).resolves.toBe("ds");
  });

  it("falls back when Hydrogen answers empty", async () => {
    plan(() => reply("", 5), () => reply("ds", 5));
    await expect(callListenFlash([], opts, 10_000)).resolves.toBe("ds");
  });

  it("rejects when both fail", async () => {
    plan(() => reply("", 5, false), () => reply("", 5, false));
    await expect(callListenFlash([], opts, 10)).rejects.toBeTruthy();
  });
});
