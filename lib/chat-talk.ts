/**
 * 对谈 / 倾听 as a real chat: the user sends lines one by
 * one and they stay separate bubbles; Xiie may drop a quick, half-conscious
 * reply in between; the considered reply comes as one to three short
 * bubbles, each one "typed" for a human-looking while before it lands.
 *
 * Pure, so the server (storage, prompts) and the client (queue, pacing)
 * share one definition. The model still gets the lines as one message
 * (joined with newlines), so a burst costs one call.
 */

export type TalkEntry = { from: "user" | "xiie"; text: string };

/** Lines plus quick replies one batch may carry. */
export const TALK_ENTRIES_MAX = 48;
/**
 * A quick reply is a blurt, never the real answer: at the pacing above only
 * a handful of characters land within a couple of seconds, 8 at the most.
 */
export const QUICK_REPLY_CHARS = 8;
/** The considered reply shows as at most this many bubbles. */
export const TALK_BUBBLES_MAX = 3;

/** What the model is sent for these entries: the user's lines, one per line. */
export function talkUserText(entries: readonly TalkEntry[]) {
  return entries
    .filter((entry) => entry.from === "user")
    .map((entry) => entry.text.trim())
    .filter(Boolean)
    .join("\n");
}

export function talkQuickReplies(entries: readonly TalkEntry[]) {
  return entries
    .filter((entry) => entry.from === "xiie")
    .map((entry) => entry.text.trim())
    .filter(Boolean);
}

/**
 * Entries worth keeping with a turn: trimmed, capped, and only when the
 * user's lines are exactly the content the model gets. Anything else is
 * dropped and the message just shows as one bubble.
 */
export function normalizeTalk(
  value: unknown,
  content: string,
): TalkEntry[] | null {
  if (!Array.isArray(value) || !value.length) return null;
  const entries: TalkEntry[] = [];
  for (const item of value.slice(0, TALK_ENTRIES_MAX)) {
    if (!item || typeof item !== "object") return null;
    const { from, text } = item as Record<string, unknown>;
    if ((from !== "user" && from !== "xiie") || typeof text !== "string")
      return null;
    const clean = text.trim();
    if (!clean) continue;
    entries.push({
      from,
      text: from === "xiie" ? clean.slice(0, QUICK_REPLY_CHARS * 2) : clean,
    });
  }
  const lines = entries.filter((entry) => entry.from === "user");
  // One plain line with no quick reply is just an ordinary message.
  if (lines.length < 2 && entries.length === lines.length) return null;
  return talkUserText(entries) === content.trim() ? entries : null;
}

const SENTENCE_END = /(?<=[。！？!?…~～])/u;
const PLAIN_MARKUP = /^\s*(?:[-*•]\s+|\d+[.、)]\s*|#+\s*)|\*\*|__|`/g;

/**
 * A considered reply cut into the bubbles a person would send: the model
 * writes one short message per line; a single long line is cut at sentence
 * ends. Code, links, images and anything long stay one bubble.
 */
