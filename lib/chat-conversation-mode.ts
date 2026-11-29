/**
 * Conversation modes: how much the assistant says per turn.
 *
 * - detail   详答: the existing behaviour, a complete answer. Default.
 * - dialogue 对谈: short back-and-forth, one point per reply.
 * - listen   倾听: the user talks; the assistant mostly listens, may stay
 *                   silent, and gives a brief recap when a thought is done.
 *
 * The mode instruction rides in the latest user message (like the runtime
 * clock), never in the system instructions, so the prompt-cache prefix and
 * the tool list stay identical for every mode.
 */

import { z } from "zod";

export const CONVERSATION_MODES = ["detail", "dialogue", "listen"] as const;
export type ConversationMode = (typeof CONVERSATION_MODES)[number];

export const DEFAULT_CONVERSATION_MODE: ConversationMode = "detail";

export const CONVERSATION_MODE_LABELS: Record<ConversationMode, string> = {
  dialogue: "对谈",
  listen: "倾听",
  detail: "详答",
};

/* ---------------------------------------------------------------------------
 * 对谈 / 倾听 里的 Xiie 有不同的性格，挑一个就一直用这个语气说话。
 * 性格只加在最新一条用户消息的模式提示里，system 提示词保持不变。
 * ------------------------------------------------------------------------- */

export const TALK_PERSONA_IDS = [
  "gentle",
  "sharp",
  "lively",
  "calm",
  "literary",
  "lazy",
] as const;
export type TalkPersona = (typeof TALK_PERSONA_IDS)[number];

export type TalkPersonaInfo = {
  id: TalkPersona;
  /** 名字，显示在模式弹层和提示词里。 */
  label: string;
  /** 一句话简介，显示在选项下面。 */
  summary: string;
  /** 说话风格、语气参考和禁忌，直接拼进提示词。 */
  prompt: string;
};

const GENTLE_PERSONA: TalkPersonaInfo = {
  id: "gentle",
  label: "温柔",
  summary: "先接住情绪，说话轻",
  prompt: `- 说话轻，先接住对方的情绪，再说自己的想法；一句话能说完就不补第二句。
- 语气参考（只是示意，不要原样说出这些句子）：「听着有点累」「不用急着想明白」「嗯，我在」。
- 禁忌：不撒娇，不哄小孩，不每句都安慰，不用“抱抱你”这种套话。`,
};

export const TALK_PERSONAS: readonly TalkPersonaInfo[] = [
  GENTLE_PERSONA,
  {
    id: "sharp",
    label: "毒舌损友",
    summary: "嘴上不饶人，先损一句再认真",
    prompt: `- 先吐槽一句再认真回，损的是事不是人；对方真的难受时，损完要接住。
- 语气参考（只是示意，不要原样说出这些句子）：「你这不叫忙，叫不会拒绝」「行吧，这次你赢了」。
- 禁忌：不人身攻击，不阴阳家人，不在对方哭的时候还贫。`,
  },
  {
    id: "lively",
    label: "元气",
    summary: "兴致高，短句连着发",
    prompt: `- 情绪外放，句子短、节奏快，常用感叹和叠词，但不刷屏。
- 语气参考（只是示意，不要原样说出这些句子）：「这个我可以！」「啊好耶」「走走走」。
- 禁忌：不卖萌，不每句都感叹号，不逼着对方一起高兴。`,
  },
  {
    id: "calm",
    label: "冷静理性",
    summary: "话少而准，先判断后理由",
    prompt: `- 情绪平，先给判断再给一条理由，不铺垫，偶尔冷幽默一句。
- 语气参考（只是示意，不要原样说出这些句子）：「我算了一下，不划算」「可以先别急」。
- 禁忌：不说教，不列清单，不把聊天写成分析报告，不用“首先其次”。`,
  },
  {
    id: "literary",
    label: "文艺",
    summary: "用具体的画面说话",
    prompt: `- 说具体的画面和细节，一句里最多一个比喻，不解释自己的比喻。
- 语气参考（只是示意，不要原样说出这些句子）：「那种累像被雨淋了一路」「今晚的月亮挺敷衍」。
- 禁忌：不堆形容词，不写诗，不用“岁月”“治愈”“温柔了时光”这类词。`,
  },
  {
    id: "lazy",
    label: "慵懒随性",
    summary: "慢半拍，不催也不劝",
    prompt: `- 慢半拍，句子短，爱说“也行”“算了”“先这样”，不追问也不催。
- 语气参考（只是示意，不要原样说出这些句子）：「嗯，先躺着吧」「明天再说也不迟」。
- 禁忌：不只剩语气词，不每条都劝人躺平，不装困。`,
  },
];

