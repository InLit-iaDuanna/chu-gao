"use client";

import * as Menu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown } from "lucide-react";
import { useLayoutEffect, useRef, type RefObject } from "react";
import {
  ASTRA_MODEL_ID,
  LUNA_MODEL_ID,
  OPUS_MODEL_ID,
  SOL_MODEL_ID,
  type ChatModelOption,
  type ReasoningEffort,
} from "@/lib/chat-model-options";
import { cn } from "@/lib/utils";

const REASONING_LABELS = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
} as const;

const REASONING_HINTS: Record<ReasoningEffort, string> = {
  low: "回答最快",
  medium: "速度与深度均衡",
  high: "多想一会儿",
  xhigh: "适合复杂问题",
  max: "想得最久",
};

/** One line under each model name, the way Claude's picker describes its models. */
const MODEL_TAGLINES: Record<string, string> = {
  [OPUS_MODEL_ID]: "长文与复杂推理",
  [SOL_MODEL_ID]: "深入分析与方案推敲",
  [ASTRA_MODEL_ID]: "最难的创意与推演",
  [LUNA_MODEL_ID]: "轻快的日常讨论",
};

function priceLine(model: ChatModelOption) {
  return model.pricing ? "按用量计费" : `${model.credits} 积分 / 轮`;
}

/** "×0.8" — the retail rate relative to Opus 5.5, the 1× baseline. */
function multiplierLabel(model: ChatModelOption) {
  return typeof model.multiplier === "number" && model.multiplier > 0
    ? `×${Number(model.multiplier.toFixed(2))}`
    : null;
}

export function ChatModelPrice({
  model,
  className,
}: {
  model: ChatModelOption | null;
  className?: string;
}) {
  if (!model) return null;
  return (
    <span className={cn("tabular-nums", className)}>{priceLine(model)}</span>
  );
}

const panel =
  "studio-workspace studio-model-menu z-50 rounded-xl border border-border bg-surface text-foreground outline-none";
const row =
  "studio-model-item relative flex w-full cursor-pointer select-none items-center gap-3 rounded-lg px-2.5 text-left outline-none transition-colors focus:outline-none focus-visible:outline-none data-[highlighted]:bg-surface-2 data-[state=open]:bg-surface-2 data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45";

/**
 * Brings the current model into view each time the menu opens (the content
 * remounts on every open). Rendered after the items, so their refs are already
 * attached when this layout effect runs.
 */
function RevealOnOpen({ target }: { target: RefObject<HTMLElement | null> }) {
  useLayoutEffect(() => {
    const node = target.current;
    // jsdom has no scrollIntoView; never assume it exists.
    if (node && typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ block: "nearest" });
    }
  }, [target]);
  return null;
}

