"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  Cloud,
  MoreHorizontal,
  PanelRightClose,
  Pencil,
  RotateCcw,
  Smartphone,
  SquarePen,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { z } from "zod";
import { type ReasoningEffort } from "@/lib/chat-model-options";
import {
  OPUS_CONTEXT_BUDGET_MIN,
  contextBudgetOptionsForModel,
  supportsAdjustableChatContext,
  type ChatContextStatus,
} from "@/lib/chat-context-types";
import { chatIsTerminal, type ChatTurnView } from "@/lib/chat-turn-types";
import { normalizeChatReferences } from "@/lib/chat-references-types";
import { parseImageCommand } from "@/lib/image-command";
import {
  cancelManagedChat,
  followChatTurn,
  getActiveChatTurn,
  getChatTurnSnapshot,
  streamManagedChat,
} from "./lib/chat-turn-api";
import {
  chatReceiptKey,
  clearChatReceipt,
  prepareChatSubmission,
  readChatReceipt,
  resolveChatSubmission,
} from "./lib/chat-submission";
import { mergeChatTurn, type SubmittedChatMessage } from "./lib/chat-turn-view";
import {
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  DropdownMenu,
  DropdownMenuItem,
  IconButton,
  Input,
  useToast,
} from "@/components/ui";
import {
  CommandDock,
  type DockParams,
  type ReferenceItem,
} from "./CommandDock";
import { CopyTextButton } from "./CopyTextButton";
import { Lightbox, type LightboxState } from "./Lightbox";
import { TopBar } from "./TopBar";
import { CreationStarters } from "./CreationStarters";
import { ChatContextControl } from "./ChatContextControl";
import {
  ConversationModeControl,
  useConversationMode,
  useTalkPersona,
} from "./ConversationModeControl";
import {
  LISTEN_REACTION_CUES,
  requestListenNudge,
  requestListenReaction,
  useListenQueue,
} from "./lib/listen-queue";
import { quickReplyTiming, TALK_PACING, type TalkEntry } from "@/lib/chat-talk";
import type { XiieCue, XiiePose } from "./chat/Xiie";
import {
  isListenSilence,
  TALK_REASONING_EFFORT,
} from "@/lib/chat-conversation-mode";
import { StudioGreeting } from "./StudioGreeting";
import {
  useWorkspaceNavigation,
  WorkspaceSidebarToggle,
} from "./WorkspaceShell";
import { ConversationTimeline } from "./chat/ConversationTimeline";
import {
  ConversationStorageBadge,
  LocalConversationView,
} from "./chat/LocalConversationView";
import {
  loadConversationSnapshot,
  withLocalImageUrls,
  type LocalConversationRecord,
} from "./lib/local-conversations";
import {
  useLocalConversationSync,
  useNativeResumeEvent,
  type DraftStorageChoice,
} from "./lib/useLocalConversationSync";
import { stripInteractiveBlocks } from "./lib/chat-interactive-blocks";
import { HtmlArtifact } from "./chat/HtmlArtifact";
import { DeckPanel } from "./chat/DeckPanel";
import { findDeckHtml, findDeckOutline } from "./lib/deck-messages";
import {
  ImageRoutingDialog,
  type ImageRoutingSelection,
} from "./ImageRoutingDialog";
import { CreativeBriefPanel, type AgentTurn } from "./CreativeBriefPanel";
import {
  creativeDraftSchema,
  EMPTY_CREATIVE_DRAFT,
  mergeCreativeBrief,
  type CreativeDraft,
} from "@/lib/creative-brief";
import { messageGeneration } from "./chat/message-generation";
import {
  estimatedCreditLabel,
  resolveGenerationOptions,
} from "./lib/generation-options";
import {
  cancelGeneration,
  createConversation,
  createGeneration,
  getConversation,
  getConversationPricing,
  getChatContext,
  compactChatContext,
  getGenerationForRetry,
  getMe,
  checkCreativeResult,
  inspectCreativeReferences,
  isApiError,
  listModels,
  optimizePrompt,
  planCreativeBrief,
  preflightImageModels,
  updateConversation,
  uploadReferenceImage,
} from "./lib/api";
import { InpaintEditor, type InpaintSubmission } from "./InpaintEditor";
import { inpaintModelCandidates, inpaintSizeFor } from "./lib/inpaint-routing";
import { subscribeGeneration } from "./lib/sse";
import { writeActiveConversationId } from "./lib/active-conversation";
import {
  chatReferenceRequest,
  chatThumbnail,
  referenceRequest,
  useReferenceInput,
} from "./lib/reference-input";
import {
  agentTurnsSchema,
  reasoningEffortSchema,
  studioDraftSchema,
  useSessionDraft,
} from "./lib/use-session-draft";
import { cn } from "@/lib/utils";
import type { ImageQuality } from "@/lib/models/types";
import {
  AUTO_IMAGE_MODEL_ID,
  automaticImageModel,
  imageRouteCandidates,
  readStoredImagePreferences,
  updateStoredImagePreferences,
  type ImageRouteMode,
  type StoredImagePreferences,
} from "./lib/image-routing";
import {
  isActiveStatus,
  type CreateGenerationInput,
  type Conversation,
  type ConversationPricing,
  type CreativeQualityCheck,
  type Generation,
  type Me,
  type ModelInfo,
} from "./lib/types";

export interface StudioInitialRecipe {
  negativePrompt?: string;
  modelName?: string;
  aspectRatio?: string;
  resolution?: string;
  seed?: number;
}
const EMPTY_RECIPE: StudioInitialRecipe = {};

const chatPricingSchema = z
  .object({
    standardCredits: z.number().nonnegative(),
    reasoningCredits: z.number().nonnegative(),
    defaultModelId: z.string().min(1),
    models: z.array(
      z.object({
        id: z.string().min(1),
        displayName: z.string().min(1),
        family: z.enum(["Claude", "Gemini 4", "GPT"]).optional(),
        reasoningEfforts: z.array(reasoningEffortSchema),
        defaultReasoningEffort: reasoningEffortSchema.optional(),
        credits: z.number().nonnegative(),
        pricing: z
          .object({
            type: z.literal("per_million_tokens"),
            input: z.number().nonnegative(),
            output: z.number().nonnegative(),
            cacheRead: z.number().nonnegative(),
            cacheCreation: z.number().nonnegative(),
          })
          .optional(),
        multiplier: z.number().positive().optional(),
        supportsVision: z.boolean(),
        maxReferenceImages: z.number().int().nonnegative(),
        supportsWebSearch: z.boolean().optional(),
        supportsDurableTurns: z.boolean().optional(),
      }),
    ),
  })
  .refine((data) =>
    data.models.some((item) => item.id === data.defaultModelId),
  );

type AgentQualityTarget = {
  generationId: string;
  imageId: string;
};

type ImageFallbackPrompt = {
  requested: ModelInfo;
  suggested: ModelInfo;
  confirmed?: CreateGenerationInput;
};

function referenceInspectionErrorMessage(error: unknown) {
  const detail =
    error instanceof Error && error.message.trim()
      ? error.message
      : "暂时无法读取参考图";

  if (isApiError(error) && error.code === "VISION_UNAVAILABLE") {
    return `${detail}，Agent 已继续按文字整理。`;
  }

  return `参考图分析失败：${detail}。Agent 已继续按文字整理，重新发送可以重试。`;
}

function recipeSize(model: ModelInfo, recipe: StudioInitialRecipe) {
  if (!recipe.aspectRatio && !recipe.resolution) return undefined;
  const [w, h] = (recipe.aspectRatio ?? "").split(":").map(Number);
  return model.capabilities.sizes.find((size) => {
    const [width, height] = size.split("x").map(Number);
    if (!width || !height) return false;
    const resolution =
      Math.max(width, height) >= 3840
        ? "4K"
        : Math.max(width, height) >= 2048
          ? "2K"
          : "1K";
    return (
      (!w || !h || Math.abs(width / height - w / h) < 0.02) &&
      (!recipe.resolution || resolution === recipe.resolution)
    );
  });
}

