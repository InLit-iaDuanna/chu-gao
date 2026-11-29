import { expect, it } from "vitest";

import {
  DIALOGUE_QUICK_PROMPT,
  LISTEN_REACT_PROMPT,
  parseReaction,
  reactMessages,
} from "./chat-listen-react";

it("reads the reaction word and a short murmur", () => {
  expect(parseReaction("nod 嗯嗯")).toEqual({ reaction: "nod", line: "嗯嗯" });
  expect(parseReaction("care：辛苦了")).toEqual({ reaction: "care", line: "辛苦了" });
  expect(parseReaction("Curious “然后呢？”")).toEqual({
    reaction: "curious",
    line: "然后呢？",
  });
  expect(parseReaction("listen")).toEqual({ reaction: "listen", line: null });
  expect(parseReaction("**wow**")).toEqual({ reaction: "wow", line: null });
});

it("treats anything unusable as quiet listening", () => {
  expect(parseReaction("")).toEqual({ reaction: "listen", line: null });
  expect(parseReaction("嗯嗯我在听")).toEqual({ reaction: "listen", line: null });
  expect(parseReaction("smile 哈哈")).toEqual({ reaction: "listen", line: null });
  // Too long to be a murmur, or not one at all: keep the nod, drop the words.
  expect(parseReaction("care 你一定很难过吧，我理解你")).toEqual({
    reaction: "care",
    line: null,
  });
  expect(parseReaction("nod ……")).toEqual({ reaction: "nod", line: null });
  expect(parseReaction("nod listen")).toEqual({ reaction: "nod", line: null });
});

it("shows Flash the earlier talk and puts the newest line last", () => {
  const [system, user] = reactMessages(
    [
      { role: "USER", content: "今天去面试了" },
      { role: "ASSISTANT", content: "[[listening]]" },
    ],
    ["面试官人挺好", "  ", "但是最后一轮没过"],
  );
  expect(system.role).toBe("system");
  expect(system.content.startsWith(LISTEN_REACT_PROMPT)).toBe(true);
  expect(system.content).toContain("性格：温柔");
  expect(user.role).toBe("user");
  expect(user.content).toContain("他：今天去面试了");
  expect(user.content).toContain("你：（安静地听着）");
  expect(user.content).toContain("这一段他已经说了：\n面试官人挺好");
  expect(user.content.endsWith("他刚说的这一句：但是最后一轮没过")).toBe(true);
});

it("tells Flash what it already murmured in this stretch", () => {
  const [, user] = reactMessages([], ["加班到十点", "地铁上差点睡着"], ["辛苦了"]);
  expect(user.content).toContain("这一段你已经出过声：辛苦了");
  expect(user.content.endsWith("他刚说的这一句：地铁上差点睡着")).toBe(true);
});

it("对谈 asks for a blurted reply and allows a few more characters", () => {
  const [system, user] = reactMessages([], ["我被老板夸了"], ["哈哈"], "dialogue");
  expect(system.content.startsWith(DIALOGUE_QUICK_PROMPT)).toBe(true);
  expect(user.content).toContain("这一段你已经顺口回过：哈哈");
  expect(parseReaction("happy 哈哈哈真的假的", 8)).toEqual({
    reaction: "happy",
    line: "哈哈哈真的假的",
  });
  expect(parseReaction("wow 这也太太太太离谱了吧", 8).line).toBeNull();
});

it("speaks the persona's voice in the quick layer too", () => {
  const [system] = reactMessages([], ["今天好累"], [], "dialogue", "sharp");
  expect(system.content).toContain("毒舌损友");
  expect(system.content).toContain("你这不叫忙");
  expect(reactMessages([], ["今天好累"], [], "listen", "lazy")[0].content).toContain(
    "慵懒随性",
  );
});

it("works for the very first line of a new conversation", () => {
  const [, user] = reactMessages([], ["我好紧张"]);
  expect(user.content).toBe("他刚说的这一句：我好紧张");
});
