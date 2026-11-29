"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { ListenReaction, QuickLayerMode } from "@/lib/chat-listen-react";
import type { TalkPersona } from "@/lib/chat-conversation-mode";
import {
  idleWaitMs,
  talkUserText,
  type TalkEntry,
  type TalkPacing,
} from "@/lib/chat-talk";

import type { XiieCue } from "../chat/Xiie";
import { request } from "./api";

/**
 * How long the input box must stay empty and untouched before the lines
 * said so far go to the model together.
 */
export const LISTEN_IDLE_MS = 10_000;
/** Text left in the box this long without a keystroke counts as hesitating. */
export const LISTEN_STALL_MS = 30_000;
/** This many separate erasures of a few characters count as rewriting. */
export const LISTEN_REWRITES = 3;
/** An erasure only counts once at least this many characters went. */
const ERASE_CHARS = 4;
/** After a quick reply lands, the batch waits at least this much longer. */
export const QUICK_BREATH_MS = 1_500;

export type ListenNudgeReason = "stalled" | "rewriting";

/** Asks the main model for one short line; null when it has nothing to say. */
export async function requestListenNudge(input: {
  conversationId: string;
  modelId: string;
  reason: ListenNudgeReason;
  /** Lines said in this stretch that are not sent yet. */
  lines?: string[];
  /** Which personality Xiie speaks in. */
  talkPersona?: TalkPersona;
}): Promise<string | null> {
  try {
    const result = await request<{ line: string | null }>(
      "/api/chat/listen-nudge",
      { method: "POST", body: JSON.stringify(input) },
    );
    return result.line?.trim() || null;
  } catch {
    return null;
  }
}

/** How each reaction shows on Xiie; plain listening adds nothing. */
export const LISTEN_REACTION_CUES: Record<
  ListenReaction,
  XiieCue["kind"] | null
> = {
  listen: null,
  nod: "nod",
  care: "heart",
  happy: "star",
  wow: "bang",
  curious: "ask",
};

/**
 * Xiie's quick reaction to the lines said so far in this stretch; null when
 * there is none (no reaction set up, or the call failed).
 */
export async function requestListenReaction(input: {
  conversationId: string | null;
  lines: string[];
  /** What Xiie already murmured in this stretch, so it does not repeat. */
  murmurs: string[];
  /** 对谈 asks for a blurted quick reply instead of a nod. */
  mode?: QuickLayerMode;
  /** Which personality Xiie speaks in. */
  talkPersona?: TalkPersona;
}): Promise<{ reaction: ListenReaction; line: string | null } | null> {
  try {
    const result = await request<{
      reaction: ListenReaction | null;
      line: string | null;
    }>("/api/chat/listen-react", {
      method: "POST",
      body: JSON.stringify(input),
    });
    if (!result.reaction) return null;
    return { reaction: result.reaction, line: result.line?.trim() || null };
  } catch {
    return null;
  }
}

/**
 * 对谈 / 倾听 as a full-duplex chat: the user keeps sending line after line
 * without waiting for the assistant. Lines (and Xiie's quick replies between
 * them) pile up here as separate bubbles and go out as one batch once the
 * box has been empty and still for a while and no reply is in flight, so a
 * burst of short lines costs one model call but still reads as a burst.
 * While the user is typing nothing is sent; if they hesitate (text sits
 * untouched, or they keep writing and erasing) `onNudge` fires once per
 * stretch of talk.
 *
 * A reply that has not shown a single bubble yet is not worth waiting for:
 * a line said then calls `onInterrupt` (the app cancels that turn) and the
 * batch it was answering is sent again together with the new line.
 */
