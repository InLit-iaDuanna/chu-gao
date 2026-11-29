import {
  GEMINI_HYDROGEN_MODEL_ID,
  OPUS_MODEL_ID,
  SOL_MODEL_ID,
} from "@/lib/chat-model-options";
import { getChatProfile } from "@/lib/chat-profiles";
import { assertChatRuntimeAdmission } from "@/lib/chat-runtime-config";
import { db } from "@/lib/db";

/**
 * When a model cannot be used, a turn moves to the next model of the same or
 * lower price: Gemini 4 Hydrogen (0.8×) → GPT-6.2 Sol (0.8×) → Opus 5.5
 * Kiro (1×). Billing follows the model that actually runs.
 */
export const CHAT_FALLBACK_CHAIN: Readonly<Record<string, readonly string[]>> = {
  [GEMINI_HYDROGEN_MODEL_ID]: [SOL_MODEL_ID, OPUS_MODEL_ID],
};

/** Failures that say nothing about the upstream (user cancels, interrupts). */
const NOT_UPSTREAM = ["attempt_no_longer_active", "event_persistence_failed"];
const HEALTH_WINDOW_MS = 10 * 60_000;
const HEALTH_SAMPLE = 2;

/**
 * Unhealthy when the last HEALTH_SAMPLE replies on this model in the last ten
 * minutes all failed upstream (503 "accounts exhausted", timeouts, …). One
 * success closes the breaker again.
 */
export async function chatModelHealthy(modelId: string): Promise<boolean> {
  const rows = await db.modelCallLog.findMany({
    where: {
      modelId,
      operation: "chat.reply",
      startedAt: { gte: new Date(Date.now() - HEALTH_WINDOW_MS) },
      status: { in: ["SUCCEEDED", "FAILED"] },
    },
    orderBy: { startedAt: "desc" },
    take: 6,
    select: { status: true, errorMessage: true },
  });
  const upstream = rows.filter(
    (row) =>
      row.status === "SUCCEEDED" ||
      !NOT_UPSTREAM.some((text) => row.errorMessage?.includes(text)),
  );
  const recent = upstream.slice(0, HEALTH_SAMPLE);
  return !(
    recent.length === HEALTH_SAMPLE && recent.every((row) => row.status === "FAILED")
  );
}

async function usable(userId: string, modelId: string, checkHealth: boolean) {
  try {
    await assertChatRuntimeAdmission(userId, modelId);
    const config = await getChatProfile(modelId);
    if (!config.enabled || !config.apiKey) return false;
    return checkHealth ? await chatModelHealthy(modelId) : true;
  } catch {
    return false;
  }
}

/** The model a turn should really run on; the requested one when it works. */
export async function resolveChatModel(
  userId: string,
  modelId: string,
): Promise<string> {
  const chain = CHAT_FALLBACK_CHAIN[modelId];
  if (!chain) return modelId;
  if (await usable(userId, modelId, true)) return modelId;
  for (const candidate of chain)
    if (await usable(userId, candidate, true)) return candidate;
  return modelId;
}