export function splitTalkReply(text: string): string[] {
  const body = text.trim();
  if (!body) return [];
  if (/```|!\[|\]\(|<\w|\|.*\|/.test(body) || body.length > 400)
    return [body];
  let parts = body
    .split(/\n+/)
    .map((line) => line.replace(PLAIN_MARKUP, "").trim())
    .filter(Boolean);
  if (parts.length === 1 && parts[0].length > 30) {
    const sentences = parts[0]
      .split(SENTENCE_END)
      .map((sentence) => sentence.trim())
      .filter(Boolean);
    if (sentences.length > 1) {
      // Pair short sentences up so no bubble is a lone "嗯。".
      parts = [];
      for (const sentence of sentences) {
        const last = parts.at(-1);
        if (last !== undefined && (last.length < 8 || sentence.length < 5))
          parts[parts.length - 1] = last + sentence;
        else parts.push(sentence);
      }
    }
  }
  if (parts.length > TALK_BUBBLES_MAX)
    parts = [
      ...parts.slice(0, TALK_BUBBLES_MAX - 1),
      parts.slice(TALK_BUBBLES_MAX - 1).join(""),
    ];
  return parts;
}

/* ---------------------------------------------------------------------------
 * Pacing, from studies of chat and phone typing (docs/TALK_PACING.md):
 * - a pause over ~1.2 s marks the end of a thought; people who send bursts
 *   need 2.6–3.5 s before "they are done" is safe, but the model is already
 *   slow, so the pause is kept short and only hides a little of the wait;
 * - a considered bubble needs reading + thinking + typing: the first lands
 *   under 5 s, the next 1–3 s later, a whole reply within 12 s;
 * - typing is the only deliberate delay left: a short bubble must never
 *   take twenty seconds to show up.
 * ------------------------------------------------------------------------- */

export type TalkPacing = {
  /** The box must stay empty and still this long before the lines go out. */
  idleMs: number;
  /** Random extra on top of idleMs, so the pause never feels mechanical. */
  idleJitterMs: number;
  /** Quick reply: total time from the user's line to the bubble. */
  quickMinMs: number;
  quickMaxMs: number;
  /** Typing speed of a considered reply, ms per character (median). */
  perCharMs: number;
  /** Reading the user's lines and thinking precede the first bubble. */
  considers: boolean;
  firstMinMs: number;
  firstMaxMs: number;
  nextMinMs: number;
  nextMaxMs: number;
  /** Breath between sending one bubble and typing the next. */
  gapMinMs: number;
  gapMaxMs: number;
  /** A whole reply never takes longer than this to land. */
  totalMaxMs: number;
};

export const TALK_PACING: Record<"dialogue" | "listen", TalkPacing> = {
  dialogue: {
    idleMs: 1_800,
    idleJitterMs: 600,
    quickMinMs: 1_500,
    quickMaxMs: 4_000,
    perCharMs: 260,
    considers: true,
    firstMinMs: 800,
    firstMaxMs: 5_000,
    nextMinMs: 600,
    nextMaxMs: 3_000,
    gapMinMs: 400,
    gapMaxMs: 1_000,
    totalMaxMs: 12_000,
  },
  // A listener lets the talker run on, and speaks only after deciding to.
  listen: {
    idleMs: 9_000,
    idleJitterMs: 2_000,
    quickMinMs: 1_200,
    quickMaxMs: 2_500,
    perCharMs: 260,
    considers: false,
    firstMinMs: 600,
    firstMaxMs: 4_000,
    nextMinMs: 500,
    nextMaxMs: 2_500,
    gapMinMs: 400,
    gapMaxMs: 1_000,
    totalMaxMs: 12_000,
  },
};

const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, value));
const between = (low: number, high: number, random: () => number) =>
  low + (high - low) * random();

/** Log-normal around `median` (σ in log space), from two uniform draws. */
function logNormal(median: number, sigma: number, random: () => number) {
  const u = Math.max(1e-9, random());
  const v = random();
  const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  return median * Math.exp(sigma * clamp(z, -2.5, 2.5));
}

/**
 * Characters as a typist feels them: a hanzi or emoji is one, punctuation
 * half, Latin letters and digits much less (they are typed directly).
 */
export function typedChars(text: string) {
  let count = 0;
  for (const char of text) {
    if (/\s/u.test(char)) continue;
    if (/[A-Za-z0-9]/.test(char)) count += 0.35;
    else if (/[\p{P}\p{S}]/u.test(char) && !/\p{Extended_Pictographic}/u.test(char))
      count += 0.5;
    else count += 1;
  }
  return count;
}

/**
 * When each bubble of a reply lands, in ms after the reply was asked for
 * (对谈) or after it was ready (倾听). The model's own latency hides inside
 * this: it only shows when the model is slower than a person would be.
 */
export function bubbleSchedule(
  bubbles: readonly string[],
  pacing: TalkPacing,
  userChars = 0,
  random: () => number = Math.random,
) {
  const times: number[] = [];
  let at = 0;
  bubbles.forEach((bubble, index) => {
    const typing =
      typedChars(bubble) * logNormal(pacing.perCharMs, 0.22, random);
    if (!index) {
      // Reading and thinking are already paid for by the model's own latency:
      // keep them short and never let them push the first bubble far out.
      const read = pacing.considers
        ? clamp((userChars / 9) * 1000, 500, 1_500) * between(0.85, 1.15, random)
        : 0;
      const plan = pacing.considers
        ? clamp(logNormal(900, 0.45, random), 400, 2_500)
        : 0;
      at = clamp(read + plan + typing, pacing.firstMinMs, pacing.firstMaxMs);
    } else {
      const gap = between(pacing.gapMinMs, pacing.gapMaxMs, random);
      at += clamp(gap + typing, pacing.nextMinMs, pacing.nextMaxMs);
    }
    times.push(Math.round(at));
  });
  const last = times.at(-1) ?? 0;
  // Too long a wait reads as a dropped line, not as care: squeeze it.
  return last > pacing.totalMaxMs
    ? times.map((time) => Math.round((time * pacing.totalMaxMs) / last))
    : times;
}

/**
 * A quick reply: glance at the line, blurt, type a few characters. Returns
 * when it lands and from when Xiie shows typing (both ms after the line).
 */
export function quickReplyTiming(
  userLine: string,
  reply: string,
  pacing: TalkPacing,
  random: () => number = Math.random,
) {
  const read =
    clamp((typedChars(userLine) / 12) * 1000, 300, 1_200) *
    between(0.85, 1.15, random);
  const think = between(150, 500, random);
  const typing = typedChars(reply) * logNormal(pacing.perCharMs, 0.18, random);
  const totalMs = Math.round(
    clamp(
      read + think + typing + between(0, 1_500, random),
      pacing.quickMinMs,
      pacing.quickMaxMs,
    ),
  );
  const typingFromMs = Math.max(0, Math.round(totalMs - typing));
  // A blink of "typing" looks like a glitch; under 1.5 s just let it land.
  return {
    totalMs,
    typingFromMs: totalMs - typingFromMs >= 1_500 ? typingFromMs : null,
  };
}

export function idleWaitMs(
  pacing: TalkPacing,
  random: () => number = Math.random,
) {
  return Math.round(pacing.idleMs + pacing.idleJitterMs * random());
}

