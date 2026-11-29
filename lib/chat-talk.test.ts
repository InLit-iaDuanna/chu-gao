import { describe, expect, it } from "vitest";

import {
  bubbleSchedule,
  normalizeTalk,
  quickReplyTiming,
  splitTalkReply,
  TALK_PACING,
  talkUserText,
  typedChars,
} from "./chat-talk";

const fixed = (value: number) => () => value;

describe("normalizeTalk", () => {
  it("keeps lines and quick replies that match the content", () => {
    const talk = [
      { from: "user", text: "今天好累" },
      { from: "xiie", text: "啊…抱抱" },
      { from: "user", text: " 开了三个会 " },
    ];
    expect(normalizeTalk(talk, "今天好累\n开了三个会")).toEqual([
      { from: "user", text: "今天好累" },
      { from: "xiie", text: "啊…抱抱" },
      { from: "user", text: "开了三个会" },
    ]);
  });

  it("drops talk that does not match, is malformed, or is one plain line", () => {
    expect(normalizeTalk([{ from: "user", text: "一" }], "一")).toBeNull();
    expect(
      normalizeTalk(
        [
          { from: "user", text: "一" },
          { from: "user", text: "二" },
        ],
        "一\n三",
      ),
    ).toBeNull();
    expect(normalizeTalk([{ from: "bot", text: "一" }], "一")).toBeNull();
    expect(normalizeTalk("一", "一")).toBeNull();
  });

  it("joins only the user's lines for the model", () => {
    expect(
      talkUserText([
        { from: "user", text: "a" },
        { from: "xiie", text: "嗯" },
        { from: "user", text: "b" },
      ]),
    ).toBe("a\nb");
  });
});

describe("splitTalkReply", () => {
  it("makes one bubble per line, at most three", () => {
    expect(splitTalkReply("我懂\n开会最耗人了\n今晚早点睡")).toEqual([
      "我懂",
      "开会最耗人了",
      "今晚早点睡",
    ]);
    expect(splitTalkReply("一\n二\n三\n四")).toEqual(["一", "二", "三四"]);
  });

  it("cuts one long line at sentence ends, pairing tiny sentences", () => {
    const parts = splitTalkReply(
      "嗯。三个会连着开确实会把人掏空。我以前也这样，后来学会把最不重要的那个推掉。",
    );
    expect(parts).toEqual([
      "嗯。三个会连着开确实会把人掏空。",
      "我以前也这样，后来学会把最不重要的那个推掉。",
    ]);
  });

  it("never splits code or links and strips list markup", () => {
    const code = "看这个\n```js\nconsole.log(1)\n```";
    expect(splitTalkReply(code)).toEqual([code]);
    expect(splitTalkReply("- **先睡**\n- 再说")).toEqual(["先睡", "再说"]);
  });
});

describe("pacing", () => {
  it("counts hanzi as one, punctuation as half, Latin as little", () => {
    expect(typedChars("好累。")).toBe(2.5);
    expect(typedChars("ok 好")).toBeCloseTo(1.7);
  });

  it("lands bubbles inside the human windows", () => {
    const pacing = TALK_PACING.dialogue;
    for (const value of [0.01, 0.5, 0.99]) {
      const times = bubbleSchedule(
        ["三个会连着开确实会把人掏空", "我以前也这样", "今晚早点睡"],
        pacing,
        28,
        fixed(value),
      );
      expect(times[0]).toBeGreaterThanOrEqual(pacing.firstMinMs);
      expect(times[0]).toBeLessThanOrEqual(pacing.firstMaxMs);
      for (let i = 1; i < times.length; i++)
        expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(
          pacing.nextMinMs * (pacing.totalMaxMs / Math.max(times.at(-1)!, pacing.totalMaxMs)) - 1,
        );
      expect(times.at(-1)!).toBeLessThanOrEqual(pacing.totalMaxMs);
    }
  });

  it("types twenty characters in seconds, not tens of seconds", () => {
    const pacing = TALK_PACING.dialogue;
    for (const value of [0.01, 0.5, 0.99]) {
      const [first] = bubbleSchedule(
        ["三个会连着开确实会把人掏空啊"],
        pacing,
        10,
        fixed(value),
      );
      expect(first).toBeLessThanOrEqual(pacing.firstMaxMs);
      expect(first).toBeLessThanOrEqual(5_000);
    }
    expect(pacing.perCharMs).toBeLessThanOrEqual(300);
    expect(pacing.totalMaxMs).toBeLessThanOrEqual(12_000);
    // 倾听 keeps its long pause, but types just as fast.
    expect(TALK_PACING.listen.perCharMs).toBe(pacing.perCharMs);
    expect(TALK_PACING.listen.idleMs).toBe(9_000);
  });

  it("shows a quick reply 1.5–4 s after the line, typing only when it is long enough", () => {
    const pacing = TALK_PACING.dialogue;
    for (const value of [0.01, 0.5, 0.99]) {
      const timing = quickReplyTiming("我今天被老板夸了", "哇真的假的", pacing, fixed(value));
      expect(timing.totalMs).toBeGreaterThanOrEqual(1_500);
      expect(timing.totalMs).toBeLessThanOrEqual(4_000);
      if (timing.typingFromMs !== null)
        expect(timing.totalMs - timing.typingFromMs).toBeGreaterThanOrEqual(1_500);
    }
    expect(quickReplyTiming("嗯", "嗯", pacing, fixed(0.5)).typingFromMs).toBeNull();
  });
});