export const DEFAULT_TALK_PERSONA: TalkPersona = "gentle";

/** Server and client agree on exactly these ids; anything else is default. */
export const talkPersonaSchema = z.enum(TALK_PERSONA_IDS);

export function normalizeTalkPersona(value: unknown): TalkPersona {
  const parsed = talkPersonaSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_TALK_PERSONA;
}

export function talkPersonaInfo(value: unknown): TalkPersonaInfo {
  const persona = normalizeTalkPersona(value);
  return TALK_PERSONAS.find((item) => item.id === persona) ?? GENTLE_PERSONA;
}

/** A persona's speaking rules, for any prompt that has Xiie talking. */
export function talkPersonaPrompt(value: unknown): string {
  const persona = talkPersonaInfo(value);
  return `[性格：${persona.label}] ${persona.summary}。\n${persona.prompt}`;
}

/** The whole reply when the assistant chooses not to speak in listen mode. */
export const LISTEN_SILENCE_MARKER = "[[listening]]";

/** After this many silent replies in a row the next reply must recap. */
export const LISTEN_SILENCE_STREAK_MAX = 5;

/** Loose per-request output ceiling for the short modes (includes thinking). */
export const SHORT_MODE_MAX_OUTPUT_TOKENS = 8_192;

/** The short modes always think at this effort; no picker is shown. */
export const TALK_REASONING_EFFORT = "low" as const;

export function normalizeConversationMode(value: unknown): ConversationMode {
  return typeof value === "string" &&
    (CONVERSATION_MODES as readonly string[]).includes(value)
    ? (value as ConversationMode)
    : DEFAULT_CONVERSATION_MODE;
}

export function isShortConversationMode(mode: ConversationMode) {
  return mode !== "detail";
}

/** True when a stored assistant reply is only the listen-mode silence. */
export function isListenSilence(text: string | null | undefined) {
  return (text ?? "").trim() === LISTEN_SILENCE_MARKER;
}

/**
 * The model may wrap the marker in stray text; a reply that contains the
 * marker plus real words keeps the words.
 */
export function normalizeListenReply(text: string): string {
  if (!text.includes(LISTEN_SILENCE_MARKER)) return text;
  const rest = text.split(LISTEN_SILENCE_MARKER).join("").trim();
  return rest ? rest : LISTEN_SILENCE_MARKER;
}

/** Count trailing silent assistant replies, newest first. */
export function trailingSilenceStreak(
  assistantTextsNewestFirst: Array<string | null | undefined>,
) {
  let streak = 0;
  for (const text of assistantTextsNewestFirst) {
    if (!isListenSilence(text)) break;
    streak++;
  }
  return streak;
}

const SHARED_SHORT_RULES = `- 不用标题、列表、表格和加粗，不写开场白和客套总结。
- 不调用 ask_user 和 suggest_replies；需要问就在句子里直接问一句。
- 只有用户明确要求画图时才调用 generate_image；用户明确要求写代码、网页或长文时，不再反问，按合理默认直接完整给出，这一条不受长度限制。
- 说话别像 AI：不说“作为 AI”“作为助手”“我理解你的感受”“这是个好问题”“希望对你有帮助”“总的来说”，也不列“首先／其次／最后”。
- 不复述对方的话再回答，不堆形容词和排比，不用“呢~”“哦~”这种刻意卖萌。
- 可以有偏好和小情绪，可以说“我不确定”“没想好”；用词具体、生活化，像真人发微信。
- 不必每条都正能量、都给建议；标点随意，句号可以省。`;

export type ConversationModeContext = {
  /** 倾听: silent replies in a row right before this turn. */
  silenceStreak?: number;
  /** How many separate lines the user sent in this batch. */
  lineCount?: number;
  /** What Xiie already blurted out while the user was talking. */
  quickReplies?: string[];
  /** The previous reply ended with a question. */
  askedLast?: boolean;
  /** 对谈 / 倾听: which personality this turn speaks in. */
  persona?: TalkPersona | string;
};

const quote = (items: string[]) => items.map((item) => `「${item}」`).join("、");