export function useListenQueue({
  enabled,
  busy,
  hold = false,
  draft,
  conversationKey,
  pacing,
  flush,
  onNudge,
  interruptible = false,
  onInterrupt,
}: {
  enabled: boolean;
  /** A reply is in flight; new lines wait for it. */
  busy: boolean;
  /** Xiie is about to blurt a quick reply; the batch waits for it. */
  hold?: boolean;
  /** What the user is typing right now. */
  draft: string;
  /** Lines never follow the user into another conversation. */
  conversationKey: string | null;
  /** How long a pause ends a burst; omitted means LISTEN_IDLE_MS exactly. */
  pacing?: TalkPacing;
  /** Sends the batch; resolves true when the message was accepted. */
  flush: (content: string, entries: TalkEntry[]) => Promise<boolean>;
  /** The user is hesitating; called at most once per stretch of talk. */
  onNudge?: (reason: ListenNudgeReason) => void;
  /** The reply in flight has shown nothing yet, so it can be taken back. */
  interruptible?: boolean;
  /** Take back the reply in flight; it is cancelled by the app. */
  onInterrupt?: (batch: readonly TalkEntry[]) => void;
}) {
  const [entries, setEntries] = useState<TalkEntry[]>([]);
  const lines = entries
    .filter((entry) => entry.from === "user")
    .map((entry) => entry.text);
  // A fresh pause length for every line, so the wait never feels mechanical.
  const pause = useRef(LISTEN_IDLE_MS);
  const pacingRef = useRef(pacing);
  pacingRef.current = pacing;
  const [lastActivity, setLastActivity] = useState(0);
  // After a refused send, wait for the user to say something again.
  const [held, setHeld] = useState(false);
  const flushing = useRef(false);
  const flushRef = useRef(flush);
  flushRef.current = flush;
  const nudgeRef = useRef(onNudge);
  nudgeRef.current = onNudge;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const keyRef = useRef(conversationKey);
  keyRef.current = conversationKey;
  // The batch whose reply is on its way; null once that reply landed.
  const inFlight = useRef<TalkEntry[] | null>(null);
  // A batch the user already took back: it is back in the queue, so a late
  // refusal from its old send must not put it in a second time.
  const abandoned = useRef<TalkEntry[] | null>(null);
  const interruptibleRef = useRef(interruptible);
  interruptibleRef.current = interruptible;
  const interruptRef = useRef(onInterrupt);
  interruptRef.current = onInterrupt;

  // One nudge per stretch of talk; a sent line starts a new stretch.
  const nudged = useRef(false);
  const erase = useRef({ previous: 0, run: 0, counted: false, count: 0 });
  const newStretch = useCallback(() => {
    nudged.current = false;
    erase.current = { previous: 0, run: 0, counted: false, count: 0 };
  }, []);
  const nudge = useCallback((reason: ListenNudgeReason) => {
    if (nudged.current || busyRef.current || !keyRef.current) return;
    nudged.current = true;
    nudgeRef.current?.(reason);
  }, []);

  const previousKey = useRef(conversationKey);
  useEffect(() => {
    const previous = previousKey.current;
    previousKey.current = conversationKey;
    // A brand-new conversation getting its id keeps the lines.
    if (previous === null || previous === conversationKey) return;
    setEntries([]);
    setHeld(false);
    inFlight.current = null;
    abandoned.current = null;
    newStretch();
  }, [conversationKey, newStretch]);

  // Typing counts as still talking; watch it for hesitation.
  useEffect(() => {
    if (!enabled) return;
    const state = erase.current;
    const length = draft.length;
    if (length < state.previous) {
      state.run += state.previous - length;
      if (!state.counted && state.run >= ERASE_CHARS) {
        state.counted = true;
        state.count += 1;
      }
    } else if (length > state.previous) {
      state.run = 0;
      state.counted = false;
    }
    state.previous = length;
    setLastActivity(Date.now());
    if (state.count >= LISTEN_REWRITES) nudge("rewriting");
    if (!draft.trim()) return;
    const timer = setTimeout(() => nudge("stalled"), LISTEN_STALL_MS);
    return () => clearTimeout(timer);
  }, [enabled, draft, nudge]);

  const push = useCallback(
    (line: string) => {
      const text = line.trim();
      if (!text) return;
      const batch = inFlight.current;
      if (busyRef.current && batch && interruptibleRef.current) {
        // The reply on its way has shown nothing yet: take it back and let
        // the lines it was answering go out again with this one.
        inFlight.current = null;
        abandoned.current = batch;
        interruptRef.current?.(batch);
        setEntries((value) => [...batch, ...value, { from: "user", text }]);
      } else {
        setEntries((value) => [...value, { from: "user", text }]);
      }
      pause.current = pacingRef.current
        ? idleWaitMs(pacingRef.current)
        : LISTEN_IDLE_MS;
      setLastActivity(Date.now());
      setHeld(false);
      newStretch();
    },
    [newStretch],
  );

  /** Xiie's quick reply lands between the user's lines. */
  const pushQuick = useCallback((line: string) => {
    const text = line.trim();
    if (!text) return;
    setEntries((value) =>
      value.some((entry) => entry.from === "user")
        ? [...value, { from: "xiie", text }]
        : value,
    );
    // A short breath after the quick reply before the real one starts.
    setLastActivity((value) =>
      Math.max(value, Date.now() - pause.current + QUICK_BREATH_MS),
    );
  }, []);

  // Something in the box means the user is still talking: never send then.
  const composing = enabled && Boolean(draft.trim());
  const hasLines = lines.length > 0;
  // A reply that landed takes its batch with it: nothing left to re-send.
  useEffect(() => {
    if (!busy && !flushing.current) inFlight.current = null;
  }, [busy]);
  useEffect(() => {
    if (busy || held || composing || !hasLines || flushing.current) return;
    if (enabled && hold) return;
    // Leaving the mode sends whatever is still waiting right away.
    const wait = enabled
      ? Math.max(0, lastActivity + pause.current - Date.now())
      : 0;
    const timer = setTimeout(() => {
      const batch = entries;
      flushing.current = true;
      // The batch shows as the sent message from here on; lines said while
      // it is in flight queue up behind it. A refused send puts it back.
      setEntries((value) => value.slice(batch.length));
      inFlight.current = batch;
      const key = keyRef.current;
      const restore = () => {
        inFlight.current = null;
        if (abandoned.current === batch) {
          // The lines are already queued again; a refused send just waits.
          abandoned.current = null;
          setHeld(true);
          return;
        }
        // A new conversation started from the queue keeps no stale lines.
        if (key !== null && keyRef.current !== key) return;
        setEntries((value) => [...batch, ...value]);
        setHeld(true);
      };
      void flushRef
        .current(talkUserText(batch), batch)
        .then((sent) => {
          if (!sent) restore();
        })
        .catch(restore)
        .finally(() => {
          flushing.current = false;
          setLastActivity(Date.now());
        });
    }, wait);
    return () => clearTimeout(timer);
  }, [enabled, busy, hold, held, composing, hasLines, entries, lastActivity]);

  const talking = enabled && Boolean(lines.length || draft.trim());
  return { entries, lines, push, pushQuick, talking };
}
