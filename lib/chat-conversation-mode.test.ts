import { describe, expect, it } from "vitest";
import {
  conversationModeInstruction,
  DEFAULT_TALK_PERSONA,
  endsWithQuestion,
  isListenSilence,
  latestMessageSuffix,
  LISTEN_SILENCE_MARKER,
  LISTEN_SILENCE_STREAK_MAX,
  normalizeConversationMode,
  normalizeListenReply,
  normalizeTalkPersona,
  talkPersonaInfo,
  talkPersonaPrompt,
  talkPersonaSchema,
  TALK_PERSONAS,
  trailingSilenceStreak,
} from "./chat-conversation-mode";
import { chatTalkInstructions } from "./chat-instructions";
import { parseInteractiveBlocks } from "@/components/studio/lib/chat-interactive-blocks";

describe("conversation modes", () => {
  it("defaults unknown values to detail, which adds nothing", () => {
    expect(normalizeConversationMode(undefined)).toBe("detail");
    expect(normalizeConversationMode("chatty")).toBe("detail");
    expect(conversationModeInstruction("detail")).toBe("");
    expect(latestMessageSuffix({ modeInstruction: "", runtimeTime: "T" })).toBe(
      "\n\n[本轮运行时间]\nT",
    );
  });

  it("puts the mode block before the runtime clock", () => {
    const suffix = latestMessageSuffix({
      modeInstruction: conversationModeInstruction("dialogue"),
      runtimeTime: "T",
    });
    expect(suffix.startsWith("\n\n[本轮对话模式：对谈]")).toBe(true);
    expect(suffix.endsWith("[本轮运行时间]\nT")).toBe(true);
  });

  it("listen mode allows silence and forces a recap after a long one", () => {
    const quiet = conversationModeInstruction("listen", { silenceStreak: 1 });
    expect(quiet).toContain(LISTEN_SILENCE_MARKER);
    expect(quiet).not.toContain("必须开口");
    expect(
      conversationModeInstruction("listen", {
        silenceStreak: LISTEN_SILENCE_STREAK_MAX,
      }),
    ).toContain("必须开口");
  });

  it("dialogue asks for short lines and knows what was already blurted", () => {
    const plain = conversationModeInstruction("dialogue");
    expect(plain).toContain("每条单独一行");
    expect(plain).not.toContain("顺口回过");
    expect(plain).not.toContain("上一条已经问过");
    const batch = conversationModeInstruction("dialogue", {
      lineCount: 3,
      quickReplies: ["啊…抱抱"],
      askedLast: true,
    });
    expect(batch).toContain("连着发的 3 条消息");
    expect(batch).toContain("「啊…抱抱」");
    expect(batch).toContain("不要再以问题结尾");
    expect(endsWithQuestion("你呢？")).toBe(true);
    expect(endsWithQuestion("你呢？”")).toBe(true);
    expect(endsWithQuestion("我觉得行。")).toBe(false);
  });

  it("counts trailing silences only", () => {
    expect(
      trailingSilenceStreak([
        LISTEN_SILENCE_MARKER,
        ` ${LISTEN_SILENCE_MARKER}\n`,
        "说得对",
        LISTEN_SILENCE_MARKER,
      ]),
    ).toBe(2);
    expect(trailingSilenceStreak(["嗯", LISTEN_SILENCE_MARKER])).toBe(0);
  });

  it("keeps real words when the marker leaks into a reply", () => {
    expect(normalizeListenReply(`${LISTEN_SILENCE_MARKER}`)).toBe(
      LISTEN_SILENCE_MARKER,
    );
    expect(normalizeListenReply(`我在听。${LISTEN_SILENCE_MARKER}`)).toBe(
      "我在听。",
    );
    expect(isListenSilence(normalizeListenReply(" [[listening]] "))).toBe(true);
  });

  it("tells the model how not to sound like an AI", () => {
    // The shared style rules live once in the cached talk contract.
    const contract = chatTalkInstructions();
    expect(contract).toContain("作为 AI");
    expect(contract).toContain("这是个好问题");
    expect(contract).toContain("首先／其次／最后");
    for (const mode of ["dialogue", "listen"] as const) {
      const block = conversationModeInstruction(mode);
      expect(block).not.toContain("作为 AI");
      expect(block).toContain("不要原样说出");
    }
  });

  it("renders a silent reply as listening and hides the marker while typed", () => {
    expect(parseInteractiveBlocks(LISTEN_SILENCE_MARKER)).toEqual({
      body: "",
      incomplete: false,
      listening: true,
    });
    expect(parseInteractiveBlocks("[[list", { streaming: true }).body).toBe("");
    expect(parseInteractiveBlocks("[[链接]]", { streaming: true }).body).toBe(
      "[[链接]]",
    );
  });
});

describe("talk personas", () => {
  it("offers six distinct personalities with a gentle default", () => {
    expect(TALK_PERSONAS.length).toBeGreaterThanOrEqual(6);
    expect(new Set(TALK_PERSONAS.map((item) => item.id)).size).toBe(
      TALK_PERSONAS.length,
    );
    for (const item of TALK_PERSONAS) {
      expect(item.label.trim()).not.toBe("");
      expect(item.summary.trim()).not.toBe("");
      // Each personality says how to talk, gives a line to borrow, and what
      // not to do.
      expect(item.prompt).toContain("不要原样说出");
      expect(item.prompt).toContain("禁忌");
    }
    expect(DEFAULT_TALK_PERSONA).toBe("gentle");
    expect(normalizeTalkPersona(undefined)).toBe("gentle");
    expect(normalizeTalkPersona("sharp")).toBe("sharp");
    expect(normalizeTalkPersona("unknown")).toBe(DEFAULT_TALK_PERSONA);
    expect(talkPersonaInfo("literary").label).toBe("文艺");
  });

  it("accepts only the known personas in a turn", () => {
    expect(talkPersonaSchema.safeParse("calm").success).toBe(true);
    expect(talkPersonaSchema.parse("lazy")).toBe("lazy");
    expect(talkPersonaSchema.safeParse("as-ai").success).toBe(false);
    expect(talkPersonaSchema.safeParse("").success).toBe(false);
    expect(talkPersonaSchema.safeParse(3).success).toBe(false);
    expect(talkPersonaSchema.safeParse(undefined).success).toBe(false);
  });

  it("puts the persona in the mode block, after the mode's own rules", () => {
    const sharp = conversationModeInstruction("dialogue", { persona: "sharp" });
    expect(sharp).toContain("性格：毒舌损友");
    expect(sharp).toContain("你这不叫忙，叫不会拒绝");
    expect(sharp.indexOf("每条单独一行")).toBeLessThan(
      sharp.indexOf("毒舌损友"),
    );
    const lazy = conversationModeInstruction("listen", { persona: "lazy" });
    expect(lazy).toContain("性格：慵懒随性");
    expect(lazy).toContain("明天再说也不迟");
    expect(lazy).toContain(LISTEN_SILENCE_MARKER);
    // 详答 has no mode block at all, whatever persona is picked.
    expect(conversationModeInstruction("detail", { persona: "sharp" })).toBe(
      "",
    );
  });

  it("still speaks as the gentle Xiie when no persona is picked", () => {
    expect(conversationModeInstruction("dialogue")).toContain("性格：温柔");
    expect(talkPersonaPrompt(undefined)).toContain("性格：温柔");
    expect(talkPersonaPrompt("lively")).toContain("性格：元气");
  });
});
