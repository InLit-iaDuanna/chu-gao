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
 * One short answer for the quick layer. Tries Gemini 4 Hydrogen first; when
 * it is not configured, errors, times out or answers empty, falls back to
 * DeepSeek Flash. Null when neither has a key. DeepSeek errors throw, so
 * callers can fall back further.
 */
export async function callListenFlash(
  messages: FlashMessage[],
  options: QuickOptions,
): Promise<string | null> {
  const gemini = await getGeminiConfig(LISTEN_PRIMARY_MODEL).catch(() => null);
  if (gemini?.enabled && gemini.apiKey) {
    try {
      const text = await postChat({
        apiKey: gemini.apiKey,
        endpoint: flashEndpoint(gemini.baseUrl),
        body: primaryRequestBody(messages, options.maxTokens),
        modelId: LISTEN_PRIMARY_MODEL,
        providerName: "Gemini",
        timeoutMs: PRIMARY_TIMEOUT_MS,
        options,
      });
      if (text) return text;
    } catch {
      // fall through to DeepSeek
    }
  }
  const config = await getDeepSeekConfig();
  if (!config.apiKey) return null;
  return postChat({
    apiKey: config.apiKey,
    endpoint: flashEndpoint(config.baseUrl),
    body: flashRequestBody(messages, options.maxTokens),
    modelId: LISTEN_FLASH_MODEL,
    providerName: "DeepSeek",
    timeoutMs: options.timeoutMs ?? FLASH_TIMEOUT_MS,
    options,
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
