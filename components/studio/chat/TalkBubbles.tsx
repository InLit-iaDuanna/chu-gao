"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { cn } from "@/lib/utils";
import {
  bubbleSchedule,
  splitTalkReply,
  TALK_PACING,
  typedChars,
  type TalkEntry,
} from "@/lib/chat-talk";

import { stripInteractiveBlocks } from "../lib/chat-interactive-blocks";
import type { ConversationMessage } from "../lib/types";
import { XiieSlot } from "./TurnXiie";
import type { XiieCue } from "./Xiie";
import styles from "./TalkBubbles.module.css";

export type TalkMode = "dialogue" | "listen";

/** Xiie hunched over its keyboard, with a pixel box saying it is typing. */
export function XiieTyping({ cue }: { cue?: XiieCue | null }) {
  return (
    <div className={styles.typing} role="status" aria-label="Xiie 正在输入中">
      <XiieSlot pose="coding" cue={cue} />
      <span className={styles.box}>
        正在输入中
        <span className={styles.dots} aria-hidden>
          <span className={styles.dot} />
          <span className={styles.dot} />
          <span className={styles.dot} />
        </span>
      </span>
    </div>
  );
}

/**
 * The lines of one batch as the user sent them, with Xiie's quick replies
 * where they landed. `landed` animates entries that just arrived.
 */
export function TalkSequence({
  entries,
  waiting = false,
}: {
  entries: readonly TalkEntry[];
  /** Still queued on this device (not sent to the model yet). */
  waiting?: boolean;
}) {
  return (
    <div
      className={styles.sequence}
      aria-label={waiting ? "你的消息（稍后一起发送）" : undefined}
    >
      {entries.map((entry, index) => (
        <p
          key={`${index}:${entry.from}:${entry.text}`}
          aria-label={entry.from === "xiie" ? "Xiie 顺口回复" : undefined}
          className={cn(
            styles.bubble,
            entry.from === "user" ? styles.user : cn(styles.xiie, styles.quick),
            waiting && styles.landed,
          )}
        >
          {entry.text}
        </p>
      ))}
    </div>
  );
}

/* A reply is "typed out" only if this page watched it being written. */
const watched = new Map<string, number>();
const revealed = new Set<string>();
const remember = (key: string) => {
  revealed.add(key);
  if (revealed.size > 500) revealed.delete(revealed.values().next().value!);
  watched.delete(key);
};

/**
 * A considered reply in 对谈 / 倾听: one to three short bubbles. A reply this
 * page watched being written stays hidden behind "Xiie is typing" and lands
 * bubble by bubble at human typing speed; history shows at once.
 */
export function TalkReply({
  message,
  prompt = "",
  mode,
  active,
  onGrow,
}: {
  message: ConversationMessage;
  /** What the user said; reading it takes a moment before typing. */
  prompt?: string;
  mode: TalkMode;
  active: boolean;
  /** A bubble landed; the timeline keeps following the bottom. */
  onGrow?: () => void;
}) {
  const key = message.chatAttemptId ?? message.id;
  if (active && !watched.has(key) && !revealed.has(key))
    watched.set(key, Date.now());
  const startedAt = watched.get(key);
  const completed = !active && message.chatStatus === "completed";
  const bubbles = useMemo(
    () => splitTalkReply(stripInteractiveBlocks(message.content)),
    [message.content],
  );
  const live = startedAt !== undefined;
  const [shown, setShown] = useState(live ? 0 : Number.POSITIVE_INFINITY);
  const growRef = useRef(onGrow);
  growRef.current = onGrow;

  useEffect(() => {
    if (!live || active) return;
    // A broken reply shows what arrived at once, with its notice below.
    if (!completed || !bubbles.length) {
      setShown(Number.POSITIVE_INFINITY);
      remember(key);
      return;
    }
    const now = Date.now();
    // 对谈 types while the model thinks; 倾听 only starts once it decides to
    // speak, since a listener never shows typing and then says nothing.
    const base = mode === "dialogue" ? startedAt : now;
    const times = bubbleSchedule(bubbles, TALK_PACING[mode], typedChars(prompt));
    // A slow model pushes everything back, but bubbles keep their spacing.
    // The model's own latency is part of the wait: a reply that arrives after
    // its planned time has nothing left to wait for, so the first bubble
    // lands at once instead of adding a human pause on top of a slow answer.
    let previous = now;
    const timers = times.map((time, index) => {
      const at = Math.max(
        base + time,
        index ? previous + (time - times[index - 1]) : now,
      );
      previous = at;
      return setTimeout(() => {
        setShown(index + 1);
        growRef.current?.();
        if (index === bubbles.length - 1) remember(key);
      }, at - now);
    });
    return () => timers.forEach(clearTimeout);
    // `prompt` is read once, when the reply is ready.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, active, completed, bubbles, mode, startedAt, key]);

  // Leaving mid-reveal must not replay it next time.
  useEffect(() => () => {
    if (!watched.has(key)) return;
    if (message.chatStatus && message.chatStatus !== "running" && message.chatStatus !== "queued")
      remember(key);
  }, [key, message.chatStatus]);

  const visible = bubbles.slice(0, shown);
  const typing =
    (active && mode === "dialogue") ||
    (live && completed && shown < bubbles.length);
  return (
    <>
      {visible.length ? (
        <div className={styles.sequence} aria-label="回答">
          {visible.map((bubble, index) => (
            <p
              key={index}
              className={cn(styles.bubble, styles.xiie, live && styles.landed)}
            >
              {bubble}
            </p>
          ))}
        </div>
      ) : null}
      {typing ? (
        <XiieTyping />
      ) : active ? (
        // 倾听: Xiie listens closely while the model decides whether to speak.
        <XiieSlot pose="focus" />
      ) : null}
    </>
  );
}
