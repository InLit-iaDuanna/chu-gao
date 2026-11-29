import { DEFAULT_DEEPSEEK_BASE_URL, getDeepSeekConfig } from "@/lib/ai-config";
import { GEMINI_HYDROGEN_MODEL_ID } from "@/lib/chat-model-options";
import { getGeminiConfig } from "@/lib/gemini-config";
import type { TalkPersona } from "@/lib/chat-conversation-mode";
import {
  parseReaction,
  reactMessages,
  type ListenReaction,
  type QuickLayerMode,
} from "@/lib/chat-listen-react";
import { QUICK_REPLY_CHARS } from "@/lib/chat-talk";
import { withModelCall, type ModelCallContext } from "@/lib/model-call-log";
import { providerError } from "@/lib/providers/diagnostics";

/**
 * 倾听's quick voice (fallback; Gemini 4 Hydrogen is tried first, see
 * callListenFlash): DeepSeek V4.1 Flash with thinking off answers one short
 * line in about a second, fast enough to react while the user pauses. It
 * reuses the DeepSeek key from the admin settings; the "enabled" switch there
 * belongs to the image prompt optimizer and is not needed here.
 */
export const LISTEN_FLASH_MODEL = "deepseek-flash";
const FLASH_TIMEOUT_MS = 6_000;
/** Primary quick voice: Gemini 4 Hydrogen; DeepSeek Flash is the fallback. */
export const LISTEN_PRIMARY_MODEL = GEMINI_HYDROGEN_MODEL_ID;
const PRIMARY_TIMEOUT_MS = 8_000;
/**
 * A blurt is only useful within a second or two. Hydrogen measured 4–8 s, so
 * DeepSeek starts racing it after this long and the first usable answer wins.
 */
export const QUICK_HEDGE_MS = 1_200;
/** Hydrogen spends some of max_tokens on hidden reasoning. */
const PRIMARY_TOKEN_HEADROOM = 200;

export type FlashMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export function flashEndpoint(baseUrl: string) {
  const base = (baseUrl.trim() || DEFAULT_DEEPSEEK_BASE_URL).replace(/\/+$/, "");
  return /\/v\d+$/.test(base)
    ? `${base}/chat/completions`
    : `${base}/v1/chat/completions`;
}

export function flashRequestBody(messages: FlashMessage[], maxTokens: number) {
  return {
    model: LISTEN_FLASH_MODEL,
    messages,
    max_tokens: maxTokens,
    temperature: 0.8,
    stream: false,
    // With thinking on, a small budget goes to a monologue and no answer.
    thinking: { type: "disabled" },
  };
}

export function primaryRequestBody(messages: FlashMessage[], maxTokens: number) {
  return {
    model: LISTEN_PRIMARY_MODEL,
    messages,
    max_tokens: maxTokens + PRIMARY_TOKEN_HEADROOM,
    temperature: 0.8,
    stream: false,
  };
}

type QuickOptions = {
  maxTokens: number;
  operation: string;
  logContext?: ModelCallContext;
  timeoutMs?: number;
};

/**
 * One short answer for the quick layer. Gemini 4 Hydrogen goes first; if it
 * has not answered within QUICK_HEDGE_MS (or fails, or answers empty),
 * DeepSeek Flash races it and the first non-empty answer wins. Null when
 * neither has a key. Throws only when every started call failed.
 */
export async function callListenFlash(
  messages: FlashMessage[],
  options: QuickOptions,
  hedgeMs = QUICK_HEDGE_MS,
): Promise<string | null> {
  const [gemini, deepseek] = await Promise.all([
    getGeminiConfig(LISTEN_PRIMARY_MODEL).catch(() => null),
    getDeepSeekConfig(),
  ]);
  const primary =
    gemini?.enabled && gemini.apiKey
      ? () =>
          postChat({
            apiKey: gemini.apiKey!,
            endpoint: flashEndpoint(gemini.baseUrl),
            body: primaryRequestBody(messages, options.maxTokens),
            modelId: LISTEN_PRIMARY_MODEL,
            providerName: "Gemini",
            timeoutMs: PRIMARY_TIMEOUT_MS,
            options,
          })
      : null;
  const fallback = deepseek.apiKey
    ? () =>
        postChat({
          apiKey: deepseek.apiKey!,
          endpoint: flashEndpoint(deepseek.baseUrl),
          body: flashRequestBody(messages, options.maxTokens),
          modelId: LISTEN_FLASH_MODEL,
          providerName: "DeepSeek",
          timeoutMs: options.timeoutMs ?? FLASH_TIMEOUT_MS,
          options,
        })
      : null;
  if (!primary && !fallback) return null;
  if (!primary) return fallback!();
  if (!fallback) return primary();
  return new Promise<string>((resolve, reject) => {
    let settled = false;
    let pending = 0;
    let lastError: unknown = null;
    let hedgeStarted = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (text: string) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(text);
    };
    const run = (call: () => Promise<string>) => {
      pending += 1;
      call()
        .then((text) => {
          if (text) return finish(text);
          if (!hedgeStarted) startHedge();
        })
        .catch((error: unknown) => {
          lastError = error;
          if (!hedgeStarted) startHedge();
        })
        .finally(() => {
          pending -= 1;
          if (!settled && pending === 0 && hedgeStarted) {
            settled = true;
            if (lastError) reject(lastError);
            else resolve("");
          }
        });
    };
    const startHedge = () => {
      if (hedgeStarted || settled) return;
      hedgeStarted = true;
      if (timer) clearTimeout(timer);
      run(fallback);
    };
    run(primary);
    timer = setTimeout(startHedge, hedgeMs);
  });
}

async function postChat(input: {
  apiKey: string;
  endpoint: string;
  body: Record<string, unknown>;
  modelId: string;
  providerName: string;
  timeoutMs: number;
  options: QuickOptions;
}): Promise<string> {
  const { apiKey, endpoint, body, modelId, providerName, options } = input;
  return withModelCall<string>(
    {
      ...options.logContext,
      secrets: [apiKey],
      kind: "llm",
      operation: options.operation,
      modelId,
      providerName,
      endpoint,
      requestContent: body,
    },
    async (call) => {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(input.timeoutMs),
      });
      call.response(response);
      if (!response.ok)
        throw await providerError(response, providerName, "chat-completions", endpoint);
      const data = (await response.json()) as {
        choices?: { message?: { content?: unknown } }[];
      };
      call.usage(data);
      const content = data.choices?.[0]?.message?.content;
      return typeof content === "string" ? content.trim() : "";
    },
  );
}

/** Xiie's reaction to the line just said; null when Flash is not set up. */
export async function generateListenReaction(
  history: { role: string; content: string }[],
  lines: string[],
  logContext?: ModelCallContext,
  murmurs: string[] = [],
  mode: QuickLayerMode = "listen",
  persona?: TalkPersona | string,
): Promise<{ reaction: ListenReaction; line: string | null } | null> {
  const dialogue = mode === "dialogue";
  const text = await callListenFlash(
    reactMessages(history, lines, murmurs, mode, persona),
    {
      maxTokens: dialogue ? 40 : 24,
      operation: dialogue ? "chat.dialogue_quick" : "chat.listen_react",
      logContext,
    },
  );
  if (text === null) return null;
  const result = parseReaction(text, dialogue ? QUICK_REPLY_CHARS : undefined);
  // Saying the same thing twice in one stretch sounds like a machine.
  return result.line && murmurs.includes(result.line)
    ? { ...result, line: null }
    : result;
}