export function ChatModelControls({
  models,
  model,
  reasoningEffort,
  onSelectModel,
  onReasoningEffortChange,
  disabled = false,
  fixedEffort,
}: {
  models: ChatModelOption[];
  model: ChatModelOption | null;
  reasoningEffort?: ReasoningEffort;
  onSelectModel: (id: string) => void;
  onReasoningEffortChange: (effort: ReasoningEffort) => void;
  disabled?: boolean;
  /** 对谈 / 倾听: the turn always runs at this effort; no picker. */
  fixedEffort?: ReasoningEffort;
}) {
  const efforts = model?.reasoningEfforts ?? [];
  const pinned =
    fixedEffort && efforts.includes(fixedEffort) ? fixedEffort : undefined;
  const selectedEffort =
    pinned ??
    efforts.find(
      (effort) => effort === (reasoningEffort ?? model?.defaultReasoningEffort),
    ) ??
    efforts[0];
  const defaultEffort =
    efforts.find((effort) => effort === model?.defaultReasoningEffort) ??
    efforts[0];
  const selectedRef = useRef<HTMLDivElement>(null);

  return (
    <div
      className="studio-model-container flex min-w-0 flex-1 items-center justify-end"
      aria-label="聊天模型设置"
    >
      <Menu.Root modal={false}>
        <Menu.Trigger
          type="button"
          disabled={disabled || !model}
          aria-label={
            model
              ? `模型与思考强度：${model.displayName}${selectedEffort ? `，${REASONING_LABELS[selectedEffort]}` : ""}`
              : "聊天模型未就绪"
          }
          title="选择模型与思考强度"
          className="studio-model-trigger smooth-surface inline-flex h-8 max-w-full min-w-0 items-center gap-1 rounded-lg px-2 text-[13px] text-text-muted outline-none transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-50 data-[state=open]:text-foreground"
        >
          <span className="min-w-0 truncate text-foreground">
            {model?.displayName ?? "选择模型"}
          </span>
          {selectedEffort ? (
            <span className="shrink-0">{REASONING_LABELS[selectedEffort]}</span>
          ) : null}
          <ChevronDown size={14} strokeWidth={1.8} className="shrink-0" />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content
            side="top"
            align="end"
            sideOffset={8}
            collisionPadding={12}
            aria-label="模型与思考强度"
            className={cn(
              panel,
              // 固定、可直接算出的高度上限，不再用 Radix 的
              // --radix-dropdown-menu-content-available-height：带 var() 的
              // min(…dvh…) 在不认 dvh 的 Chrome 99–107 上会在计算期整条失效，
              // 退成 max-height: none（编译出的 vh 兜底也被它盖掉），菜单不出
              // 滚动条。studio-model-menu-scroll 是 styles/studio.css 里同值的
              // 不分层兜底，给不认 @layer 的 Chrome 73–98。
              "w-[min(272px,calc(100vw-24px))] max-h-[min(60dvh,420px)] overflow-y-auto overflow-x-hidden overscroll-contain studio-model-menu-scroll",
            )}
          >
            {/* 上下各 6px 内边距放在滚动内容里而不是滚动框上：滚到头时第一行、
                最后一行都完整露出。 */}
            <div className="p-1.5">
              <Menu.RadioGroup
                aria-label="聊天模型"
                value={model?.id ?? ""}
                onValueChange={(id) => {
                  if (id && id !== model?.id) onSelectModel(id);
                }}
              >
                {models.map((item) => {
                  const tagline = MODEL_TAGLINES[item.id];
                  const multiplier = multiplierLabel(item);
                  const checked = item.id === model?.id;
                  return (
                    <Menu.RadioItem
                      key={item.id}
                      ref={checked ? selectedRef : undefined}
                      value={item.id}
                      disabled={disabled}
                      textValue={item.displayName}
                      className={cn(row, "min-h-12 py-2")}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm leading-5">
                          {item.displayName}
                        </span>
                        <span className="block truncate text-xs leading-4 text-text-faint">
                          {tagline ? `${tagline} · ` : ""}
                          {priceLine(item)}
                        </span>
                      </span>
                      {multiplier ? (
                        <span className="shrink-0 text-xs tabular-nums text-text-faint">
                          {multiplier}
                        </span>
                      ) : null}
                      {/* 勾直接画在这一行里（普通行内图标），不用
                          Menu.ItemIndicator，不会脱离菜单行单独出现。 */}
                      {checked ? (
                        <Check
                          aria-hidden
                          size={16}
                          strokeWidth={2}
                          className="shrink-0"
                        />
                      ) : null}
                    </Menu.RadioItem>
                  );
                })}
              </Menu.RadioGroup>
              <RevealOnOpen target={selectedRef} />

              <Menu.Separator className="mx-1 my-1.5 h-px bg-border" />
              <p className="px-2.5 pb-1 text-[11px] leading-4 text-text-faint">
                倍率以 Opus 5.5 为 1× 基准
              </p>

              {selectedEffort && !pinned ? (
                <>
                  <Menu.Separator className="mx-1 my-1.5 h-px bg-border" />
                  {/* 思考强度用一排按钮，不再用嵌套子菜单：嵌套内容在 APP 的
                      旧 WebView 里会被渲染到屏幕左上角，还会把菜单撑出一大块空白。 */}
                  <div className="px-2.5 pb-1 pt-0.5">
                    <p className="mb-1.5 text-[11px] leading-4 text-text-faint">
                      思考强度
                    </p>
                    {/* 320px 宽的屏上也要一行放下：「默认」排在标签下面，按钮
                        内边距收窄、按内容分掉剩余宽度。Geist 12px 下五个标签共
                        约 151px，加内边距、边框和间距约 217px，可用宽度 238px
                        （菜单 272 − 边框 2 − 内边距 12 − 本段左右 20）。 */}
                    <div className="flex flex-nowrap gap-1">
                      {efforts.map((effort) => (
                        <button
                          key={effort}
                          type="button"
                          disabled={disabled}
                          aria-pressed={effort === selectedEffort}
                          title={REASONING_HINTS[effort]}
                          onClick={() => onReasoningEffortChange(effort)}
                          className={cn(
                            "inline-flex h-9 min-w-0 flex-auto flex-col items-center justify-center whitespace-nowrap rounded-lg border px-1 text-xs leading-4 transition-colors disabled:opacity-50",
                            effort === selectedEffort
                              ? "border-brand/60 bg-surface-2 text-foreground"
                              : "border-border text-text-muted hover:bg-surface-2 hover:text-foreground",
                          )}
                        >
                          {REASONING_LABELS[effort]}
                          {effort === defaultEffort ? (
                            <span className="text-[10px] leading-3 text-text-faint">
                              默认
                            </span>
                          ) : null}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              ) : null}
            </div>
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
    </div>
  );
}