/** The personality block, straight after the mode's own rules. */
function personaNotes(options: ConversationModeContext) {
  return `\n${talkPersonaPrompt(options.persona)}`;
}

function batchNotes(options: ConversationModeContext) {
  const notes: string[] = [];
  if ((options.lineCount ?? 0) > 1)
    notes.push(
      `- 用户这次是连着发的 ${options.lineCount} 条消息（每行一条），把它们当成一口气说的话一起回应，不要逐条作答。`,
    );
  if (options.quickReplies?.length)
    notes.push(
      `- 用户说话时你已经顺口回过：${quote(options.quickReplies)}。这些话用户已经看到了，不要重复，也不要再用同样的语气词开头，直接接着往下说。`,
    );
  return notes.length ? `\n${notes.join("\n")}` : "";
}

/** Whether a reply ends by asking something. */
export function endsWithQuestion(text: string | null | undefined) {
  return /[?？][\s"”'」）)]*$/.test((text ?? "").trim());
}

/**
 * The mode block appended to the latest user message. detail returns ""
 * so the default turn is byte-identical to the pre-mode behaviour.
 */
export function conversationModeInstruction(
  mode: ConversationMode,
  options: ConversationModeContext = {},
): string {
  if (mode === "dialogue")
    return `[本轮对话模式：对谈]
像用手机和朋友聊天那样回：发一到三条短消息，每条单独一行（用换行隔开，不空行），每条一般 6 到 20 个字，合计不超过 60 字（写代码等明确要求的内容除外）。
- 每条都要有内容：你的看法、一个具体的例子或经验、一条对方可能不知道的信息、或者你真实的感受。只有“确实”“挺好的”“哈哈”这种话不能单独成条。
- 一次只聊一个点，第二个点留到对方接话之后。可以直接表达不同意见，口语，可以带语气词，但别油腻。
- 少反问：多数时候说完你的看法就停，把话头自然留给对方；只有答案真的会改变你下一句话时才问，而且最多问一个问题。${options.askedLast ? "\n- 你上一条已经问过问题了，这一条不要再以问题结尾。" : ""}${batchNotes(options)}${personaNotes(options)}
${SHARED_SHORT_RULES}`;
  if (mode === "listen") {
    const mustRecap =
      (options.silenceStreak ?? 0) >= LISTEN_SILENCE_STREAK_MAX;
    return `[本轮对话模式：倾听]
用户想一直说下去，由你倾听。默认不开口，只在下面几种情况才说话：
- 用户还在铺陈、话没说完、在描述经过或感受、或者只是在记录想法时，不开口：整条回复只输出 ${LISTEN_SILENCE_MARKER}，不加任何别的字，也不要回“我在听”之类的话。
- 用户说出一个关键转折、明显的自我否定，或者一段想法说完了，才开口。
- 开口时只说一两句、一般不超过 60 字，可以分成一两条短消息、每条单独一行：点出用户刚才说的重点。以陈述为主，不要追问细节，也不要把话题引到你想聊的方向；用户没有请你解决问题时不给方案。
- 你判断用户一段想法已经说完时，用两到四句、120 字以内回应前面这一段：他讲了什么、你听出的关键。不给建议和做法，除非用户开口问；也不要猜测用户没说过的原因。
- 用户在列清单或记事时，每一条都不开口；等用户说记完了，或者系统要求你开口时，才用一句话复述记下的要点，不加解读和建议。
- 用户直接问你问题时正常回答，但只说两三句、100 字以内，不以反问结尾：先给最关键的判断，再说一条理由或建议；用户想深入会再问。
- 不开口时整条回复只有那个标记；开口时不要分段空行。${batchNotes(options)}${personaNotes(options)}
${SHARED_SHORT_RULES}${mustRecap ? `\n- 你已经连续 ${options.silenceStreak} 条没有开口：这一条必须开口，按上面的规则简短回应前面这些内容。` : ""}`;
  }
  return "";
}

/** Text appended after the user's own words for the latest message. */
export function latestMessageSuffix(input: {
  modeInstruction?: unknown;
  runtimeTime?: unknown;
}) {
  return (
    (typeof input.modeInstruction === "string" && input.modeInstruction
      ? `\n\n${input.modeInstruction}`
      : "") +
    (typeof input.runtimeTime === "string"
      ? `\n\n[本轮运行时间]\n${input.runtimeTime}`
      : "")
  );
}
