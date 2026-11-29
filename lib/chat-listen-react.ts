import {
  isListenSilence,
  talkPersonaPrompt,
  type TalkPersona,
} from "@/lib/chat-conversation-mode";
import { QUICK_REPLY_CHARS } from "@/lib/chat-talk";

/** Which quick layer is asked for: 倾听's nod or 对谈's blurted reply. */
export type QuickLayerMode = "listen" | "dialogue";

/**
 * 倾听: how Xiie reacts the moment the user pauses after a
 * line, before any real reply. Pure, so the client can share the names.
 */
export const LISTEN_REACTIONS = [
  "listen",
  "nod",
  "care",
  "happy",
  "wow",
  "curious",
] as const;
export type ListenReaction = (typeof LISTEN_REACTIONS)[number];

/** A spoken reaction is a murmur, never a reply. */
export const REACT_LINE_CHARS = 8;
const REACT_HISTORY = 6;
const REACT_ITEM_CHARS = 300;
const REACT_LINES = 12;
const REACT_LINE_INPUT_CHARS = 500;
const REACT_MURMURS = 6;

export const LISTEN_REACT_PROMPT = `你是 Xiie，一只陪人说话的小蜥蜴。现在是“倾听”模式：对方一句一句往下说，还没说完，你先不正式回答，只在他停顿的一瞬间给一个很轻的反应，像朋友边听边点头。
按他刚说的这一句的意思和情绪，选一个反应：
listen：平常的叙述，安静听着（最常见）
nod：说出了一个决定、结论，或你能理解的感受
care：累、难过、委屈、生病、被欺负、失去了什么
happy：好消息、开心、做成了一件事
wow：出乎意料、很突然、很大的事
curious：话说了一半、有悬念，或者你没太听懂
只输出一行：反应词，可以再跟一个空格和一句不超过 6 个字的轻声回应，例如：
nod 嗯嗯
care 辛苦了
curious 然后呢
大多数时候只输出反应词本身，不要每句都出声：一段话里最多出声一两次，这一段已经说过的话不要再说。出声也只是语气词或很短的接话：不提建议，不分析，不评价对错，不复述他的话，不替任何人猜想法，不加表情符号。`;

export const DIALOGUE_QUICK_PROMPT = `你是 Xiie，一只很会聊天的小蜥蜴，正在和朋友用手机聊天。对方刚发来一条消息，你先不认真回答（等下你会想一想再好好回），现在只是看到消息的一瞬间，下意识地顺口回一句，就像真人看到消息先回的“哈哈哈真的假的”“啊这…”“我也是！”。
先选一个反应词：
listen：平常的话，不用急着接
nod：认同、懂了
happy：好笑、开心、好消息
care：累、难过、委屈
wow：意外、离谱、很大的事
curious：话没说完、有悬念、没太懂
只输出一行：反应词，可以再跟一个空格和你顺口回的话（一般 2 到 6 个字，最多 ${QUICK_REPLY_CHARS} 个字）。格式示意（只看格式，不要照抄这些字）：
happy 笑死
care 啊这也太累了
wow 不是吧
什么时候出声：
- 好笑、意外、难过、好消息这种有情绪的话，才值得顺口回一句；平淡的叙述、话明显还没说完、或者刚刚已经回过的，只输出反应词。
- 对方认真问你问题、讲自己的专业或在想一件正经事时，只输出反应词，最多 nod 加一个“嗯”。
- 你马上会认真回答，所以顺口的话不能和等下的回答打架：不要装作没听过、没听懂（比如把他说的词加个问号再说一遍），不要表现得很惊讶又马上平静地解释。
- 顺口的话是情绪和语气，不是答案：不回答问题、不给建议、不分析、不复述他的话。
- 口语，可以带语气词和中文标点，不加表情符号；这一段已经说过的话、说过的语气词都不要再用。`;

const clip = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit)}…` : text;

/**
 * What Flash sees: a few earlier messages for context, the lines said in
 * this stretch with the newest one last, and what Xiie already murmured.
 * The persona rides in the system prompt so the blurt sounds like the same
 * Xiie that writes the considered reply.
 */
export function reactMessages(
  history: { role: string; content: string }[],
  lines: string[],
  murmurs: string[] = [],
  mode: QuickLayerMode = "listen",
  persona?: TalkPersona | string,
): { role: "system" | "user" | "assistant"; content: string }[] {
  const spoken = murmurs
    .map((murmur) => murmur.trim())
    .filter(Boolean)
    .slice(-REACT_MURMURS)
    .map((murmur) =>
      clip(murmur, mode === "dialogue" ? QUICK_REPLY_CHARS : REACT_LINE_CHARS),
    );
  const said = lines
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-REACT_LINES)
    .map((line) => clip(line, REACT_LINE_INPUT_CHARS));
  const earlier = history
    .filter((message) => message.content.trim())
    .slice(-REACT_HISTORY)
    .map((message) => {
      const assistant = message.role.toLowerCase() === "assistant";
      const text =
        assistant && isListenSilence(message.content)
          ? "（安静地听着）"
          : clip(message.content.trim(), REACT_ITEM_CHARS);
      return `${assistant ? "你" : "他"}：${text}`;
    });
  const latest = said.at(-1) ?? "";
  const before = said.slice(0, -1);
  return [
    {
      role: "system",
      content: `${mode === "dialogue" ? DIALOGUE_QUICK_PROMPT : LISTEN_REACT_PROMPT}\n${talkPersonaPrompt(persona)}`,
    },
    {
      role: "user",
      content: [
        earlier.length ? `前面聊过：\n${earlier.join("\n")}` : "",
        before.length ? `这一段他已经说了：\n${before.join("\n")}` : "",
        spoken.length
          ? mode === "dialogue"
            ? `这一段你已经顺口回过：${spoken.join("、")}（不要重复，也别每条都回）`
            : `这一段你已经出过声：${spoken.join("、")}（这次能不出声就不出声，绝不重复）`
          : "",
        `他刚说的这一句：${latest}`,
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
  ];
}

const isReaction = (value: string): value is ListenReaction =>
  (LISTEN_REACTIONS as readonly string[]).includes(value);

/** The reaction word and an optional murmur; anything unusable is silence. */
export function parseReaction(
  text: string,
  limit = REACT_LINE_CHARS,
): {
  reaction: ListenReaction;
  line: string | null;
} {
  const first =
    text
      .replace(/\[\[[^\]]*\]\]/g, "")
      .trim()
      .split(/\n+/)[0] ?? "";
  const match = first.match(/^[\s"“'`*]*([a-zA-Z]+)[\s:：|｜,，、-]*(.*)$/);
  const word = match?.[1]?.toLowerCase() ?? "";
  if (!isReaction(word)) return { reaction: "listen", line: null };
  const murmur = (match?.[2] ?? "")
    .replace(/^["“”'「」（(\s]+|["“”'「」）)\s]+$/g, "")
    .trim();
  const line =
    murmur &&
    [...murmur].length <= limit &&
    !/[a-zA-Z]{3,}/.test(murmur) &&
    /[\p{L}\p{N}]/u.test(murmur)
      ? murmur
      : null;
  return { reaction: word, line };
}