export function StudioApp({
  initialThreadId = null,
  initialPrompt = null,
  initialReferenceKeys = [],
  initialRecipe = EMPTY_RECIPE,
  creativeEnabled = false,
}: {
  initialThreadId?: string | null;
  initialPrompt?: string | null;
  initialReferenceKeys?: string[];
  initialRecipe?: StudioInitialRecipe;
  creativeEnabled?: boolean;
  initialMode?: "agent";
}) {
  const { toast } = useToast();
  const { refreshThreads, setStudioNavigation, closeMobile } =
    useWorkspaceNavigation();
  const [me, setMe] = useState<Me | null>(null);
  const userId = me?.id;
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [modelId, setModelId] = useState<string | null>(null);
  const [imageRouteMode, setImageRouteMode] = useState<ImageRouteMode>("auto");
  const [imageRoutingOpen, setImageRoutingOpen] = useState(false);
  const [imageFallbackPrompt, setImageFallbackPrompt] =
    useState<ImageFallbackPrompt | null>(null);
  const [imageRoutingContinuation, setImageRoutingContinuation] = useState<{
    confirmed?: CreateGenerationInput;
  } | null>(null);
  const [imageSettingsConfigured, setImageSettingsConfigured] = useState(false);
  const [imageRoutingChecking, setImageRoutingChecking] = useState(false);
  const [rememberedImagePreferences, setRememberedImagePreferences] =
    useState<StoredImagePreferences | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(initialThreadId);
  // 对谈 / 倾听 / 详答 — remembered per conversation.
  const [conversationMode, setConversationMode] = useConversationMode(activeId);
  // Xiie's personality in 对谈 / 倾听 — remembered per conversation too.
  const [talkPersona, setTalkPersona] = useTalkPersona(activeId);
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [artifactPreview, setArtifactPreview] = useState<
    { kind: "html"; source: string } | { kind: "deck"; deckId: string } | null
  >(null);
  const conversationRef = useRef(conversation);
  conversationRef.current = conversation;
  const [threadLoading, setThreadLoading] = useState(Boolean(initialThreadId));
  const [threadError, setThreadError] = useState<string | null>(null);
  const [generations, setGenerations] = useState<Record<string, Generation>>(
    {},
  );
  const [prompt, setPrompt] = useState(initialPrompt ?? "");
  const [mode, setMode] = useState<"image" | "chat" | "agent">("chat");
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const [creative, setCreative] = useState<CreativeDraft>(EMPTY_CREATIVE_DRAFT);
  const [agentTurns, setAgentTurns] = useState<AgentTurn[]>([]);
  const [activeQuestion, setActiveQuestion] = useState<string | null>(null);
  const [planning, setPlanning] = useState(false);
  const [pendingAgentInstruction, setPendingAgentInstruction] = useState<
    string | null
  >(null);
  const [agentToolStatus, setAgentToolStatus] = useState<string | null>(null);
  const [agentQuality, setAgentQuality] = useState<CreativeQualityCheck | null>(
    null,
  );
  const [agentQualityTarget, setAgentQualityTarget] =
    useState<AgentQualityTarget | null>(null);
  const [agentQualityChecking, setAgentQualityChecking] = useState(false);
  const [agentQualityError, setAgentQualityError] = useState<string | null>(
    null,
  );
  const [quotingCreative, setQuotingCreative] = useState(false);
  const [chatPricing, setChatPricing] = useState<ConversationPricing | null>(
    null,
  );
  const [chatModelError, setChatModelError] = useState<string | null>(null);
  const [chatModelId, setChatModelId] = useState<string | null>(null);
  const [chatReasoningEffort, setChatReasoningEffort] =
    useState<ReasoningEffort>();
  const [chatContextBudget, setChatContextBudget] = useState(
    OPUS_CONTEXT_BUDGET_MIN,
  );
  const [chatContext, setChatContext] = useState<ChatContextStatus | null>(
    null,
  );
  const [chatContextLoading, setChatContextLoading] = useState(false);
  const [chatContextError, setChatContextError] = useState<string | null>(null);
  const [chatCompacting, setChatCompacting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [optimizing, setOptimizing] = useState(false);
  const [pending, setPending] = useState<SubmittedChatMessage | null>(null);
  const [streaming, setStreaming] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<LightboxState | null>(null);
  const [inpaintTarget, setInpaintTarget] = useState<{
    id: string;
    url: string;
  } | null>(null);
  const [inpaintBusy, setInpaintBusy] = useState(false);
  const [inpaintError, setInpaintError] = useState<string | null>(null);
  const [focusVersion, setFocusVersion] = useState(0);
  const [rename, setRename] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [usePrevious, setUsePrevious] = useState(true);

  useEffect(() => {
    setArtifactPreview(null);
  }, [activeId]);
  const [params, setParams] = useState<DockParams>({
    n: 1,
    negativePrompt: initialRecipe.negativePrompt,
    seed: initialRecipe.seed,
    referenceImages: [...new Set(initialReferenceKeys)]
      .slice(0, 16)
      .map((key) => ({
        kind: "upload",
        key,
        previewUrl: "/api/upload?key=" + encodeURIComponent(key),
      })),
  });
  const streams = useRef(new Map<string, () => void>());
  const {
    isNativeApp,
    draftStorage,
    setDraftStorage,
    tipVisible: storageTipVisible,
    dismissTip: dismissStorageTip,
    switchingStorage,
    scheduleSnapshot,
    changeStorage,
  } = useLocalConversationSync({ conversation, busy });
  const activeRef = useRef(activeId);
  activeRef.current = activeId;
  const mounted = useRef(true);
  const sendLock = useRef(false);
  const loadVersion = useRef(0);
  const chatAbort = useRef<AbortController | null>(null);
  const managedChatTurn = useRef<ChatTurnView | null>(null);
  const recoveryRequested = useRef(false);
  const recoveryAction = useRef<() => void>(() => undefined);
  const flushDeferredRecovery = useCallback(() => {
    if (!recoveryRequested.current) return;
    recoveryRequested.current = false;
    queueMicrotask(() => recoveryAction.current());
  }, []);
  const [managedTurnId, setManagedTurnId] = useState<string | null>(null);
  const [chatRecoverable, setChatRecoverable] = useState(false);
  // 服务端已不可访问（工作副本过期）时，用手机本地快照只读展示。
  const [localSnapshot, setLocalSnapshot] =
    useState<LocalConversationRecord | null>(null);
  const [chatConnection, setChatConnection] = useState<
    "connected" | "reconnecting" | "disconnected"
  >("connected");
  const agentGenerationIds = useRef(new Set<string>());
  const agentTerminalGenerationIds = useRef(new Set<string>());
  const referenceInsightCache = useRef(new Map<string, string>());
  const creativeBriefRef = useRef(creative.brief);
  creativeBriefRef.current = creative.brief;
  const appliedImagePreferencesUser = useRef<string | null>(null);
  const recipe = useRef(initialRecipe);
  const externalDraft = useRef(
    initialPrompt !== null || initialReferenceKeys.length > 0,
  );
  const model =
    (imageRouteMode === "auto"
      ? (models.find((item) => item.id === modelId && item.available) ??
        automaticImageModel(models))
      : models.find((item) => item.id === modelId)) ??
    models.find((item) => item.available) ??
    models[0] ??
    null;
  const imageCommand = parseImageCommand(prompt);
  useEffect(() => {
    if (!model) return;
    setParams((current) => {
      const { size, outputFormat } = resolveGenerationOptions(model, current);
      const quality = model.capabilities.qualities?.includes(
        (current.quality ?? "") as ImageQuality,
      )
        ? current.quality
        : model.defaults.quality;
      return current.size === size &&
        current.outputFormat === outputFormat &&
        current.quality === quality
        ? current
        : { ...current, size, outputFormat, quality };
    });
  }, [model, params.size, params.outputFormat]);
  const chatModel =
    chatPricing?.models.find((item) => item.id === chatModelId) ??
    chatPricing?.models.find(
      (item) => item.id === chatPricing.defaultModelId,
    ) ??
    null;
  const reasoningEffort =
    chatModel?.id === chatModelId &&
    chatReasoningEffort &&
    chatModel.reasoningEfforts.includes(chatReasoningEffort)
      ? chatReasoningEffort
      : chatModel?.defaultReasoningEffort &&
          chatModel.reasoningEfforts.includes(chatModel.defaultReasoningEffort)
        ? chatModel.defaultReasoningEffort
        : chatModel?.reasoningEfforts[0];
  useEffect(() => {
    const options = contextBudgetOptionsForModel(chatModel?.id);
    if (!options.length) return;
    setChatContextBudget((current) =>
      options.includes(current) ? current : options[0],
    );
  }, [chatModel?.id]);
  // The shared reference hook expects ModelInfo; chat capabilities never come from image models.
  const inputModel: ModelInfo | null =
    mode === "chat" && !imageCommand
      ? chatModel
        ? {
            id: "chat:" + chatModel.id,
            displayName: chatModel.displayName,
            vendor: "",
            protocol: "",
            available: true,
            defaults: {
              size: "auto",
              responseFormat: "",
              outputFormat: "",
              background: "",
            },
            capabilities: {
              sizes: [],
              responseFormats: [],
              resolutions: [],
              supportsReferenceImage: chatModel.supportsVision,
              maxReferenceImages: chatModel.maxReferenceImages,
              supportsNegativePrompt: false,
              supportsSeed: false,
              maxN: 1,
              outputFormats: [],
              backgrounds: [],
              supportsOutputCompression: false,
            },
          }
        : null
      : model;
  const references = useReferenceInput({
    model: inputModel,
    references: params.referenceImages,
    onChange: (referenceImages) =>
      setParams((current) => ({ ...current, referenceImages })),
  });

  const runAgentQualityCheck = useCallback(
    async (target: AgentQualityTarget, brief: CreativeDraft["brief"]) => {
      if (!mounted.current) return;
      setAgentQualityChecking(true);
      setAgentQualityError(null);
      try {
        const result = await checkCreativeResult({
          ...target,
          brief,
        });
        if (mounted.current) setAgentQuality(result);
      } catch (error) {
        if (mounted.current) {
          setAgentQualityError(
            error instanceof Error
              ? error.message
              : "自动质量检查暂时失败，可以稍后重试",
          );
        }
      } finally {
        if (mounted.current) setAgentQualityChecking(false);
      }
    },
    [],
  );

  const handleAgentGenerationUpdate = useCallback(
    (generation: Generation) => {
      if (
        !agentGenerationIds.current.has(generation.id) ||
        isActiveStatus(generation.status) ||
        agentTerminalGenerationIds.current.has(generation.id)
      ) {
        return;
      }
      agentTerminalGenerationIds.current.add(generation.id);

      if (generation.status !== "SUCCEEDED") {
        setAgentTurns((current) => [
          ...current,
          {
            id: `agent-result-${generation.id}`,
            role: "assistant",
            content: `这次生成${generation.status === "CANCELED" ? "已取消" : "未完成"}，我没有替换当前基图。你可以调整要求后重新确认。`,
          },
        ]);
        return;
      }

      const image = generation.images[0];
      if (!image) {
        setAgentTurns((current) => [
          ...current,
          {
            id: `agent-result-${generation.id}`,
            role: "assistant",
            content: "生成任务已完成，但结果图片还在读取中，请稍后查看。",
          },
        ]);
        return;
      }

      const target = { generationId: generation.id, imageId: image.id };
      setCreative((current) => ({
        ...current,
        operationId: null,
        baseReference: { kind: "source", key: image.id },
      }));
      setAgentQuality(null);
      setAgentQualityTarget(target);
      setAgentQualityError(null);
      setAgentTurns((current) => [
        ...current,
        {
          id: `agent-result-${generation.id}`,
          role: "assistant",
          content:
            "图片已生成，我已经把它接回当前创作流程，并设为下一轮的基图。你可以继续说要改哪里；我正在自动检查它是否符合当前方案。",
        },
      ]);
      void runAgentQualityCheck(target, creativeBriefRef.current);
    },
    [runAgentQualityCheck],
  );

  useSessionDraft(
    me ? "chugao.dialogue-draft.v1." + me.id + "." + (activeId ?? "new") : null,
    {
      prompt,
      modelId,
      imageRouteMode,
      params,
      mode,
      activeQuestion,
      chatModelId: chatModel?.id ?? chatModelId,
      chatReasoningEffort: chatModel ? reasoningEffort : chatReasoningEffort,
      chatContextBudgetTokens: chatContextBudget,
    },
    studioDraftSchema,
    (saved) => {
      if (sendLock.current) return;
      setPrompt(saved?.prompt ?? "");
      setParams(
        (current) => saved?.params ?? { ...current, referenceImages: [] },
      );
      setImageRouteMode(saved?.imageRouteMode ?? "auto");
      if (saved?.modelId) setModelId(saved.modelId);
      setChatModelId(saved?.chatModelId ?? null);
      setChatReasoningEffort(saved?.chatReasoningEffort);
      setChatContextBudget(
        saved?.chatContextBudgetTokens ?? OPUS_CONTEXT_BUDGET_MIN,
      );
      setActiveQuestion(saved?.activeQuestion ?? null);
      setMode("chat");
    },
    externalDraft.current,
  );
  useSessionDraft(
    me ? "chugao.creative-draft.v1." + me.id + "." + (activeId ?? "new") : null,
    creative,
    creativeDraftSchema,
    (saved) => {
      if (!sendLock.current) setCreative(saved ?? EMPTY_CREATIVE_DRAFT);
    },
  );
  useSessionDraft(
    me ? "chugao.agent-turns.v1." + me.id + "." + (activeId ?? "new") : null,
    agentTurns,
    agentTurnsSchema,
    (saved) => {
      if (!sendLock.current) setAgentTurns(saved ?? []);
    },
  );

  const refreshMe = useCallback(() => {
    void getMe()
      .then((data) => {
        if (mounted.current) setMe(data);
      })
      .catch(() => undefined);
  }, []);
  const loadModels = useCallback(async () => {
    try {
      const data = await listModels();
      if (!mounted.current) return;
      setModels(data);
      if (!data.length) {
        setModelError("暂无可用模型");
        return;
      }
      setModelError(null);
      const preferred =
        data.find(
          (item) =>
            item.available && item.displayName === recipe.current.modelName,
        ) ??
        automaticImageModel(data) ??
        data[0];
      setModelId((current) =>
        data.some((item) => item.id === current) ? current : preferred.id,
      );
      const size = recipeSize(preferred, recipe.current);
      if (size)
        setParams((current) => ({ ...current, size: current.size ?? size }));
    } catch {
      if (mounted.current) setModelError("模型加载失败，请重试");
    }
  }, []);
  const loadChatModels = useCallback(async () => {
    setChatPricing(null);
    setChatModelError(null);
    try {
      const data = chatPricingSchema.parse(await getConversationPricing());
      if (mounted.current) setChatPricing(data);
    } catch {
      if (mounted.current)
        setChatModelError("聊天模型加载失败，暂不能发送，请重试");
    }
  }, []);
  useEffect(() => {
    if (
      !userId ||
      !models.length ||
      appliedImagePreferencesUser.current === userId
    )
      return;
    const stored = readStoredImagePreferences(userId);
    appliedImagePreferencesUser.current = userId;
    setRememberedImagePreferences(stored);
    if (stored?.modelId === AUTO_IMAGE_MODEL_ID) {
      setImageRouteMode("auto");
      const automatic = automaticImageModel(models);
      if (automatic) setModelId(automatic.id);
    } else if (
      stored?.modelId &&
      models.some((item) => item.id === stored.modelId)
    ) {
      setImageRouteMode("fixed");
      setModelId(stored.modelId);
    }
    if (stored?.quality) {
      const selected =
        (stored.modelId && stored.modelId !== AUTO_IMAGE_MODEL_ID
          ? models.find((item) => item.id === stored.modelId)
          : automaticImageModel(models)) ?? automaticImageModel(models);
      if (
        selected?.capabilities.qualities?.includes(
          stored.quality as ImageQuality,
        )
      )
        setParams((current) => ({ ...current, quality: stored.quality }));
    }
  }, [models, userId]);
  useEffect(() => {
    setChatContext(null);
    setChatContextError(null);
    if (
      mode !== "chat" ||
      !activeId ||
      conversation?.id !== activeId ||
      !chatModel?.id
    ) {
      setChatContextLoading(false);
      return;
    }
    let current = true;
    setChatContextLoading(true);
    getChatContext(
      activeId,
      chatModel.id,
      supportsAdjustableChatContext(chatModel.id)
        ? chatContextBudget
        : undefined,
    )
      .then((data) => {
        if (current) setChatContext(data);
      })
      .catch(() => {
        if (current) setChatContextError("上下文状态暂时不可用");
      })
      .finally(() => {
        if (current) setChatContextLoading(false);
      });
    return () => {
      current = false;
    };
  }, [
    activeId,
    mode,
    conversation?.id,
    conversation?.messages.length,
    chatModel?.id,
    chatContextBudget,
  ]);
  const track = useCallback(
    (id: string) => {
      if (streams.current.has(id)) return;
      const close = subscribeGeneration(id, {
        onUpdate: (generation) => {
          if (!mounted.current) return;
          setGenerations((current) => ({ ...current, [id]: generation }));
          handleAgentGenerationUpdate(generation);
          if (!isActiveStatus(generation.status)) {
            refreshMe();
            void refreshThreads();
          }
        },
        onError: (_code, message) => {
          if (mounted.current)
            toast({
              title: "任务进度更新中断",
              description: message,
              variant: "danger",
            });
        },
        onClose: () => {
          streams.current.delete(id);
        },
      });
      streams.current.set(id, close);
    },
    [handleAgentGenerationUpdate, refreshMe, refreshThreads, toast],
  );

  const loadThread = useCallback(
    async (id: string) => {
      chatAbort.current?.abort();
      chatAbort.current = null;
      managedChatTurn.current = null;
      recoveryRequested.current = false;
      setManagedTurnId(null);
      setChatRecoverable(false);
      setChatConnection("connected");
      sendLock.current = false;
      setBusy(false);
      setInterrupting(false);
      setSupersededTurns([]);
      setStreaming(null);
      setPending(null);
      setStatus(null);
      const version = ++loadVersion.current;
      setActiveId(id);
      activeRef.current = id;
      setConversation(null);
      setLocalSnapshot(null);
      setAgentTurns([]);
      setActiveQuestion(null);
      setAgentQuality(null);
      setAgentQualityTarget(null);
      setAgentQualityError(null);
      setAgentQualityChecking(false);
      setImageSettingsConfigured(true);
      setImageRoutingOpen(false);
      setImageFallbackPrompt(null);
      setImageRoutingContinuation(null);
      agentGenerationIds.current.clear();
      agentTerminalGenerationIds.current.clear();
      setThreadLoading(true);
      setThreadError(null);
      setSendError(null);
      setUsePrevious(true);
      try {
        const data = await getConversation(id);
        if (!mounted.current || version !== loadVersion.current) return;
        setConversation(data);
        setLocalSnapshot(null);
        const items = data.messages
          .map((message) => messageGeneration(message, id))
          .filter((item): item is Generation => Boolean(item));
        setGenerations((current) => ({
          ...current,
          ...Object.fromEntries(items.map((item) => [item.id, item])),
        }));
        items
          .filter((item) => isActiveStatus(item.status))
          .forEach((item) => track(item.id));
      } catch (error) {
        // 服务端工作副本可能已被保留策略清理：退回手机本地快照只读查看。
        const record =
          isApiError(error) && error.status === 404
            ? await loadConversationSnapshot(id)
            : null;
        if (!mounted.current || version !== loadVersion.current) return;
        if (record) {
          setConversation(null);
          setLocalSnapshot(record);
        } else {
          setThreadError("这段对话暂时无法加载");
        }
      } finally {
        if (mounted.current && version === loadVersion.current)
          setThreadLoading(false);
      }
    },
    [track],
  );

  const consumeChatDraft = useCallback((message: SubmittedChatMessage) => {
    // The box stays editable while a reply streams, so the user may already
    // have kept typing after what was sent: drop only the sent part.
    setPrompt((value) =>
      value.trim() === message.content
        ? ""
        : value.trimStart().startsWith(message.content)
          ? value.trimStart().slice(message.content.length).trimStart()
          : value,
    );
    const sent = (message.chatReferences ?? []).map(chatThumbnail);
    if (sent.length)
      setParams((value) => ({
        ...value,
        referenceImages: value.referenceImages.filter(
          (item) =>
            !sent.some((ref) => ref.kind === item.kind && ref.key === item.key),
        ),
      }));
    // Recipe links seed a draft only once; a reload must not reattach it.
    const url = new URL(window.location.href);
    if (url.searchParams.has("reference") || url.searchParams.has("prompt")) {
      url.searchParams.delete("reference");
      url.searchParams.delete("prompt");
      window.history.replaceState(window.history.state, "", url);
    }
  }, []);

  const resumeChatTurn = useCallback(
    async (turn: ChatTurnView, userMessage?: SubmittedChatMessage) => {
      if (
        sendLock.current ||
        !mounted.current ||
        activeRef.current !== turn.conversationId
      )
        return;
      sendLock.current = true;
      const version = loadVersion.current;
      const controller = new AbortController();
      chatAbort.current = controller;
      managedChatTurn.current = turn;
      setManagedTurnId(turn.id);
      setMode("chat");
      setBusy(true);
      setStreaming("");
      setPending(null);
      setChatRecoverable(false);
      setSendError(null);
      setConversation((value) => mergeChatTurn(value, turn, userMessage));
      const current = () =>
        mounted.current &&
        version === loadVersion.current &&
        activeRef.current === turn.conversationId;
      try {
        await followChatTurn(
          turn,
          {
            onTurn: (value) => {
              if (current()) {
                const changedAttempt =
                  managedChatTurn.current?.attemptId !== value.attemptId;
                managedChatTurn.current = value;
                setManagedTurnId(value.id);
                setConversation((previous) =>
                  mergeChatTurn(previous, value, userMessage),
                );
                if (changedAttempt)
                  void getConversation(value.conversationId)
                    .then((history) => {
                      if (current() && managedChatTurn.current)
                        setConversation(
                          mergeChatTurn(
                            history,
                            managedChatTurn.current,
                            userMessage,
                          ),
                        );
                    })
                    .catch(() => undefined);
              }
            },
            onDelta: () => undefined,
            onConnection: (value) => {
              if (current()) {
                setChatConnection(value);
                if (value === "disconnected") setChatRecoverable(true);
              }
            },
            onStatus: (value) => {
              if (current()) setStatus(value);
            },
            onContext: (value) => {
              if (current()) setChatContext(value);
            },
            onGeneration: (generationId) => {
              if (!current()) return;
              track(generationId);
              refreshMe();
            },
            onBilling: () => refreshMe(),
            onDone: () => undefined,
            onError: (value) => {
              if (current()) setSendError(value);
            },
          },
          controller.signal,
        );
        if (current()) {
          const history = await getConversation(turn.conversationId);
          if (current())
            setConversation(
              mergeChatTurn(
                history,
                managedChatTurn.current ?? turn,
                userMessage,
              ),
            );
        }
        refreshMe();
        void refreshThreads();
      } catch (error) {
        if (current()) {
          const cleared = isApiError(error) && error.code === "CONTENT_CLEARED";
          setChatRecoverable(!cleared);
          if (cleared) {
            managedChatTurn.current = null;
            setManagedTurnId(null);
            try {
              if (userId)
                clearChatReceipt(userId, turn.conversationId, {
                  turnId: turn.id,
                });
            } catch {
              /* Keep the receipt if storage is unavailable. */
            }
            void getConversation(turn.conversationId)
              .then((history) => {
                if (current()) setConversation(history);
              })
              .catch(() => undefined);
          }
          setSendError(
            error instanceof Error
              ? error.message
              : "任务恢复失败，服务端结果已保留",
          );
        }
      } finally {
        if (chatAbort.current === controller) {
          chatAbort.current = null;
          sendLock.current = false;
          if (current()) {
            setBusy(false);
            setStreaming(null);
            setStatus(null);
            flushDeferredRecovery();
          }
        }
      }
    },
    [refreshMe, refreshThreads, userId, flushDeferredRecovery, track],
  );

  const durableChatEnabled = Boolean(chatPricing?.models.length);
  const recoverChat = useCallback(async () => {
    const id = activeRef.current;
    if (!id || !userId || sendLock.current) return;
    let receipt;
    try {
      receipt = readChatReceipt(userId, id);
    } catch (error) {
      if (modeRef.current === "chat") {
        setChatRecoverable(true);
        setSendError(
          error instanceof Error ? error.message : "无法读取发送凭据",
        );
      }
      return;
    }
    if (
      modeRef.current !== "chat" &&
      !receipt &&
      !conversationRef.current?.messages.some((message) => message.chatTurnId)
    )
      return;
    sendLock.current = true;
    const version = loadVersion.current;
    const current = () =>
      mounted.current &&
      activeRef.current === id &&
      loadVersion.current === version;
    setBusy(true);
    setSendError(null);
    try {
      const pendingInput =
        receipt?.pending?.kind === "create" ? receipt.pending.input : undefined;
      const userMessage = pendingInput
        ? {
            content: pendingInput.content,
            chatReferences: normalizeChatReferences(pendingInput),
          }
        : undefined;
      let turn = receipt?.pending
        ? await resolveChatSubmission(userId, id)
        : null;
      if (turn && userMessage && current()) {
        consumeChatDraft(userMessage);
        const accepted = turn;
        setConversation((value) => mergeChatTurn(value, accepted, userMessage));
      }
      if (!turn) turn = await getActiveChatTurn(id);
      // A fresh history read closes the history/active=null completion race.
      const history = await getConversation(id);
      const knownId =
        history.messages.filter((message) => message.chatTurnId).at(-1)
          ?.chatTurnId ?? receipt?.turnId;
      if (!turn && knownId) turn = await getChatTurnSnapshot(knownId);
      if (!current()) return;
      setConversation(history);
      setChatRecoverable(false);
      sendLock.current = false;
      if (turn) await resumeChatTurn(turn, userMessage);
    } catch (error) {
      if (current()) {
        const cleared = isApiError(error) && error.code === "CONTENT_CLEARED";
        setChatRecoverable(!cleared);
        if (cleared) {
          try {
            clearChatReceipt(userId, id, { turnId: receipt?.turnId });
          } catch {
            /* Storage can be unavailable. */
          }
          managedChatTurn.current = null;
          setManagedTurnId(null);
        }
        setSendError(
          error instanceof Error
            ? error.message
            : "回复恢复失败，发送凭据已保留",
        );
      }
    } finally {
      if (current() && !chatAbort.current) {
        sendLock.current = false;
        setBusy(false);
        flushDeferredRecovery();
      }
    }
  }, [userId, resumeChatTurn, flushDeferredRecovery, consumeChatDraft]);
  useEffect(() => {
    recoveryAction.current = () => void recoverChat();
  }, [recoverChat]);
  useEffect(() => {
    if (
      !activeId ||
      conversation?.id !== activeId ||
      !durableChatEnabled ||
      !userId ||
      sendLock.current
    )
      return;
    void recoverChat();
  }, [
    activeId,
    conversation?.id,
    mode,
    durableChatEnabled,
    userId,
    recoverChat,
  ]);

  useEffect(() => {
    if (!activeId || !userId || !durableChatEnabled) return;
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      if (chatAbort.current || (sendLock.current && modeRef.current === "chat"))
        recoveryRequested.current = true;
      else void recoverChat();
    };
    const storage = (event: StorageEvent) => {
      if (event.key === chatReceiptKey(userId, activeId)) refresh();
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("storage", storage);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("storage", storage);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [activeId, userId, durableChatEnabled, recoverChat]);

  const retryChatTurn = async (
    id: string,
    expectedPreviousAttemptId: string,
  ) => {
    if (sendLock.current || !me || !activeId) return;
    const conversationId = activeId;
    const version = loadVersion.current;
    const current = () =>
      mounted.current &&
      activeRef.current === conversationId &&
      version === loadVersion.current;
    sendLock.current = true;
    setBusy(true);
    setSendError(null);
    try {
      prepareChatSubmission(me.id, activeId, () => ({
        kind: "retry",
        turnId: id,
        clientRequestId: crypto.randomUUID(),
        expectedPreviousAttemptId,
      }));
      const turn = await resolveChatSubmission(me.id, activeId);
      if (!current()) return;
      sendLock.current = false;
      if (turn) await resumeChatTurn(turn);
    } catch (error) {
      if (current()) {
        setChatRecoverable(
          !(isApiError(error) && error.code === "CONTENT_CLEARED"),
        );
        setSendError(error instanceof Error ? error.message : "重试失败");
      }
    } finally {
      if (current() && !chatAbort.current) {
        sendLock.current = false;
        setBusy(false);
      }
    }
  };

  useEffect(() => {
    mounted.current = true;
    refreshMe();
    void loadModels();
    void loadChatModels();
    const tracked = streams.current;
    return () => {
      mounted.current = false;
      chatAbort.current?.abort();
      loadVersion.current += 1;
      for (const close of tracked.values()) close();
      tracked.clear();
    };
  }, [loadModels, loadChatModels, refreshMe]);
  useEffect(() => {
    if (initialThreadId) void loadThread(initialThreadId);
  }, [initialThreadId, loadThread]);
  useEffect(() => {
    try {
      writeActiveConversationId(activeId);
    } catch {
      /* Storage is optional. */
    }
    const url = new URL(window.location.href);
    if (activeId) url.searchParams.set("thread", activeId);
    else url.searchParams.delete("thread");
    window.history.replaceState(window.history.state, "", url);
  }, [activeId]);

  // 对谈 / 倾听: a reply in flight must not freeze the page. Switching threads
  // or starting a new one already aborts the client stream cleanly.
  const talkReplyOnly =
    busy && mode === "chat" && conversationMode !== "detail";
  const locked =
    (busy && !talkReplyOnly) ||
    imageRoutingChecking ||
    chatCompacting ||
    planning ||
    quotingCreative ||
    references.uploading > 0 ||
    optimizing ||
    renaming ||
    archiving ||
    restoring;
  const selectThread = useCallback(
    (id: string) => {
      if (locked) return;
      externalDraft.current = false;
      closeMobile();
      void loadThread(id);
    },
    [locked, closeMobile, loadThread],
  );
  const resetImageSettingsForNewConversation = useCallback(() => {
    const rememberedModelId = rememberedImagePreferences?.modelId;
    const rememberedModel =
      rememberedModelId && rememberedModelId !== AUTO_IMAGE_MODEL_ID
        ? models.find((item) => item.id === rememberedModelId && item.available)
        : null;
    const nextRouteMode: ImageRouteMode =
      rememberedModelId && rememberedModelId !== AUTO_IMAGE_MODEL_ID
        ? "fixed"
        : "auto";
    const nextModel = rememberedModel ?? automaticImageModel(models);
    setImageRouteMode(nextRouteMode);
    if (nextModel) setModelId(nextModel.id);
    setParams((current) => ({
      ...current,
      quality:
        rememberedImagePreferences?.quality &&
        nextModel?.capabilities.qualities?.includes(
          rememberedImagePreferences.quality as ImageQuality,
        )
          ? rememberedImagePreferences.quality
          : undefined,
      referenceImages: [],
    }));
  }, [models, rememberedImagePreferences]);
  const newConversation = useCallback(() => {
    if (locked) return;
    externalDraft.current = false;
    loadVersion.current += 1;
    chatAbort.current?.abort();
    chatAbort.current = null;
    managedChatTurn.current = null;
    recoveryRequested.current = false;
    setManagedTurnId(null);
    setChatRecoverable(false);
    setChatConnection("connected");
    setInterrupting(false);
    setSupersededTurns([]);
    setActiveId(null);
    activeRef.current = null;
    setConversation(null);
    setLocalSnapshot(null);
    setDraftStorage("local");
    setArtifactPreview(null);
    setThreadLoading(false);
    setThreadError(null);
    setSendError(null);
    setPrompt("");
    setCreative(EMPTY_CREATIVE_DRAFT);
    setAgentTurns([]);
    setActiveQuestion(null);
    setAgentQuality(null);
    setAgentQualityTarget(null);
    setAgentQualityError(null);
    setAgentQualityChecking(false);
    agentGenerationIds.current.clear();
    agentTerminalGenerationIds.current.clear();
    setPendingAgentInstruction(null);
    resetImageSettingsForNewConversation();
    setImageSettingsConfigured(false);
    setImageFallbackPrompt(null);
    setImageRoutingContinuation(null);
    setImageRoutingOpen(false);
    setUsePrevious(true);
    closeMobile();
    setFocusVersion((value) => value + 1);
    const url = new URL(window.location.href);
    for (const key of [
      "prompt",
      "negativePrompt",
      "reference",
      "modelName",
      "aspectRatio",
      "resolution",
      "seed",
    ])
      url.searchParams.delete(key);
    window.history.replaceState(window.history.state, "", url);
  }, [
    closeMobile,
    locked,
    resetImageSettingsForNewConversation,
    setDraftStorage,
  ]);
  useEffect(() => {
    setStudioNavigation({
      activeId,
      disabled: locked,
      onSelect: selectThread,
      onNew: newConversation,
    });
    return () => setStudioNavigation(null);
  }, [activeId, locked, selectThread, newConversation, setStudioNavigation]);
  // 原生 app.resume：回到前台时刷新当前对话（不影响进行中的任务）。
  useNativeResumeEvent(() => {
    if (sendLock.current || !activeRef.current) return;
    void loadThread(activeRef.current);
  });
  const messages = conversation?.messages ?? [];
  // Chat consumes the previous result once. Image generation can keep editing it.
  const lastChatInput =
    mode === "chat" && !imageCommand
      ? messages.findLastIndex(
          (message) => message.role === "user" && Boolean(message.chatTurnId),
        )
      : -1;
  const latestImage = messages
    .slice(lastChatInput + 1)
    .reverse()
    .map((message) =>
      message.generationId && message.role === "assistant"
        ? (generations[message.generationId] ??
          messageGeneration(message, conversation!.id))
        : null,
    )
    .find((item) => item?.status === "SUCCEEDED" && item.images.length)
    ?.images[0];
  const autoReference: ReferenceItem | null =
    usePrevious &&
    !params.referenceImages.length &&
    latestImage &&
    inputModel?.capabilities.supportsReferenceImage &&
    inputModel.capabilities.maxReferenceImages > 0
      ? {
          kind: "source",
          key: latestImage.id,
          previewUrl: latestImage.thumbnailUrl || latestImage.url,
        }
      : null;
  const effectiveReferences = autoReference
    ? [autoReference]
    : params.referenceImages;

  const creativeReferences = [
    ...new Map(
      [
        ...params.referenceImages,
        ...(conversation?.messages ?? []).flatMap((message) => {
          const generation = message.generationId
            ? (generations[message.generationId] ??
              messageGeneration(message, conversation!.id))
            : null;
          return generation?.status === "SUCCEEDED"
            ? generation.images.map((image) => ({
                kind: "source" as const,
                key: image.id,
                previewUrl: image.thumbnailUrl || image.url,
              }))
            : [];
        }),
      ].map((reference) => [`${reference.kind}:${reference.key}`, reference]),
    ).values(),
  ];
  const activeGeneration = (conversation?.messages ?? []).some(
    (message) =>
      message.generationId &&
      isActiveStatus(
        generations[message.generationId]?.status ??
          message.generationStatus ??
          "SUCCEEDED",
      ),
  );
  const agentGeneration =
    Object.values(generations)
      .filter((generation) => agentGenerationIds.current.has(generation.id))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .at(-1) ?? null;
  const chatUnavailableReason = !chatModel
    ? (chatModelError ?? "正在加载聊天模型，暂不能发送")
    : effectiveReferences.length && !chatModel.supportsVision
      ? "当前聊天模型不支持参考图，请移除参考图或切换模型"
      : effectiveReferences.length > chatModel.maxReferenceImages
        ? `当前聊天模型最多使用 ${chatModel.maxReferenceImages} 张参考图，请移除多余参考图`
        : null;
  const disabledReason = chatRecoverable
    ? "请先恢复上次提交的结果"
    : chatCompacting
      ? "正在压缩上下文"
      : threadLoading
        ? "正在加载对话"
        : threadError
          ? "请先重新加载对话"
          : optimizing
            ? "正在优化提示词"
            : references.uploading
              ? "参考图上传中"
              : imageCommand && !imageCommand.prompt.trim()
                ? "请在 /生图 后输入提示词"
                : imageCommand && !model?.available
                  ? (modelError ?? "模型暂不可用")
                  : imageCommand && activeGeneration
                    ? "请等待当前图片生成完成"
                    : mode === "chat" && !imageCommand && chatUnavailableReason
                      ? chatUnavailableReason
                      : !prompt.trim()
                        ? "请输入内容"
                        : null;

  // Quick replies bypass the draft and attachments, so only conversation-level blockers apply.
  const quickReplyDisabledReason = chatRecoverable
    ? "请先恢复上次提交的结果"
    : chatCompacting
      ? "正在压缩上下文"
      : threadLoading
        ? "正在加载对话"
        : threadError
          ? "请先重新加载对话"
          : !chatModel
            ? (chatModelError ?? "正在加载聊天模型，暂不能发送")
            : null;

  const creativeDisabledReason =
    threadLoading || threadError
      ? "请先加载对话"
      : !model?.available
        ? (modelError ?? "模型暂不可用")
        : activeGeneration
          ? "请等待当前图片生成完成"
          : references.uploading
            ? "参考图上传中"
            : creative.baseReference &&
                !model.capabilities.supportsReferenceImage
              ? "当前模型不支持基图"
              : null;

  const plan = async () => {
    if (
      !prompt.trim() ||
      locked ||
      sendLock.current ||
      threadLoading ||
      threadError
    )
      return;
    sendLock.current = true;
    const revision = loadVersion.current;
    const answer = prompt.trim();
    const instruction = activeQuestion
      ? `正在回答的问题：${activeQuestion}\n用户回答：${answer}`
      : answer;
    const mentionsExistingImage =
      /(上一张|刚才|这张|当前图|原图|基图|参考图|在图上|图中|保留原)/.test(
        answer,
      );
    const implicitBaseReference =
      creative.baseReference ??
      (mentionsExistingImage
        ? (params.referenceImages[0] ?? autoReference)
        : null);
    const inspectionReference = implicitBaseReference
      ? (creativeReferences.find(
          (reference) =>
            reference.kind === implicitBaseReference.kind &&
            reference.key === implicitBaseReference.key,
        ) ?? null)
      : null;
    setPlanning(true);
    setPendingAgentInstruction(answer);
    setSendError(null);
    setAgentToolStatus(null);
    try {
      let referenceSummary = "";
      if (inspectionReference) {
        const cacheKey = `${inspectionReference.kind}:${inspectionReference.key}`;
        referenceSummary = referenceInsightCache.current.get(cacheKey) ?? "";
        if (!referenceSummary) {
          setAgentToolStatus("Agent 正在读取参考图…");
          try {
            const insight = await inspectCreativeReferences(
              referenceRequest([inspectionReference]),
            );
            referenceSummary = insight.referenceSummary;
            referenceInsightCache.current.set(cacheKey, referenceSummary);
          } catch (error) {
            if (mounted.current && revision === loadVersion.current) {
              // Text-only models can still plan, but transport and reference errors must be visible.
              setSendError(referenceInspectionErrorMessage(error));
            }
          }
        }
      }
      setAgentToolStatus("Agent 正在整理创作方案…");
      const result = await planCreativeBrief({
        instruction,
        brief: creative.brief,
        locked: creative.locked,
        hasBase: Boolean(implicitBaseReference),
        referenceSummary,
        history: agentTurns.slice(-12).map(({ role, content }) => ({
          role,
          content: content.slice(0, 1200),
        })),
      });
      if (!mounted.current || revision !== loadVersion.current) return;
      const nextBrief = mergeCreativeBrief(
        creative.brief,
        result.brief,
        creative.locked,
      );
      setCreative((current) => ({
        ...current,
        operationId: null,
        brief: mergeCreativeBrief(current.brief, result.brief, current.locked),
        questions: result.questions,
        baseReference:
          current.baseReference ??
          (implicitBaseReference
            ? {
                kind: implicitBaseReference.kind,
                key: implicitBaseReference.key,
              }
            : null),
      }));
      setAgentTurns((current) => [
        ...current,
        {
          id: `agent-user-${Date.now()}`,
          role: "user",
          content: answer,
        },
        {
          id: `agent-assistant-${Date.now() + 1}`,
          role: "assistant",
          content:
            result.message?.trim() ||
            (result.questions.length
              ? `我先整理了当前方向，还需要你确认 ${result.questions.length} 个细节。`
              : `我先整理好了：${nextBrief.goal.trim()}`),
        },
      ]);
      setPrompt((current) => (current.trim() === answer ? "" : current));
      setActiveQuestion(null);
    } catch (error) {
      if (mounted.current && revision === loadVersion.current)
        setSendError(
          error instanceof Error ? error.message : "方案整理失败，原方案已保留",
        );
    } finally {
      sendLock.current = false;
      if (mounted.current) {
        setPlanning(false);
        setPendingAgentInstruction(null);
        setAgentToolStatus(null);
      }
    }
  };

  const compactContext = async () => {
    if (!activeId || !chatModel || locked || sendLock.current) return;
    sendLock.current = true;
    setChatCompacting(true);
    setChatContextError(null);
    try {
      const result = await compactChatContext(
        activeId,
        chatModel.id,
        supportsAdjustableChatContext(chatModel.id)
          ? chatContextBudget
          : undefined,
      );
      if (mounted.current) setChatContext(result);
    } catch (error) {
      if (mounted.current)
        setChatContextError(
          error instanceof Error ? error.message : "压缩失败，历史记录已保留",
        );
    } finally {
      sendLock.current = false;
      if (mounted.current) setChatCompacting(false);
    }
  };

  const inpaintModel = inpaintModelCandidates(models, model?.id)[0] ?? null;

  /** 局部重绘：上传遮罩 → 提交带 inpaint 的生成 → 像普通生图一样接入当前对话。 */
  const submitInpaint = async (submission: InpaintSubmission) => {
    const target = inpaintTarget;
    if (!target || inpaintBusy || sendLock.current) return;
    setInpaintError(null);
    setInpaintBusy(true);
    sendLock.current = true;
    try {
      const candidates = inpaintModelCandidates(models, model?.id);
      if (!candidates.length)
        throw new Error("当前没有可用于局部重绘的图片模型");
      const preflight = await preflightImageModels(
        candidates.map((item) => item.id),
      );
      const selected = candidates.find(
        (item) => item.id === preflight.selectedModelId,
      );
      if (!selected) throw new Error("当前没有可用的图片模型，请稍后重试");
      const upload = await uploadReferenceImage(
        new File([submission.mask], "mask.png", { type: "image/png" }),
      );
      const size = inpaintSizeFor(
        selected,
        submission.width,
        submission.height,
      );
      const quality = selected.capabilities.qualities?.includes(
        params.quality as ImageQuality,
      )
        ? params.quality
        : selected.defaults.quality;
      let current = conversation;
      if (!current) {
        current = await createConversation({
          title: `局部重绘：${submission.prompt}`.slice(0, 28),
        });
        if (!mounted.current) return;
        setConversation(current);
        setActiveId(current.id);
        activeRef.current = current.id;
      }
      const id = current.id;
      const content = `局部重绘：${submission.prompt}`;
      const assistantMessage = "正在局部重绘";
      const result = await createGeneration({
        conversationId: id,
        userMessage: content.slice(0, 4000),
        assistantMessage,
        modelId: selected.id,
        prompt: submission.prompt,
        n: 1,
        size,
        quality,
        outputFormat: "png",
        sourceImageIds: [target.id],
        inpaint: {
          base: `source:${target.id}`,
          maskImageKey: upload.key,
        },
      });
      if (!mounted.current) return;
      setInpaintTarget(null);
      setLightbox(null);
      toast({
        title: "已提交局部重绘",
        description: `本次预计消耗 ${estimatedCreditLabel(result.estimatedCredits, selected, size)}`,
        variant: "success",
      });
      const createdAt = new Date().toISOString();
      const reply = {
        id: "generation-" + result.generationId,
        role: "assistant" as const,
        content: assistantMessage,
        generationId: result.generationId,
        generationPrompt: submission.prompt,
        generationStatus: result.status,
        generationProgress: 0,
        generationModelId: selected.id,
        generationSize: size,
        generationCount: 1,
        createdAt,
      };
      if (activeRef.current === id) {
        setConversation((value) =>
          value && value.id === id
            ? {
                ...value,
                messages: [
                  ...value.messages,
                  {
                    id: "user-" + result.generationId,
                    role: "user",
                    content,
                    createdAt,
                  },
                  reply,
                ],
              }
            : value,
        );
        setGenerations((items) => ({
          ...items,
          [result.generationId]: messageGeneration(reply, id)!,
        }));
      }
      if (isActiveStatus(result.status)) track(result.generationId);
      void getConversation(id)
        .then((data) => {
          if (mounted.current && activeRef.current === id)
            setConversation(data);
        })
        .catch(() => undefined);
      refreshMe();
      void refreshThreads();
    } catch (error) {
      if (mounted.current)
        setInpaintError(
          error instanceof Error ? error.message : "局部重绘提交失败，请重试",
        );
    } finally {
      sendLock.current = false;
      if (mounted.current) setInpaintBusy(false);
    }
  };

  const applyImageRoutingSelection = (selection: ImageRoutingSelection) => {
    const selectedModel =
      selection.routeMode === "auto"
        ? automaticImageModel(models)
        : models.find((item) => item.id === selection.modelId);
    if (!selectedModel) {
      setSendError("当前没有可用的图片模型");
      return;
    }
    setImageRouteMode(selection.routeMode);
    setModelId(selectedModel.id);
    setParams((current) => ({
      ...current,
      quality: selectedModel.capabilities.qualities?.includes(
        selection.quality as ImageQuality,
      )
        ? selection.quality
        : selectedModel.defaults.quality,
    }));
    setImageSettingsConfigured(true);
    if (userId) {
      const stored = updateStoredImagePreferences(userId, {
        ...(selection.rememberModel
          ? {
              modelId:
                selection.routeMode === "auto"
                  ? AUTO_IMAGE_MODEL_ID
                  : selectedModel.id,
            }
          : {}),
        ...(selection.rememberQuality ? { quality: selection.quality } : {}),
      });
      if (stored) setRememberedImagePreferences(stored);
    }
    setImageRoutingOpen(false);
  };

  const send = async (
    confirmed?: CreateGenerationInput,
    forcedModel?: ModelInfo,
    /** Option text from an assistant ask card or quick reply: sent as a chat message without touching the draft. */
    quickReply?: string,
    /** 对谈 / 倾听: the separate lines (and Xiie's quick replies) `quickReply` joins. */
    talk?: TalkEntry[],
  ): Promise<boolean> => {
    const isQuickReply = quickReply !== undefined && !confirmed;
    const activeMode = isQuickReply ? "chat" : modeRef.current;
    const directImage =
      !confirmed && !isQuickReply ? parseImageCommand(prompt) : null;
    const submittedPrompt = prompt;
    const content = isQuickReply
      ? quickReply.trim()
      : (confirmed?.prompt ?? (directImage ? prompt : prompt.trim()));
    const imageSubmission =
      Boolean(directImage) || activeMode === "image" || Boolean(confirmed);
    const routeModel = forcedModel ?? model;
    if (directImage && !directImage.prompt.trim()) {
      setSendError("请在 /生图 后输入提示词");
      return false;
    }
    if (
      activeMode === "chat" &&
      directImage &&
      !imageSettingsConfigured &&
      !forcedModel
    ) {
      setImageRoutingContinuation({ confirmed });
      setImageRoutingOpen(true);
      setSendError("请先选择本次对话的图片模型和生成质量");
      return false;
    }
    const blockedReason = confirmed
      ? creativeDisabledReason
      : isQuickReply
        ? quickReplyDisabledReason
        : disabledReason;
    if (isQuickReply && blockedReason) {
      setSendError(blockedReason);
      return false;
    }
    const routeOnlyBlocked =
      imageSubmission &&
      routeModel &&
      !routeModel.available &&
      blockedReason === (modelError ?? "模型暂不可用");
    if (
      !content ||
      (blockedReason && !routeOnlyBlocked) ||
      (!confirmed && !directImage && activeMode === "chat" && !chatModel) ||
      sendLock.current
    )
      return false;

    let selectedImageModel: ModelInfo | null = routeModel;
    if (imageSubmission && !forcedModel) {
      if (!routeModel) {
        setSendError("当前没有可用的图片模型");
        return false;
      }
      setImageRoutingChecking(true);
      try {
        const candidates = imageRouteCandidates(
          models,
          imageRouteMode,
          routeModel.id,
        ).map((item) => item.id);
        const preflight = await preflightImageModels(candidates);
        const availableId = preflight.selectedModelId;
        if (!availableId) {
          setSendError("当前没有可用的图片模型，请稍后重试");
          return false;
        }
        selectedImageModel =
          models.find((item) => item.id === availableId) ?? null;
        if (!selectedImageModel) {
          setSendError("图片模型路由已变化，请刷新后重试");
          return false;
        }
        if (selectedImageModel.id !== routeModel.id) {
          setImageFallbackPrompt({
            requested: routeModel,
            suggested: selectedImageModel,
            confirmed,
          });
          setImageRoutingOpen(true);
          return false;
        }
      } catch (error) {
        setSendError(
          error instanceof Error ? error.message : "图片模型预检查失败，请重试",
        );
        return false;
      } finally {
        setImageRoutingChecking(false);
      }
    }
    if (activeMode === "chat" && !confirmed && userId && activeId) {
      try {
        if (readChatReceipt(userId, activeId)?.pending) {
          await recoverChat();
          return false;
        }
      } catch (error) {
        setChatRecoverable(true);
        setSendError(
          error instanceof Error ? error.message : "无法读取发送凭据",
        );
        return false;
      }
    }
    sendLock.current = true;
    const revision = ++loadVersion.current;
    const isNew = !conversation;
    setBusy(true);
    setSendError(null);
    const submittedReferences = isQuickReply
      ? effectiveReferences.slice(0, 0) // Quick replies never carry attachments.
      : confirmed
        ? creativeReferences.filter(
            (reference) =>
              reference.kind === confirmed.creative?.baseReference?.kind &&
              reference.key === confirmed.creative.baseReference.key,
          )
        : effectiveReferences;
    const chatRequest = chatReferenceRequest(
      imageSubmission ? [] : submittedReferences,
    );
    const submittedTalk =
      isQuickReply && talk?.length && conversationMode !== "detail"
        ? talk
        : undefined;
    const submittedMessage: SubmittedChatMessage = {
      content,
      chatReferences: chatRequest.references.map((ref, index) => ({
        ...ref,
        previewUrl: submittedReferences[index].previewUrl,
      })),
      ...(submittedTalk ? { chatTalk: submittedTalk } : {}),
    };
    setPending(submittedMessage);
    let current = conversation;
    try {
      if (!current) {
        setStatus("正在创建对话…");
        current = await createConversation({
          title: content.slice(0, 28),
          // APP 内默认只保存在本机；网页端不传，保持云端行为不变。
          ...(isNativeApp ? { storage: draftStorage } : {}),
        });
        if (!mounted.current) return false;
        if (!imageSubmission && userId) {
          // From here even an unconfirmed send belongs to this conversation's draft.
          const prefix = `chugao.dialogue-draft.v1.${userId}.`;
          try {
            const draft = sessionStorage.getItem(prefix + "new");
            if (draft) {
              sessionStorage.setItem(prefix + current.id, draft);
              sessionStorage.removeItem(prefix + "new");
            }
          } catch {
            /* The in-memory draft is still available. */
          }
        }
        if (confirmed && me) {
          try {
            sessionStorage.setItem(
              "chugao.agent-turns.v1." + me.id + "." + current.id,
              JSON.stringify(agentTurns),
            );
          } catch {
            /* Storage is optional. */
          }
        }
        setConversation(current);
        setActiveId(current.id);
        activeRef.current = current.id;
        void refreshThreads();
      }
      const id = current.id;
      if (activeMode === "chat" && !confirmed && !directImage) {
        if (!userId) throw new Error("登录信息尚未恢复，暂未提交任务");
        setStatus(null);
        setStreaming("");
        setManagedTurnId(null);
        managedChatTurn.current = null;
        setChatConnection("connected");
        const controller = new AbortController();
        chatAbort.current = controller;
        let streamError = "";
        const currentChat = () =>
          mounted.current &&
          revision === loadVersion.current &&
          activeRef.current === id;
        await streamManagedChat({
          userId,
          content,
          conversationId: id,
          webSearch: Boolean(chatModel?.supportsWebSearch),
          modelId: chatModel!.id,
          imageModelId: model?.id,
          imageSize: params.size,
          imageQuality: params.quality,
          imageOutputFormat: params.outputFormat,
          imageN: params.n,
          contextBudgetTokens: supportsAdjustableChatContext(chatModel!.id)
            ? chatContextBudget
            : undefined,
          reasoningEffort,
          ...(conversationMode !== "detail"
            ? { conversationMode, talkPersona }
            : {}),
          ...(submittedTalk ? { talk: submittedTalk } : {}),
          ...chatRequest,
          signal: controller.signal,
          handlers: {
            onTurn: (turn) => {
              if (currentChat()) {
                if (!managedChatTurn.current) {
                  // A quick reply never consumes what the user is typing.
                  if (!isQuickReply) consumeChatDraft(submittedMessage);
                  setPending(null);
                }
                const changedAttempt =
                  managedChatTurn.current?.id === turn.id &&
                  managedChatTurn.current.attemptId !== turn.attemptId;
                managedChatTurn.current = turn;
                setManagedTurnId(turn.id);
                setConversation((value) =>
                  mergeChatTurn(value, turn, submittedMessage),
                );
                if (changedAttempt)
                  void getConversation(id)
                    .then((history) => {
                      if (currentChat() && managedChatTurn.current)
                        setConversation(
                          mergeChatTurn(
                            history,
                            managedChatTurn.current,
                            submittedMessage,
                          ),
                        );
                    })
                    .catch(() => undefined);
              }
            },
            onConnection: (value) => {
              if (currentChat()) {
                setChatConnection(value);
                if (value === "disconnected") setChatRecoverable(true);
              }
            },
            onStatus: (message) => {
              if (currentChat()) setStatus(message);
            },
            onContext: (context) => {
              if (currentChat()) setChatContext(context);
            },
            onGeneration: (generationId) => {
              if (!currentChat()) return;
              track(generationId);
              refreshMe();
            },
            onDelta: () => undefined,
            onBilling: (event) => {
              if (currentChat())
                setMe((value) =>
                  value ? { ...value, credits: event.balance } : value,
                );
            },
            onDone: () => undefined,
            onError: (message) => {
              streamError = message;
            },
          },
        });
        if (!currentChat()) return false;
        if (!managedChatTurn.current)
          throw new Error("提交结果尚未确认，请恢复连接后重试");
        const history = await getConversation(id);
        if (!currentChat()) return false;
        setConversation(
          managedChatTurn.current
            ? mergeChatTurn(history, managedChatTurn.current, submittedMessage)
            : history,
        );
        refreshMe();
        if (streamError) setSendError(streamError);
      } else {
        if (!selectedImageModel) return false;
        const generationPrompt = directImage?.prompt ?? content;
        const assistantMessage = confirmed
          ? "按已确认的创作方案生成"
          : "正在生成图片";
        if (!mounted.current) return false;
        {
          setStatus("正在提交生成…");
          const result = await createGeneration({
            conversationId: id,
            userMessage: content,
            assistantMessage: assistantMessage.slice(0, 400),
            n: params.n,
            size: params.size,
            quality: params.quality,
            outputFormat: params.outputFormat,
            ...(selectedImageModel.capabilities.supportsNegativePrompt
              ? { negativePrompt: params.negativePrompt }
              : {}),
            ...(selectedImageModel.capabilities.supportsSeed
              ? { seed: params.seed }
              : {}),
            ...referenceRequest(submittedReferences),
            ...confirmed,
            modelId: selectedImageModel.id,
            prompt: generationPrompt,
          });
          if (!mounted.current) return false;
          if (confirmed) {
            agentGenerationIds.current.add(result.generationId);
            setCreative((value) => ({ ...value, operationId: null }));
            setAgentTurns((current) => [
              ...current,
              {
                id: `agent-submit-${result.generationId}`,
                role: "assistant",
                content: isActiveStatus(result.status)
                  ? "已提交生成。任务完成后我会自动把结果接回当前方案，你可以继续用自然语言描述下一步修改。"
                  : "已收到生成结果，正在把它接回当前方案。",
              },
            ]);
          }
          const terminal = !isActiveStatus(result.status);
          if (terminal && result.status !== "SUCCEEDED") {
            setSendError(
              "这次生成未完成，请查看任务状态后再决定是否重新生成。",
            );
          } else {
            toast({
              title:
                result.status === "SUCCEEDED" ? "生成已完成" : "已提交生成",
              description:
                (params.size ?? selectedImageModel.defaults.size) === "auto"
                  ? "按实际尺寸计费"
                  : `本次预计消耗 ${estimatedCreditLabel(result.estimatedCredits, selectedImageModel, params.size ?? selectedImageModel.defaults.size)}`,
              variant: "success",
            });
          }
          const createdAt = new Date().toISOString();
          const reply = {
            id: "generation-" + result.generationId,
            role: "assistant" as const,
            content: assistantMessage,
            generationId: result.generationId,
            generationPrompt,
            generationStatus: result.status,
            generationProgress: 0,
            generationModelId: selectedImageModel.id,
            generationSize: params.size ?? selectedImageModel.defaults.size,
            generationCount: confirmed ? 1 : params.n,
            createdAt,
          };
          const alreadyShown = current.messages.some(
            (message) => message.generationId === result.generationId,
          );
          if (!alreadyShown) {
            setConversation({
              ...current,
              messages: [
                ...current.messages,
                {
                  id: "user-" + result.generationId,
                  role: "user",
                  content,
                  createdAt,
                },
                reply,
              ],
            });
          }
          if (!alreadyShown)
            setGenerations((items) => ({
              ...items,
              [result.generationId]: messageGeneration(reply, id)!,
            }));
          if (!terminal) track(result.generationId);
          // A refresh failure must never turn an accepted, billed task into a retry.
          void getConversation(id)
            .then((data) => {
              if (
                mounted.current &&
                activeRef.current === id &&
                loadVersion.current === revision
              )
                setConversation(data);
              const refreshed = data.messages
                .map((message) => messageGeneration(message, id))
                .find((item) => item?.id === result.generationId);
              if (refreshed) {
                setGenerations((items) => ({
                  ...items,
                  [refreshed.id]: refreshed,
                }));
                handleAgentGenerationUpdate(refreshed);
              }
            })
            .catch(() => undefined);
          refreshMe();
          if (confirmed) {
            setCreative((value) => ({ ...value, operationId: null }));
          }
        }
      }
      if (imageSubmission) {
        setPrompt((value) => (value === submittedPrompt ? "" : value));
        setParams((value) => ({
          ...value,
          referenceImages: value.referenceImages.filter(
            (item) =>
              !submittedReferences.some(
                (submitted) =>
                  submitted.kind === item.kind && submitted.key === item.key,
              ),
          ),
        }));
        setUsePrevious(true);
      }
      if (isNew && me) {
        try {
          sessionStorage.removeItem(
            "chugao.dialogue-draft.v1." + me.id + ".new",
          );
          sessionStorage.removeItem(
            "chugao.creative-draft.v1." + me.id + ".new",
          );
          sessionStorage.removeItem("chugao.agent-turns.v1." + me.id + ".new");
        } catch {
          /* Storage is optional. */
        }
      }
      void refreshThreads();
      return true;
    } catch (error) {
      if (mounted.current && revision === loadVersion.current) {
        if (activeMode === "chat" && !confirmed && !directImage) {
          const cleared = isApiError(error) && error.code === "CONTENT_CLEARED";
          setChatRecoverable(!cleared);
          if (cleared) {
            const turnId = managedChatTurn.current?.id;
            managedChatTurn.current = null;
            setManagedTurnId(null);
            try {
              if (userId && activeRef.current)
                clearChatReceipt(userId, activeRef.current, {
                  turnId,
                });
            } catch {
              /* Storage can be unavailable. */
            }
          }
        }
        setSendError(
          error instanceof Error ? error.message : "发送失败，请重试",
        );
        if (imageSubmission) {
          setPrompt((value) => value || content);
          setParams((value) => ({
            ...value,
            referenceImages: value.referenceImages.length
              ? value.referenceImages
              : submittedReferences,
          }));
        }
      }
      return false;
    } finally {
      if (revision === loadVersion.current) {
        sendLock.current = false;
        chatAbort.current = null;
        if (mounted.current) {
          setBusy(false);
          setPending(null);
          setStreaming(null);
          setStatus(null);
          flushDeferredRecovery();
        }
      }
    }
  };

  const handleImageRoutingConfirm = (selection: ImageRoutingSelection) => {
    const fallback = imageFallbackPrompt;
    const continuation = imageRoutingContinuation;
    const selectedModel =
      selection.routeMode === "auto"
        ? automaticImageModel(models)
        : models.find((item) => item.id === selection.modelId);
    applyImageRoutingSelection(selection);
    setImageFallbackPrompt(null);
    setImageRoutingContinuation(null);
    if (fallback) {
      const forcedModel = models.find(
        (item) => item.id === fallback.suggested.id,
      );
      if (forcedModel) void send(fallback.confirmed, forcedModel);
    } else if (continuation && selectedModel) {
      void send(continuation.confirmed, selectedModel);
    }
  };

  // Stable identity so memoized assistant replies are not re-rendered by every keystroke.
  const sendRef = useRef(send);
  sendRef.current = send;
  const handleQuickReply = useCallback(
    (text: string) => sendRef.current(undefined, undefined, text),
    [],
  );

  // 对谈 / 倾听 keep the reply area quiet: Xiie shows the work.
  const shortConversation = mode === "chat" && conversationMode !== "detail";
  // 对谈 and 倾听 are full duplex: lines queue while the user talks and go
  // out together once they pause; only 倾听 lets the model stay silent.
  const listenDuplex = shortConversation;
  const talkMode =
    shortConversation &&
    (conversationMode === "dialogue" || conversationMode === "listen")
      ? conversationMode
      : null;
  const talkModeRef = useRef(talkMode);
  talkModeRef.current = talkMode;
  // 对谈 / 倾听: a reply that has shown nothing yet can be taken back; a
  // cancelled turn is remembered so its messages never show up again.
  const [interrupting, setInterrupting] = useState(false);
  const [supersededTurns, setSupersededTurns] = useState<string[]>([]);
  const interruptTalkReply = useCallback(() => {
    const turn = managedChatTurn.current;
    if (!turn) return;
    setSupersededTurns((value) =>
      value.includes(turn.id) ? value : [...value, turn.id],
    );
    // Stop following first: a cancelled attempt's terminal event would
    // otherwise surface as a 「回复已停止」 failure notice.
    const controller = chatAbort.current;
    chatAbort.current = null;
    controller?.abort();
    setInterrupting(true);
    void cancelManagedChat(turn.id, turn.attemptId)
      .catch(() => {
        // The turn ran on after all: let its messages show as usual.
        setSupersededTurns((value) => value.filter((id) => id !== turn.id));
      })
      .finally(() => {
        if (mounted.current) setInterrupting(false);
      });
  }, []);
  // 对谈: Xiie's blurted reply on its way; the batch waits for it.
  const [quickPending, setQuickPending] = useState(false);
  const [quickTyping, setQuickTyping] = useState(false);
  const quickTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const pushQuickRef = useRef<(line: string) => void>(() => undefined);
  const dropQuick = () => {
    quickTimers.current.forEach(clearTimeout);
    quickTimers.current = [];
    setQuickPending(false);
    setQuickTyping(false);
  };
  // What Xiie says when the user hesitates; cleared once they talk again.
  const [listenNudge, setListenNudge] = useState<{
    key: string;
    line: string | null;
  } | null>(null);
  // Xiie's quick reaction to the line just said; only the newest one lands.
  const [listenReaction, setListenReaction] = useState<{
    key: string;
    cue: XiieCue | null;
    line: string | null;
  } | null>(null);
  const reactionSeq = useRef(0);
  const dropListenReaction = () => {
    reactionSeq.current += 1;
    setListenReaction(null);
    dropQuick();
  };
  const listenDraftRef = useRef(prompt);
  listenDraftRef.current = prompt;
  // What Xiie murmured since the last reply, so it never says it twice.
  const listenMurmurs = useRef({ key: "", list: [] as string[] });
  const reactToListenLines = (lines: string[]) => {
    const conversationId = activeRef.current;
    const key = conversationId ?? "";
    if (listenMurmurs.current.key !== key)
      listenMurmurs.current = { key, list: [] };
    const seq = (reactionSeq.current += 1);
    const dialogue = talkModeRef.current === "dialogue";
    const saidAt = Date.now();
    // A newer line replaces a blurt still on its way (one already said stays).
    quickTimers.current.forEach(clearTimeout);
    quickTimers.current = [];
    setQuickTyping(false);
    setQuickPending(dialogue);
    void requestListenReaction({
      conversationId,
      lines,
      murmurs: listenMurmurs.current.list,
      mode: dialogue ? "dialogue" : "listen",
      talkPersona,
    }).then((result) => {
      if (reactionSeq.current !== seq) return;
      if (!result) {
        setQuickPending(false);
        return;
      }
      const kind = LISTEN_REACTION_CUES[result.reaction];
      if (dialogue) {
        const cue = kind ? { id: seq, kind } : null;
        if (!result.line) {
          // Nothing to blurt: Xiie just nods, a moment after reading.
          setQuickPending(false);
          setListenReaction({ key, cue, line: null });
          return;
        }
        const line = result.line;
        const timing = quickReplyTiming(
          lines.at(-1) ?? "",
          line,
          TALK_PACING.dialogue,
        );
        const elapsed = Date.now() - saidAt;
        if (timing.typingFromMs !== null)
          quickTimers.current.push(
            setTimeout(
              () => setQuickTyping(true),
              Math.max(0, timing.typingFromMs - elapsed),
            ),
          );
        quickTimers.current.push(
          setTimeout(
            () => {
              if (
                reactionSeq.current !== seq ||
                activeRef.current !== conversationId
              )
                return;
              quickTimers.current = [];
              setQuickTyping(false);
              if (listenMurmurs.current.key === key)
                listenMurmurs.current.list = [
                  ...listenMurmurs.current.list,
                  line,
                ];
              pushQuickRef.current(line);
              setListenReaction({ key, cue, line: null });
              setQuickPending(false);
            },
            Math.max(0, timing.totalMs - elapsed),
          ),
        );
        return;
      }
      // Already typing again: the nod still shows, the murmur would interrupt.
      const line = listenDraftRef.current.trim() ? null : result.line;
      if (line && listenMurmurs.current.key === key)
        listenMurmurs.current.list = [...listenMurmurs.current.list, line];
      setListenReaction({ key, cue: kind ? { id: seq, kind } : null, line });
    });
  };
  // A blurt never follows the user into another conversation or mode.
  useEffect(() => {
    dropQuick();
  }, [activeId, talkMode]);
  // Once the user talks again Xiie goes back to just listening.
  useEffect(() => {
    if (prompt.trim())
      setListenReaction((value) =>
        value?.line ? { ...value, line: null } : value,
      );
  }, [prompt]);
  const listenQueue = useListenQueue({
    enabled: listenDuplex,
    busy: busy || chatCompacting || threadLoading || interrupting,
    hold: quickPending,
    draft: listenDuplex ? prompt : "",
    conversationKey: activeId,
    pacing: talkMode ? TALK_PACING[talkMode] : undefined,
    // Only a reply that has not shown a single bubble can be taken back;
    // once bubbles are on screen the new line just queues behind it.
    interruptible:
      listenDuplex &&
      busy &&
      !chatCompacting &&
      !threadLoading &&
      managedChatTurn.current !== null &&
      !chatIsTerminal(managedChatTurn.current.status),
    onInterrupt: interruptTalkReply,
    flush: (content, entries) => {
      setListenNudge(null);
      dropListenReaction();
      listenMurmurs.current = { key: "", list: [] };
      return sendRef.current(undefined, undefined, content, entries);
    },
    onNudge: (reason) => {
      const conversationId = activeRef.current;
      // A friend in a chat does not chase you while you type; only a
      // listener says something to someone who hesitates.
      if (!conversationId || !chatModel || talkModeRef.current !== "listen")
        return;
      dropListenReaction();
      setListenNudge({ key: conversationId, line: null });
      void requestListenNudge({
        conversationId,
        modelId: chatModel.id,
        reason,
        lines: listenQueueLines.current,
        talkPersona,
      }).then((line) =>
        setListenNudge((value) =>
          value?.key === conversationId && !value.line
            ? line
              ? { key: conversationId, line }
              : null
            : value,
        ),
      );
    },
  });
  pushQuickRef.current = listenQueue.pushQuick;
  const listenQueueLines = useRef<string[]>([]);
  listenQueueLines.current = listenQueue.lines;
  const shownNudge =
    listenDuplex && listenNudge?.key === activeId ? listenNudge : null;
  const shownReaction =
    listenDuplex && !shownNudge && listenReaction?.key === (activeId ?? "")
      ? listenReaction
      : null;
  const lastAssistant = conversation?.messages
    .filter((message) => message.role === "assistant")
    .at(-1);
  const listenPose: XiiePose | null =
    !listenDuplex || busy
      ? null
      : shownNudge
        ? shownNudge.line
          ? "idea"
          : "thinking"
        : listenQueue.talking ||
            (lastAssistant?.chatStatus === "completed" &&
              isListenSilence(lastAssistant.content))
          ? "focus"
          : null;

  // A turn taken back leaves nothing on screen: the lines it was answering
  // are on their way again in the next batch.
  const visibleConversation = useMemo(() => {
    if (!conversation || !supersededTurns.length) return conversation;
    const messages = conversation.messages.filter(
      (message) =>
        !message.chatTurnId || !supersededTurns.includes(message.chatTurnId),
    );
    return messages.length === conversation.messages.length
      ? conversation
      : { ...conversation, messages };
  }, [conversation, supersededTurns]);

  const handleOpenDeck = useCallback(
    (deckId: string) => setArtifactPreview({ kind: "deck", deckId }),
    [],
  );
  const deckPanelId =
    artifactPreview?.kind === "deck" ? artifactPreview.deckId : null;
  const conversationMessages = conversation?.messages;
  const deckPanelOutline = useMemo(
    () =>
      deckPanelId && conversationMessages
        ? findDeckOutline(conversationMessages, deckPanelId)
        : null,
    [deckPanelId, conversationMessages],
  );
  const deckPanelHtml = useMemo(
    () =>
      deckPanelOutline && conversationMessages
        ? findDeckHtml(conversationMessages, deckPanelOutline.index)
        : null,
    [deckPanelOutline, conversationMessages],
  );
  const deckPanelCanSend =
    !locked &&
    pending === null &&
    streaming === null &&
    !(conversationMessages ?? []).some((message) =>
      ["queued", "running"].includes(message.chatStatus ?? ""),
    );

  const handleUsePrompt = (text: string) => {
    setPrompt(text);
    setFocusVersion((value) => value + 1);
  };
  const addReference = (reference: ReferenceItem) => {
    if (references.add(reference)) {
      setUsePrevious(false);
      setMode("chat");
      setFocusVersion((value) => value + 1);
    }
  };
  const handleUseAsReference = (generation: Generation) => {
    const image = generation.images[0];
    if (image)
      addReference({
        kind: "source",
        key: image.id,
        previewUrl: image.thumbnailUrl || image.url,
      });
  };
  const retry = async (generation: Generation) => {
    if (locked) return;
    setRestoring(true);
    try {
      const previous = await getGenerationForRetry(generation.id);
      if (
        !models.some((item) => item.id === previous.modelId && item.available)
      )
        throw new Error("原模型当前不可用");
      setMode("chat");
      setUsePrevious(false);
      setModelId(previous.modelId);
      handleUsePrompt(`/生图 ${previous.prompt}`);
      setParams({
        n: previous.n,
        size: previous.size ?? undefined,
        negativePrompt: previous.negativePrompt ?? undefined,
        seed: previous.seed ?? undefined,
        outputFormat: previous.outputFormat ?? undefined,
        referenceImages: previous.retryReferences,
      });
    } catch (error) {
      toast({
        title: "无法还原生成参数",
        description: error instanceof Error ? error.message : "请重试",
        variant: "danger",
      });
    } finally {
      setRestoring(false);
    }
  };
  const cancel = async (id: string) => {
    try {
      await cancelGeneration(id);
      track(id);
      refreshMe();
    } catch (error) {
      toast({
        title: "取消失败",
        description: error instanceof Error ? error.message : "请重试",
        variant: "danger",
      });
    }
  };
  const optimize = async () => {
    if (locked || !prompt.trim()) return;
    const content = prompt;
    setOptimizing(true);
    try {
      const result = await optimizePrompt(content);
      setPrompt((value) => (value === content ? result.prompt : value));
    } catch (error) {
      toast({
        title: "优化失败",
        description: error instanceof Error ? error.message : "请重试",
        variant: "danger",
      });
    } finally {
      setOptimizing(false);
    }
  };
  const archive = async () => {
    if (!activeId || locked) return;
    if (
      typeof window !== "undefined" &&
      !window.confirm("删除“" + (conversation?.title ?? "当前对话") + "”？")
    )
      return;
    setArchiving(true);
    try {
      await updateConversation(activeId, { archived: true });
      newConversation();
      void refreshThreads();
    } catch {
      toast({ title: "删除失败", variant: "danger" });
    } finally {
      setArchiving(false);
    }
  };
  const saveTitle = async () => {
    if (!activeId || !rename?.trim() || renaming) return;
    setRenaming(true);
    try {
      const data = await updateConversation(activeId, { title: rename.trim() });
      setConversation(data);
      setRename(null);
      void refreshThreads();
    } catch {
      toast({ title: "重命名失败", variant: "danger" });
    } finally {
      setRenaming(false);
    }
  };
  // APP 内切换已有对话的保存位置：本机 ⇄ 云端。
  const switchStorage = async (storage: DraftStorageChoice) => {
    if (!activeId || switchingStorage) return;
    try {
      const updated = await changeStorage(activeId, storage);
      if (!updated) return;
      setConversation(updated);
      setLocalSnapshot(null);
      toast({
        title: storage === "local" ? "已改为仅保存在本机" : "已同步到云端",
        description:
          storage === "local"
            ? "只有这台手机能看到这段对话"
            : "网页端和其它设备现在也能看到这段对话",
      });
      void refreshThreads();
    } catch {
      toast({ title: "保存位置切换失败", variant: "danger" });
    }
  };
  const empty =
    !conversation?.messages.length &&
    !pending &&
    !threadLoading &&
    !threadError &&
    !localSnapshot;

  return (
    <div className="flex h-full min-h-0 min-w-0 bg-background">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <TopBar
          me={me}
          model={model}
          title={conversation?.title ?? "创作工作台"}
          leading={<WorkspaceSidebarToggle />}
          actions={
            conversation ? (
              <>
                {/* Phones: start a new chat from anywhere in a long thread. */}
                <IconButton
                  variant="ghost"
                  aria-label="新建对话"
                  title="新建对话"
                  disabled={locked}
                  onClick={newConversation}
                  className="h-9 w-9 shrink-0 rounded-full text-text-muted md:hidden"
                >
                  <SquarePen size={17} />
                </IconButton>
                {isNativeApp ? (
                  <ConversationStorageBadge storage={conversation.storage} />
                ) : null}
                <CopyTextButton
                  label="复制全文"
                  text={conversation.messages
                    .map(
                      (message) =>
                        (message.role === "user" ? "我：\n" : "助手：\n") +
                        (message.role === "user"
                          ? message.content
                          : stripInteractiveBlocks(message.content)) +
                        (message.generationPrompt
                          ? "\n提示词：\n" + message.generationPrompt
                          : ""),
                    )
                    .join("\n\n")}
                />
                <DropdownMenu
                  trigger={
                    <IconButton
                      variant="ghost"
                      aria-label="对话操作"
                      title="对话操作"
                      disabled={locked}
                      className="h-9 w-9 rounded-full text-text-muted"
                    >
                      <MoreHorizontal size={18} />
                    </IconButton>
                  }
                >
                  <DropdownMenuItem
                    className="h-11"
                    onClick={() => setRename(conversation.title)}
                  >
                    <Pencil size={16} />
                    重命名对话
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="h-11"
                    onClick={() => void archive()}
                  >
                    <Trash2 size={16} />
                    删除对话
                  </DropdownMenuItem>
                  {isNativeApp ? (
                    conversation.storage === "local" ? (
                      <DropdownMenuItem
                        className="h-11"
                        disabled={switchingStorage}
                        onClick={() => void switchStorage("cloud")}
                      >
                        <Cloud size={16} />
                        同步到云端
                      </DropdownMenuItem>
                    ) : (
                      <DropdownMenuItem
                        className="h-11"
                        disabled={switchingStorage}
                        onClick={() => void switchStorage("local")}
                      >
                        <Smartphone size={16} />
                        改为仅保存在本机
                      </DropdownMenuItem>
                    )
                  ) : null}
                  <DropdownMenuItem className="h-11" onClick={newConversation}>
                    <SquarePen size={16} />
                    新对话
                  </DropdownMenuItem>
                </DropdownMenu>
              </>
            ) : undefined
          }
        />
        {modelError && mode !== "chat" ? (
          <div
            role="alert"
            className="mx-auto flex max-w-3xl items-center gap-2 px-4 py-2 text-sm text-danger"
          >
            {modelError}
            <Button variant="ghost" size="sm" onClick={() => void loadModels()}>
              重试
            </Button>
          </div>
        ) : null}
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col",
            empty && "overflow-y-auto",
          )}
        >
          {threadLoading || threadError ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-4 text-sm text-text-muted">
              <p role={threadError ? "alert" : "status"}>
                {threadError ?? "正在加载对话…"}
              </p>
              {threadError && activeId ? (
                <Button
                  variant="secondary"
                  onClick={() => void loadThread(activeId)}
                >
                  重新加载
                </Button>
              ) : null}
            </div>
          ) : localSnapshot ? (
            <LocalConversationView
              conversation={withLocalImageUrls(
                localSnapshot.snapshot,
                localSnapshot.localUrlMap,
              )}
              localOnly
            />
          ) : mode === "agent" ? (
            <div className="min-h-0 flex-1 overflow-y-auto px-4 md:px-6 lg:px-8">
              <CreativeBriefPanel
                draft={creative}
                onChange={setCreative}
                turns={agentTurns}
                pendingInstruction={pendingAgentInstruction}
                agentToolStatus={agentToolStatus}
                onSuggestion={(text) => {
                  setActiveQuestion(text);
                  setPrompt("");
                  setFocusVersion((value) => value + 1);
                }}
                onContinue={(text) => {
                  setActiveQuestion(null);
                  if (text) setPrompt(text);
                  setFocusVersion((value) => value + 1);
                }}
                references={creativeReferences}
                model={model}
                params={params}
                busy={locked}
                disabledReason={creativeDisabledReason}
                errorMessage={sendError}
                onBusyChange={setQuotingCreative}
                onConfirm={send}
                agentGeneration={agentGeneration}
                qualityCheck={agentQuality}
                qualityChecking={agentQualityChecking}
                qualityError={agentQualityError}
                onRecheckQuality={() => {
                  if (agentQualityTarget)
                    void runAgentQualityCheck(
                      agentQualityTarget,
                      creative.brief,
                    );
                }}
              />
            </div>
          ) : empty ? (
            <>
              <div aria-hidden className="min-h-5 flex-[0.6] sm:min-h-6" />
              <div className="shrink-0 px-4 pb-7 md:px-6 lg:px-8">
                <div className="mx-auto w-full max-w-[52rem]">
                  {mode === "chat" ? (
                    <StudioGreeting />
                  ) : (
                    <h1 className="text-center text-2xl font-medium leading-9 tracking-normal sm:text-[26px] sm:leading-10">
                      今天，想创作什么？
                    </h1>
                  )}
                </div>
              </div>
            </>
          ) : (
            <ConversationTimeline
              conversation={visibleConversation}
              generations={generations}
              models={models}
              pending={pending}
              streaming={streaming}
              status={status}
              managedTurnId={managedTurnId}
              connection={chatConnection}
              disabled={locked}
              onEdit={handleUsePrompt}
              onReference={handleUseAsReference}
              onOpen={(generation, index) => setLightbox({ generation, index })}
              onOpenArtifact={(source) =>
                setArtifactPreview({ kind: "html", source })
              }
              onOpenDeck={handleOpenDeck}
              compact={shortConversation}
              talkMode={talkMode}
              talkQueue={listenQueue.entries}
              talkTyping={quickTyping}
              listenPose={listenPose}
              listenLine={shownNudge?.line ?? shownReaction?.line ?? null}
              listenCue={shownReaction?.cue ?? null}
              onRetry={(generation) => void retry(generation)}
              onCancel={(id) => void cancel(id)}
              onRetryChat={(id, attemptId) => void retryChatTurn(id, attemptId)}
              onQuickReply={handleQuickReply}
            />
          )}
          {localSnapshot ? (
            <div className="shrink-0 px-3 pb-[max(1rem,env(safe-area-inset-bottom))] md:px-6 lg:px-8">
              <div className="mx-auto flex w-full max-w-[52rem] flex-wrap items-center gap-3 border-t border-border pt-3">
                <Button variant="secondary" onClick={newConversation}>
                  <SquarePen size={16} />
                  新建对话
                </Button>
                <p className="text-xs leading-5 text-text-muted">
                  本机记录只读，继续对话请新建一个对话
                </p>
              </div>
            </div>
          ) : (
            <div
              className={cn(
                "shrink-0 px-3 pb-[max(1rem,env(safe-area-inset-bottom))] md:px-6 lg:px-8",
                !empty && mode !== "agent" && "pt-2",
                mode === "agent" && "pt-2",
              )}
            >
              <div className={cn("mx-auto w-full", "max-w-[52rem]")}>
                {isNativeApp && empty ? (
                  <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-text-muted">保存在</span>
                    <div
                      role="group"
                      aria-label="对话保存位置"
                      className="inline-flex items-center rounded-full border border-border p-0.5"
                    >
                      {(["local", "cloud"] as const).map((value) => (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={draftStorage === value}
                          onClick={() => setDraftStorage(value)}
                          className={cn(
                            "inline-flex h-7 max-sm:h-8 items-center gap-1 rounded-full px-2.5 transition-colors",
                            draftStorage === value
                              ? "bg-[rgb(var(--text)/0.1)] text-foreground"
                              : "text-text-muted hover:text-foreground",
                          )}
                        >
                          {value === "local" ? (
                            <Smartphone size={13} />
                          ) : (
                            <Cloud size={13} />
                          )}
                          {value === "local" ? "本机" : "云端"}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
                {isNativeApp && storageTipVisible ? (
                  <p
                    role="status"
                    className="mb-2 flex items-start gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-xs leading-5 text-text-muted"
                  >
                    <Smartphone size={14} className="mt-0.5 shrink-0" />
                    <span className="flex-1">
                      手机端新对话默认只保存在本机，可随时同步到云端
                    </span>
                    <button
                      type="button"
                      aria-label="关闭提示"
                      title="关闭提示"
                      onClick={dismissStorageTip}
                      className="shrink-0 rounded p-0.5 hover:text-foreground"
                    >
                      <X size={13} />
                    </button>
                  </p>
                ) : null}
                {sendError ? (
                  <p
                    role="alert"
                    className="mb-3 whitespace-pre-wrap break-words text-sm leading-6 text-danger"
                  >
                    {sendError}
                  </p>
                ) : null}
                {chatRecoverable ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    className="mb-3 gap-2"
                    disabled={busy}
                    onClick={() => void recoverChat()}
                  >
                    <RotateCcw size={15} />
                    恢复连接
                  </Button>
                ) : null}
                <CommandDock
                  prompt={prompt}
                  onPromptChange={(value) => {
                    externalDraft.current = true;
                    setPrompt(value);
                  }}
                  agentQuestion={activeQuestion}
                  onClearAgentQuestion={() => setActiveQuestion(null)}
                  models={models}
                  model={model}
                  onSelectModel={(id) => {
                    const next = models.find((item) => item.id === id);
                    setImageRouteMode("fixed");
                    setImageSettingsConfigured(true);
                    setModelId(id);
                    setCreative((value) => ({ ...value, operationId: null }));
                    if (next)
                      setParams((value) => {
                        const { size, outputFormat } = resolveGenerationOptions(
                          next,
                          value,
                        );
                        return {
                          ...value,
                          size,
                          outputFormat,
                          quality: next.capabilities.qualities?.some(
                            (quality) => quality === value.quality,
                          )
                            ? value.quality
                            : next.defaults.quality,
                          n: Math.min(value.n, next.capabilities.maxN),
                          referenceImages: next.capabilities
                            .supportsReferenceImage
                            ? value.referenceImages.slice(
                                0,
                                next.capabilities.maxReferenceImages,
                              )
                            : [],
                        };
                      });
                  }}
                  imageRouteMode={imageRouteMode}
                  onImageRouteModeChange={(next) => {
                    setImageRouteMode(next);
                    setImageSettingsConfigured(true);
                    if (next === "auto") {
                      const automatic = automaticImageModel(models);
                      if (automatic) {
                        setModelId(automatic.id);
                        setParams((current) => ({
                          ...current,
                          quality: automatic.capabilities.qualities?.includes(
                            (current.quality ?? "") as ImageQuality,
                          )
                            ? current.quality
                            : automatic.defaults.quality,
                        }));
                      }
                    }
                  }}
                  params={{
                    ...params,
                    n: mode === "agent" ? 1 : params.n,
                    referenceImages:
                      mode === "agent"
                        ? params.referenceImages
                        : effectiveReferences,
                  }}
                  onParamsChange={(patch) => {
                    setParams((value) => ({ ...value, ...patch }));
                    setCreative((value) => ({ ...value, operationId: null }));
                  }}
                  busy={
                    // 倾听 never makes the user wait for a reply to keep talking.
                    (busy && !(listenDuplex && !imageCommand)) ||
                    imageRoutingChecking ||
                    chatCompacting ||
                    planning ||
                    quotingCreative ||
                    threadLoading ||
                    archiving ||
                    renaming ||
                    restoring
                  }
                  // Typing never waits for a reply; only sending does.
                  typingLocked={threadLoading || restoring}
                  optimizing={optimizing}
                  onOptimize={() => void optimize()}
                  uploading={references.uploading}
                  focusVersion={focusVersion}
                  onUploadFile={(file) => void references.upload(file)}
                  onAddReference={references.add}
                  onRemoveReference={(key) => {
                    if (autoReference?.key === key) setUsePrevious(false);
                    setParams((value) => ({
                      ...value,
                      referenceImages: value.referenceImages.filter(
                        (item) => item.key !== key,
                      ),
                    }));
                  }}
                  onSubmit={() => {
                    if (mode === "agent") void plan();
                    else if (
                      listenDuplex &&
                      !imageCommand &&
                      !effectiveReferences.length &&
                      prompt.trim()
                    ) {
                      listenQueue.push(prompt);
                      setListenNudge(null);
                      reactToListenLines([...listenQueue.lines, prompt.trim()]);
                      setPrompt("");
                    } else void send();
                  }}
                  disabledReason={disabledReason}
                  mode={mode}
                  creativeEnabled={creativeEnabled}
                  centered={empty}
                  chatModels={chatPricing?.models ?? []}
                  chatModel={chatModel}
                  chatReasoningEffort={reasoningEffort}
                  chatFixedEffort={
                    shortConversation ? TALK_REASONING_EFFORT : undefined
                  }
                  chatTools={
                    mode === "chat" ? (
                      <>
                        <ChatContextControl
                          status={chatContext}
                          loading={chatContextLoading}
                          compacting={chatCompacting}
                          disabled={locked || !activeId || !chatModel}
                          error={chatContextError}
                          onCompact={() => void compactContext()}
                          modelId={chatModel?.id}
                          budgetTokens={chatContextBudget}
                          onBudgetChange={setChatContextBudget}
                        />
                        <ConversationModeControl
                          mode={conversationMode}
                          onChange={setConversationMode}
                          persona={talkPersona}
                          onPersonaChange={setTalkPersona}
                          disabled={locked}
                        />
                        {me?.role === "ADMIN" ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 gap-1 px-1.5 text-[11px]"
                            asChild
                          >
                            <Link
                              href="/app/research"
                              onClick={() => {
                                const refs =
                                  referenceRequest(effectiveReferences);
                                sessionStorage.setItem(
                                  "chugao.research.seed.v1",
                                  JSON.stringify({
                                    question: prompt,
                                    conversationId: activeId ?? undefined,
                                    attachmentKeys:
                                      refs.referenceImageKeys ?? [],
                                    sourceImageIds: refs.sourceImageIds ?? [],
                                    modelId: chatModel?.id,
                                    reasoningEffort,
                                  }),
                                );
                              }}
                            >
                              <Search size={15} />
                              研究
                            </Link>
                          </Button>
                        ) : null}
                      </>
                    ) : undefined
                  }
                  onSelectChatModel={(id) => {
                    if (!chatPricing?.models.some((item) => item.id === id))
                      return;
                    setChatModelId(id);
                    setChatReasoningEffort(undefined);
                  }}
                  onChatReasoningEffortChange={(effort) => {
                    if (!chatModel?.reasoningEfforts.includes(effort)) return;
                    setChatModelId(chatModel.id);
                    setChatReasoningEffort(effort);
                  }}
                  chatUnavailableReason={chatUnavailableReason}
                  onRetryChatModels={
                    chatModelError ? () => void loadChatModels() : undefined
                  }
                  onStop={
                    managedTurnId !== null &&
                    managedChatTurn.current &&
                    !chatIsTerminal(managedChatTurn.current.status)
                      ? () => {
                          const turn = managedChatTurn.current;
                          if (turn)
                            void cancelManagedChat(turn.id, turn.attemptId)
                              .then((value) => {
                                // The next snapshot/event is authoritative, not the delayed cancel response.
                                if (
                                  activeRef.current === value.conversationId &&
                                  !chatAbort.current
                                )
                                  void recoverChat();
                              })
                              .catch((error) =>
                                setSendError(
                                  error instanceof Error
                                    ? error.message
                                    : "停止失败，请重试",
                                ),
                              );
                        }
                      : undefined
                  }
                />
              </div>
            </div>
          )}
          {empty && mode === "image" ? (
            <div className="shrink-0 px-3 md:px-6 lg:px-8">
              <CreationStarters
                disabled={locked}
                onSelect={(text) => {
                  setPrompt((value) =>
                    (value.trim() ? `${value}\n\n${text}` : text).slice(
                      0,
                      4000,
                    ),
                  );
                  setFocusVersion((value) => value + 1);
                }}
              />
            </div>
          ) : null}
          {empty && mode !== "agent" ? (
            <div aria-hidden className="min-h-6 flex-1" />
          ) : null}
        </div>
      </div>
      {artifactPreview?.kind === "deck" ? (
        <>
          <aside
            aria-label="演示文稿"
            className="hidden h-full min-h-0 w-[clamp(22rem,36vw,36rem)] shrink-0 flex-col border-l border-border bg-surface md:flex"
          >
            <DeckPanel
              deckId={artifactPreview.deckId}
              outline={deckPanelOutline?.outline ?? null}
              html={deckPanelHtml}
              canSend={deckPanelCanSend}
              onQuickReply={handleQuickReply}
              onClose={() => setArtifactPreview(null)}
            />
          </aside>
          <div className="fixed inset-0 z-50 flex min-h-0 flex-col bg-background md:hidden">
            <DeckPanel
              mobile
              deckId={artifactPreview.deckId}
              outline={deckPanelOutline?.outline ?? null}
              html={deckPanelHtml}
              canSend={deckPanelCanSend}
              onQuickReply={handleQuickReply}
              onClose={() => setArtifactPreview(null)}
            />
          </div>
        </>
      ) : artifactPreview ? (
        <>
          <aside
            aria-label="HTML 预览"
            className="hidden h-full min-h-0 w-[clamp(22rem,36vw,36rem)] shrink-0 flex-col border-l border-border bg-surface md:flex"
          >
            <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
              <span className="min-w-0 flex-1 truncate text-sm font-medium">
                HTML 预览
              </span>
              <IconButton
                variant="ghost"
                aria-label="关闭右侧预览"
                title="关闭右侧预览"
                onClick={() => setArtifactPreview(null)}
                className="h-9 w-9 text-text-muted"
              >
                <PanelRightClose size={17} />
              </IconButton>
            </div>
            <div className="min-h-0 flex-1">
              <HtmlArtifact
                source={artifactPreview.source}
                messageStatus="completed"
                variant="panel"
              />
            </div>
          </aside>
          <div className="fixed inset-0 z-50 flex min-h-0 flex-col bg-background md:hidden">
            <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
              <span className="min-w-0 flex-1 truncate text-sm font-medium">
                HTML 预览
              </span>
              <IconButton
                variant="ghost"
                aria-label="关闭预览"
                title="关闭预览"
                onClick={() => setArtifactPreview(null)}
                className="h-9 w-9 text-text-muted"
              >
                <X size={17} />
              </IconButton>
            </div>
            <div className="min-h-0 flex-1">
              <HtmlArtifact
                source={artifactPreview.source}
                messageStatus="completed"
                variant="panel"
              />
            </div>
          </div>
        </>
      ) : null}
      <ImageRoutingDialog
        open={imageRoutingOpen}
        onOpenChange={(open) => {
          setImageRoutingOpen(open);
          if (!open) {
            setImageFallbackPrompt(null);
            setImageRoutingContinuation(null);
          }
        }}
        models={models}
        routeMode={imageFallbackPrompt ? "fixed" : imageRouteMode}
        modelId={imageFallbackPrompt?.suggested.id ?? modelId}
        quality={
          params.quality ??
          model?.defaults.quality ??
          model?.capabilities.qualities?.[0]
        }
        fallback={imageFallbackPrompt}
        onConfirm={handleImageRoutingConfirm}
      />
      <Dialog
        open={rename !== null}
        onOpenChange={(open) => {
          if (!open && !renaming) setRename(null);
        }}
      >
        <DialogContent aria-describedby={undefined} className="space-y-4 p-5">
          <DialogTitle>重命名对话</DialogTitle>
          <Input
            aria-label="对话名称"
            value={rename ?? ""}
            onChange={(event) => setRename(event.target.value)}
            maxLength={80}
          />
          <div className="flex justify-end">
            <Button
              disabled={!rename?.trim()}
              loading={renaming}
              onClick={() => void saveTitle()}
            >
              保存
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      {lightbox ? (
        <Lightbox
          state={lightbox}
          onClose={() => setLightbox(null)}
          onNavigate={(index) =>
            setLightbox((value) => (value ? { ...value, index } : value))
          }
          onUsePrompt={(text) => {
            handleUsePrompt(`/生图 ${text}`);
            setMode("chat");
            setLightbox(null);
          }}
          onUseAsReference={(image) => {
            if (image.id)
              addReference({
                kind: "source",
                key: image.id,
                previewUrl: image.url ?? "",
              });
            setLightbox(null);
          }}
          onInpaint={
            inpaintModel
              ? (image) => {
                  const url = image.downloadUrl ?? image.url;
                  if (!image.id || !url) return;
                  setInpaintError(null);
                  setInpaintTarget({ id: image.id, url });
                }
              : undefined
          }
        />
      ) : null}
      {inpaintTarget ? (
        <InpaintEditor
          key={inpaintTarget.id}
          imageUrl={inpaintTarget.url}
          submitting={inpaintBusy}
          error={inpaintError}
          note={
            inpaintModel
              ? `使用 ${inpaintModel.displayName} · 只替换涂抹区域，其余像素保持原图`
              : null
          }
          onCancel={() => {
            if (!inpaintBusy) setInpaintTarget(null);
          }}
          onSubmit={(submission) => void submitInpaint(submission)}
        />
      ) : null}
    </div>
  );
}
