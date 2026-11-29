"use client";

import { Button } from "@/components/ui";

import { Copy, Download, ImagePlus, Trash2, Unlink } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { cn } from "@/lib/utils";

import type { Generation, ModelInfo } from "../lib/types";
import {
  GenerateNodeBody,
  FrameNodeBody,
  TextNodeBody,
  ShapeNodeBody,
  DesignImageNodeBody,
  ModelNodeBody,
  NoteNodeBody,
  PromptNodeBody,
  QualityNodeBody,
  ReferenceNodeBody,
  StyleNodeBody,
} from "./node-bodies";
import {
  inPortAnchor,
  INPUT_PORTS,
  FRAME_INPUT_PORTS,
  IDLE_RUN,
  NODE_HEADER_H,
  NODE_META,
  NODE_WIDTH,
  estimatedNodeHeight,
  nodeCanConnectToPort,
  nodeHasOutput,
  outPortAnchor,
  type GraphEdge,
  type GraphNode,
  type InputPort,
  type NodeGraphState,
  type NodeKind,
  type NodeRunState,
  type Viewport,
} from "./node-graph-types";

interface NodeCanvasProps {
  tool?: "select" | "hand";
  focusRequest?: { id: string; version: number } | null;
  onSelectionChange?: (ids: string[]) => void;
  graph: NodeGraphState;
  models: ModelInfo[];
  history: Generation[];
  runs: Record<string, NodeRunState>;
  uploads: Record<string, boolean>;
  validationHints: Record<string, string | null>;
  onMoveNodes: (moves: { id: string; x: number; y: number }[]) => void;
  onInteractionEnd: () => void;
  onUpdateNodeData: (id: string, patch: Record<string, unknown>) => void;
  onDuplicateNode: (id: string) => void;
  onDuplicateNodes: (ids: string[]) => string[] | void;
  onRemoveNode: (id: string) => void;
  onRemoveNodes: (ids: string[]) => void;
  onConnect: (from: string, to: string, toPort: InputPort) => void;
  onReorderReference: (edgeId: string, direction: "up" | "down") => void;
  onDisconnect: (edgeId: string) => void;
  onViewportChange: (viewport: Viewport) => void;
  onRun: (nodeId: string) => void;
  onCancel: (nodeId: string) => void;
  onUploadFile: (nodeId: string, file: File) => void;
  onDropFiles: (files: File[], position: { x: number; y: number }) => void;
  onOpenImage: (nodeId: string, index: number) => void;
  onResultAsReference: (
    nodeId: string,
    image: {
      id: string;
      url: string;
      thumbnailUrl: string;
      downloadUrl?: string;
    },
  ) => void;
  onResultAsDesignImage: (
    nodeId: string,
    image: {
      id: string;
      url: string;
      thumbnailUrl: string;
      downloadUrl?: string;
    },
  ) => void;
  onDownloadImage: (image: {
    id: string;
    url: string;
    thumbnailUrl: string;
    downloadUrl?: string;
  }) => void;
}

type Selection = { kind: "node" | "edge"; id: string } | null;

interface Connecting {
  from: string;
  cursor: { x: number; y: number };
}

interface SelectionMarquee {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * 触屏手势状态（全部放在 ref 里，避免高频 setState）。
 * mode: blank=空白处待判定，node=按在节点卡片上，connect=从输出端口起线，
 *       pan=平移画布，pinch=双指缩放。
 */
interface TouchGesture {
  mode: "idle" | "blank" | "node" | "connect" | "pan" | "pinch";
  pointers: Map<number, { x: number; y: number }>;
  startX: number;
  startY: number;
  dragging: boolean;
  moved: boolean;
  longPressFired: boolean;
  nodeId: string | null;
  pinch: {
    distance: number;
    midX: number;
    midY: number;
    left: number;
    top: number;
    base: Viewport;
  } | null;
}

function emptyTouchGesture(): TouchGesture {
  return {
    mode: "idle",
    pointers: new Map(),
    startX: 0,
    startY: 0,
    dragging: false,
    moved: false,
    longPressFired: false,
    nodeId: null,
    pinch: null,
  };
}

function normalizeBounds(
  startX: number,
  startY: number,
  endX: number,
  endY: number,
): SelectionMarquee {
  return {
    x: Math.min(startX, endX),
    y: Math.min(startY, endY),
    width: Math.abs(endX - startX),
    height: Math.abs(endY - startY),
  };
}

function boundsIntersect(a: SelectionMarquee, b: SelectionMarquee): boolean {
  return (
    a.x <= b.x + b.width &&
    a.x + a.width >= b.x &&
    a.y <= b.y + b.height &&
    a.y + a.height >= b.y
  );
}

function edgePath(
  from: { x: number; y: number },
  to: { x: number; y: number },
): string {
  const dx = Math.max(48, Math.abs(to.x - from.x) * 0.5);
  return `M ${from.x} ${from.y} C ${from.x + dx} ${from.y}, ${to.x - dx} ${to.y}, ${to.x} ${to.y}`;
}

// 端口命中区（屏幕像素，视觉圆点尺寸不变）：鼠标 40px，触屏/触控笔 48px。
const PORT_HIT_SIZE = 40;
const PORT_HIT_TOUCH_SIZE = 48;
const PORT_SNAP_RADIUS = 28;
// 视口缩放上下限（滚轮、双指、工具条共用）
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 1.75;
// 触屏手势参数
const TOUCH_SLOP = 8;
const LONG_PRESS_MS = 500;
/** 触屏交互后浏览器会补发 mousedown/mouseup，这个时间窗内一律跳过鼠标流程。 */
const TOUCH_MOUSE_WINDOW_MS = 700;
const EMPTY_NODES: GraphNode[] = [];
const EMPTY_EDGES: GraphEdge[] = [];

const CANVAS_MENU_ITEM_CLASS =
  "flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-foreground transition-colors hover:bg-surface-2 disabled:opacity-40";

function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/** 只接管触屏与触控笔；鼠标（含现有测试里的 fireEvent.mouseDown）保持原有路径。 */
function isTouchPointerType(pointerType: string | undefined): boolean {
  return pointerType === "touch" || pointerType === "pen";
}

/** 部分浏览器会标记合成鼠标事件的来源（Chrome 的 sourceCapabilities）。 */
type MouseEventWithTouchCapabilities = MouseEvent & {
  sourceCapabilities?: { firesTouchEvents?: boolean } | null;
};

/** 触屏设备（粗指针）判断，用来放大端口命中区。 */
function useCoarsePointer(): boolean {
  const [coarse, setCoarse] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(pointer: coarse)");
    const update = () => setCoarse(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return coarse;
}

type ParentNodeActions = Pick<
  NodeCanvasProps,
  | "onUpdateNodeData"
  | "onDuplicateNode"
  | "onRemoveNode"
  | "onDisconnect"
  | "onReorderReference"
  | "onRun"
  | "onCancel"
  | "onUploadFile"
  | "onOpenImage"
  | "onResultAsReference"
  | "onResultAsDesignImage"
  | "onDownloadImage"
>;

interface CanvasNodeActions extends ParentNodeActions {
  onNodeMouseDown: (event: React.MouseEvent, node: GraphNode) => void;
  onConnectStart: (event: React.MouseEvent, node: GraphNode) => void;
}

interface CanvasNodeProps {
  node: GraphNode;
  models: ModelInfo[];
  history: Generation[];
  edges: GraphEdge[];
  run: NodeRunState;
  uploading: boolean;
  validationHint: string | null;
  selected: boolean;
  active: boolean;
  connecting: boolean;
  zoom: number;
  /** 端口命中区边长（屏幕像素），触屏上更大。 */
  portHitSize: number;
  referenceOrder: number;
  modelSource: GraphNode | undefined;
  modelConnected: boolean;
  qualityConnected: boolean;
  frameLayers: GraphNode[];
  actions: CanvasNodeActions;
}

function sameArrayItems<T>(a: T[], b: T[]) {
  return (
    a === b ||
    (a.length === b.length && a.every((item, index) => item === b[index]))
  );
}

function areCanvasNodePropsEqual(
  previous: CanvasNodeProps,
  next: CanvasNodeProps,
) {
  if (
    !sameArrayItems(previous.edges, next.edges) ||
    !sameArrayItems(previous.frameLayers, next.frameLayers)
  ) {
    return false;
  }
  return (Object.keys(next) as (keyof CanvasNodeProps)[]).every(
    (key) =>
      key === "edges" ||
      key === "frameLayers" ||
      Object.is(previous[key], next[key]),
  );
}

function exportFrame(node: Extract<GraphNode, { kind: "frame" }>) {
  const svg = document.querySelector<SVGSVGElement>(
    `[data-frame-preview="${node.id}"]`,
  );
  if (!svg) return;
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(node.data.width));
  clone.setAttribute("height", String(node.data.height));
  clone.removeAttribute("class");
  const url = URL.createObjectURL(
    new Blob([new XMLSerializer().serializeToString(clone)], {
      type: "image/svg+xml",
    }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `${node.data.name.trim() || "design"}.svg`;
  link.click();
  URL.revokeObjectURL(url);
}

const CanvasNode = memo(function CanvasNode({
  node,
  models,
  history,
  edges,
  run,
  uploading,
  validationHint,
  selected,
  active,
  connecting,
  zoom,
  portHitSize,
  referenceOrder,
  modelSource,
  modelConnected,
  qualityConnected,
  frameLayers,
  actions,
}: CanvasNodeProps) {
  const meta = NODE_META[node.kind];
  const Icon = meta.icon;
  const {
    onUpdateNodeData,
    onDuplicateNode,
    onRemoveNode,
    onDisconnect,
    onReorderReference,
    onRun,
    onCancel,
    onUploadFile,
    onOpenImage,
    onResultAsReference,
    onResultAsDesignImage,
    onDownloadImage,
    onNodeMouseDown,
    onConnectStart,
  } = actions;
  const connectedModelId =
    modelSource?.kind === "model" ? modelSource.data.modelId : null;

  return (
    <div
      data-node-id={node.id}
      data-node-kind={node.kind}
      onMouseDown={(event) => onNodeMouseDown(event, node)}
      className={cn(
        "absolute touch-none cursor-grab select-none rounded-lg border bg-surface shadow-[var(--shadow-md)] active:cursor-grabbing",
        selected
          ? active
            ? "border-brand/80 ring-1 ring-brand/20"
            : "border-brand/45"
          : "border-border",
      )}
      aria-selected={selected || undefined}
      style={{ left: node.x, top: node.y, width: NODE_WIDTH }}
    >
      <header
        className="flex items-center gap-1.5 rounded-t-lg border-b border-border px-2"
        style={{ height: NODE_HEADER_H }}
      >
        <Icon size={12} className="shrink-0 text-text-muted" />
        <span className="min-w-0 flex-1 truncate text-[11px] font-medium">
          {meta.label}
        </span>
        {referenceOrder > 0 ? (
          <span
            className="shrink-0 rounded-full bg-brand/15 px-1.5 py-0.5 text-[9px] font-semibold tabular-nums text-brand"
            title={`连接到生成节点时作为参考图 ${referenceOrder}`}
          >
            #{referenceOrder}
          </span>
        ) : null}
        <Button
          variant="ghost"
          type="button"
          aria-label="复制节点"
          title="复制节点"
          onMouseDown={(event) => event.stopPropagation()}
          onClick={() => onDuplicateNode(node.id)}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded p-0 text-text-muted transition-colors hover:bg-surface-2 hover:text-foreground"
        >
          <Copy size={13} />
        </Button>
        <Button
          variant="ghost"
          type="button"
          aria-label="删除节点"
          title="删除节点"
          onMouseDown={(event) => event.stopPropagation()}
          onClick={() => onRemoveNode(node.id)}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded p-0 text-text-muted transition-colors hover:bg-danger/10 hover:text-danger"
        >
          <Trash2 size={13} />
        </Button>
      </header>

      {nodeHasOutput(node.kind) ? (
        <Button
          variant="ghost"
          type="button"
          aria-label={`从「${meta.label}」连线到生成节点`}
          data-out-port-node={node.id}
          onMouseDown={(event) => onConnectStart(event, node)}
          className="group absolute z-20 flex -translate-y-1/2 cursor-crosshair items-center justify-center rounded-full border-0 bg-transparent p-0 transition-colors hover:bg-brand/10"
          style={{
            top: NODE_HEADER_H / 2,
            right: -(portHitSize / zoom) / 2,
            width: portHitSize / zoom,
            height: portHitSize / zoom,
          }}
        >
          {/* 整个按钮就是透明命中区：视觉圆点仍为 12px，触屏上命中区 48px */}
          <span
            className={cn(
              "pointer-events-none h-3 w-3 rounded-full border transition-colors",
              connecting
                ? "border-brand bg-brand"
                : "border-border-strong bg-surface group-hover:border-brand",
            )}
          />
        </Button>
      ) : null}

      {node.kind === "prompt" ? (
        <PromptNodeBody
          node={node}
          onUpdate={(patch) => onUpdateNodeData(node.id, patch)}
        />
      ) : null}
      {node.kind === "style" ? (
        <StyleNodeBody
          node={node}
          onUpdate={(patch) => onUpdateNodeData(node.id, patch)}
        />
      ) : null}
      {node.kind === "reference" ? (
        <ReferenceNodeBody
          node={node}
          history={history}
          uploading={uploading}
          onUpdate={(patch) => onUpdateNodeData(node.id, patch)}
          onUploadFile={(file) => onUploadFile(node.id, file)}
        />
      ) : null}
      {node.kind === "model" ? (
        <ModelNodeBody
          node={node}
          models={models}
          onUpdate={(patch) => onUpdateNodeData(node.id, patch)}
        />
      ) : null}
      {node.kind === "quality" ? (
        <QualityNodeBody
          node={node}
          onUpdate={(patch) => onUpdateNodeData(node.id, patch)}
        />
      ) : null}
      {node.kind === "note" ? (
        <NoteNodeBody
          node={node}
          onUpdate={(patch) => onUpdateNodeData(node.id, patch)}
        />
      ) : null}
      {node.kind === "frame" ? (
        <FrameNodeBody
          node={node}
          onUpdate={(patch) => onUpdateNodeData(node.id, patch)}
        />
      ) : null}
      {node.kind === "text" ? (
        <TextNodeBody
          node={node}
          onUpdate={(patch) => onUpdateNodeData(node.id, patch)}
        />
      ) : null}
      {node.kind === "shape" ? (
        <ShapeNodeBody
          node={node}
          onUpdate={(patch) => onUpdateNodeData(node.id, patch)}
        />
      ) : null}
      {node.kind === "design-image" ? (
        <DesignImageNodeBody
          node={node}
          onUpdate={(patch) => onUpdateNodeData(node.id, patch)}
        />
      ) : null}
      {node.kind === "generate" ? (
        <GenerateNodeBody
          node={node}
          models={models}
          edges={edges}
          run={run}
          validationHint={validationHint}
          onUpdate={(patch) => onUpdateNodeData(node.id, patch)}
          modelConnected={modelConnected}
          effectiveModelId={connectedModelId}
          effectiveSize={
            modelSource?.kind === "model" ? modelSource.data.size : undefined
          }
          effectiveN={
            modelSource?.kind === "model" ? modelSource.data.n : undefined
          }
          effectiveOutputFormat={
            modelSource?.kind === "model"
              ? modelSource.data.outputFormat
              : undefined
          }
          qualityConnected={qualityConnected}
          onRun={() => onRun(node.id)}
          onCancel={() => onCancel(node.id)}
          onDisconnect={onDisconnect}
          onReorderReference={onReorderReference}
          onOpenImage={(index) => onOpenImage(node.id, index)}
          onResultAsReference={(image) => onResultAsReference(node.id, image)}
          onResultAsDesignImage={(image) =>
            onResultAsDesignImage(node.id, image)
          }
          onDownloadImage={onDownloadImage}
        />
      ) : null}
      {node.kind === "frame" ? (
        <div className="border-t border-border p-2">
          <svg
            data-frame-preview={node.id}
            viewBox={`0 0 ${node.data.width} ${node.data.height}`}
            className="max-h-36 w-full border border-border bg-white"
            aria-label={`${node.data.name} 预览`}
          >
            <rect width="100%" height="100%" fill={node.data.background} />
            {frameLayers.map((layer) => {
              if (layer.kind === "text")
                return (
                  <text
                    key={layer.id}
                    x={layer.data.x}
                    y={layer.data.y}
                    fontSize={layer.data.fontSize}
                    fill={layer.data.color}
                  >
                    {layer.data.text}
                  </text>
                );
              if (layer.kind === "shape" && layer.data.shape === "circle")
                return (
                  <ellipse
                    key={layer.id}
                    cx={layer.data.x + layer.data.width / 2}
                    cy={layer.data.y + layer.data.height / 2}
                    rx={layer.data.width / 2}
                    ry={layer.data.height / 2}
                    fill={layer.data.fill}
                  />
                );
              if (layer.kind === "shape")
                return (
                  <rect
                    key={layer.id}
                    x={layer.data.x}
                    y={layer.data.y}
                    width={layer.data.width}
                    height={layer.data.height}
                    fill={layer.data.fill}
                  />
                );
              if (layer.kind === "design-image" && layer.data.url)
                return (
                  <image
                    key={layer.id}
                    href={layer.data.url}
                    x={layer.data.x}
                    y={layer.data.y}
                    width={layer.data.width}
                    height={layer.data.height}
                    preserveAspectRatio={
                      layer.data.fit === "cover"
                        ? "xMidYMid slice"
                        : "xMidYMid meet"
                    }
                  />
                );
              return null;
            })}
          </svg>
          <div className="mt-1.5 flex items-center justify-between text-[10px] text-text-faint">
            <span>{frameLayers.length} 个图层</span>
            <Button
              variant="ghost"
              type="button"
              onClick={() => exportFrame(node)}
              title="导出 SVG"
              aria-label="导出 SVG"
              className="flex h-6 w-6 items-center justify-center p-0 text-text-muted hover:text-foreground"
            >
              <Download size={11} />
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}, areCanvasNodePropsEqual);

const CanvasEdge = memo(function CanvasEdge({
  edge,
  fromNode,
  toNode,
  zoom,
  selected,
  onSelect,
  onPanStart,
}: {
  edge: GraphEdge;
  fromNode: GraphNode;
  toNode: GraphNode;
  zoom: number;
  selected: boolean;
  onSelect: (id: string) => void;
  onPanStart: (event: React.MouseEvent) => void;
}) {
  const path = edgePath(
    outPortAnchor(fromNode),
    inPortAnchor(toNode, edge.toPort),
  );
  return (
    <g style={{ pointerEvents: "auto" }}>
      <path
        d={path}
        fill="none"
        stroke="transparent"
        strokeWidth={24 / zoom}
        onMouseDown={(event) => {
          if (event.button === 1) {
            event.stopPropagation();
            onPanStart(event);
            return;
          }
          event.stopPropagation();
          event.preventDefault();
          onSelect(edge.id);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onSelect(edge.id);
        }}
        className="cursor-pointer"
      />
      <path
        d={path}
        fill="none"
        strokeWidth={selected ? 2.5 : 1.5}
        className={cn(
          "pointer-events-none transition-colors",
          selected ? "stroke-brand" : "stroke-text-faint",
        )}
      />
    </g>
  );
});

const NodeInputPorts = memo(function NodeInputPorts({
  node,
  zoom,
  portHitSize,
  connectingFromId,
  connectingFromKind,
}: {
  node: GraphNode;
  zoom: number;
  portHitSize: number;
  connectingFromId: string | null;
  connectingFromKind: NodeKind | null;
}) {
  const ports = node.kind === "frame" ? FRAME_INPUT_PORTS : INPUT_PORTS;
  return ports.map((port) => {
    const anchor = inPortAnchor(node, port);
    const valid =
      connectingFromKind !== null &&
      connectingFromId !== node.id &&
      nodeCanConnectToPort(connectingFromKind, port);
    return (
      <span
        key={`${node.id}-${port}`}
        data-in-port-node={node.id}
        data-in-port-key={port}
        className={cn(
          "absolute z-20 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-transparent transition-colors",
          valid ? "bg-brand/10" : "hover:bg-brand/10",
        )}
        style={{
          left: anchor.x,
          top: anchor.y,
          width: portHitSize / zoom,
          height: portHitSize / zoom,
        }}
      >
        <span
          className={cn(
            "h-3 w-3 rounded-full border transition-colors",
            valid
              ? "border-brand bg-brand/60"
              : "border-border-strong bg-surface",
          )}
        />
      </span>
    );
  });
});

export function NodeCanvas({
  tool = "select",
  focusRequest,
  onSelectionChange,
  graph,
  models,
  history,
  runs,
  uploads,
  validationHints,
  onMoveNodes,
  onInteractionEnd,
  onUpdateNodeData,
  onDuplicateNode,
  onDuplicateNodes,
  onRemoveNode,
  onRemoveNodes,
  onConnect,
  onReorderReference,
  onDisconnect,
  onViewportChange,
  onRun,
  onCancel,
  onUploadFile,
  onDropFiles,
  onOpenImage,
  onResultAsReference,
  onResultAsDesignImage,
  onDownloadImage,
}: NodeCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const interactionRectRef = useRef<DOMRect | null>(null);
  const interactionNodeHeights = useRef(new Map<string, number>());
  const [selection, setSelection] = useState<Selection>(null);
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([]);
  const [connecting, setConnecting] = useState<Connecting | null>(null);
  const [panning, setPanning] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [selectionMarquee, setSelectionMarquee] =
    useState<SelectionMarquee | null>(null);
  const [fileDragActive, setFileDragActive] = useState(false);
  const fileDragDepthRef = useRef(0);
  const [canvasMenu, setCanvasMenu] = useState<{ x: number; y: number } | null>(
    null,
  );
  const coarsePointer = useCoarsePointer();
  const portHitSize = coarsePointer ? PORT_HIT_TOUCH_SIZE : PORT_HIT_SIZE;
  const touchRef = useRef<TouchGesture>(emptyTouchGesture());
  const longPressTimerRef = useRef<number | null>(null);
  const lastTouchAtRef = useRef(0);

  const { viewport } = graph;
  const nodesRef = useRef(graph.nodes);
  const graphRef = useRef(graph);
  const selectedNodeIdsRef = useRef(selectedNodeIds);
  const nodeActionRef = useRef<ParentNodeActions>({
    onUpdateNodeData,
    onDuplicateNode,
    onRemoveNode,
    onDisconnect,
    onReorderReference,
    onRun,
    onCancel,
    onUploadFile,
    onOpenImage,
    onResultAsReference,
    onResultAsDesignImage,
    onDownloadImage,
  });
  nodesRef.current = graph.nodes;
  graphRef.current = graph;
  selectedNodeIdsRef.current = selectedNodeIds;

  useEffect(() => {
    onSelectionChange?.(selectedNodeIds);
  }, [onSelectionChange, selectedNodeIds]);

  useEffect(() => {
    if (
      !focusRequest ||
      !nodesRef.current.some((node) => node.id === focusRequest.id)
    )
      return;
    setSelection({ kind: "node", id: focusRequest.id });
    setSelectedNodeIds([focusRequest.id]);
  }, [focusRequest]);

  useEffect(() => {
    const ids = new Set(graph.nodes.map((node) => node.id));
    setSelectedNodeIds((current) =>
      current.every((id) => ids.has(id))
        ? current
        : current.filter((id) => ids.has(id)),
    );
    setSelection((current) =>
      current?.kind === "node" && !ids.has(current.id) ? null : current,
    );
  }, [graph.nodes]);
  nodeActionRef.current = {
    onUpdateNodeData,
    onDuplicateNode,
    onRemoveNode,
    onDisconnect,
    onReorderReference,
    onRun,
    onCancel,
    onUploadFile,
    onOpenImage,
    onResultAsReference,
    onResultAsDesignImage,
    onDownloadImage,
  };

  const selectedEdge =
    selection?.kind === "edge"
      ? (graph.edges.find((edge) => edge.id === selection.id) ?? null)
      : null;

  const toWorld = useCallback((clientX: number, clientY: number) => {
    const rect =
      interactionRectRef.current ??
      containerRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    const current = graphRef.current.viewport;
    return {
      x: (clientX - rect.left - current.x) / current.zoom,
      y: (clientY - rect.top - current.y) / current.zoom,
    };
  }, []);

  const findInputPortAtPoint = useCallback(
    (clientX: number, clientY: number, fromId: string) => {
      const rect =
        interactionRectRef.current ??
        containerRef.current?.getBoundingClientRect();
      if (!rect) return null;
      const current = graphRef.current;
      const fromNode = current.nodes.find((item) => item.id === fromId);
      if (!fromNode) return null;
      const candidates: {
        nodeId: string;
        port: InputPort;
        distance: number;
      }[] = [];
      for (const node of current.nodes) {
        if (node.id === fromId) continue;
        if (node.kind !== "generate" && node.kind !== "frame") continue;
        const ports = node.kind === "frame" ? FRAME_INPUT_PORTS : INPUT_PORTS;
        for (const port of ports) {
          if (!nodeCanConnectToPort(fromNode.kind, port)) continue;
          const anchor = inPortAnchor(node, port);
          const x =
            rect.left + current.viewport.x + anchor.x * current.viewport.zoom;
          const y =
            rect.top + current.viewport.y + anchor.y * current.viewport.zoom;
          const distance = Math.hypot(clientX - x, clientY - y);
          if (distance <= PORT_SNAP_RADIUS) {
            candidates.push({ nodeId: node.id, port, distance });
          }
        }
      }
      return candidates.sort((a, b) => a.distance - b.distance)[0] ?? null;
    },
    [],
  );

  // ─── 滚轮缩放（以指针为中心） ───
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const handleWheel = (event: WheelEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const scrollHost = target?.closest(
        "textarea, input, select, [contenteditable='true'], [data-node-scrollable]",
      );
      // 节点内的提示词、历史图片等滚动容器优先消费滚轮，避免被画布缩放截走。
      if (scrollHost) return;
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      const current = graphRef.current.viewport;
      const next = clampZoom(current.zoom * Math.exp(-event.deltaY * 0.0012));
      const scale = next / current.zoom;
      onViewportChange({
        zoom: next,
        x: px - (px - current.x) * scale,
        y: py - (py - current.y) * scale,
      });
    };
    el.addEventListener("wheel", handleWheel, { passive: false });
    return () => el.removeEventListener("wheel", handleWheel);
  }, [onViewportChange]);

  // ─── Delete/Backspace 删除选中节点或连线 ───
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (!containerRef.current?.contains(document.activeElement)) return;
      if (
        target?.closest("input, textarea, select, [contenteditable='true']")
      ) {
        return;
      }
      const modifier = event.metaKey || event.ctrlKey;
      if (event.code === "Space") {
        event.preventDefault();
        setSpaceHeld(true);
        return;
      }
      if (event.key === "Escape") {
        setSelectedNodeIds([]);
        setSelection(null);
        setCanvasMenu(null);
        return;
      }
      if (modifier && event.key.toLowerCase() === "a") {
        event.preventDefault();
        const ids = nodesRef.current.map((node) => node.id);
        setSelectedNodeIds(ids);
        setSelection(ids.length ? { kind: "node", id: ids.at(-1)! } : null);
        return;
      }
      if (modifier && event.key.toLowerCase() === "d") {
        event.preventDefault();
        const ids = onDuplicateNodes(selectedNodeIds);
        if (ids?.length) {
          setSelectedNodeIds(ids);
          setSelection({ kind: "node", id: ids.at(-1)! });
        }
        return;
      }
      if (modifier && event.key.toLowerCase() === "c") {
        if (selectedNodeIds.length === 0) return;
        event.preventDefault();
        clipboardRef.current = [...selectedNodeIds];
        return;
      }
      if (modifier && event.key.toLowerCase() === "v") {
        if (clipboardRef.current.length === 0) return;
        event.preventDefault();
        const copied = onDuplicateNodes(clipboardRef.current);
        if (copied?.length) {
          setSelectedNodeIds(copied);
          setSelection({ kind: "node", id: copied.at(-1)! });
        }
        return;
      }
      if (event.key !== "Delete" && event.key !== "Backspace") return;
      if (selection?.kind === "node") {
        event.preventDefault();
        if (selectedNodeIds.length > 1) onRemoveNodes(selectedNodeIds);
        else onRemoveNode(selection.id);
        setSelectedNodeIds([]);
        setSelection(null);
      } else if (selection?.kind === "edge") {
        event.preventDefault();
        onDisconnect(selection.id);
        setSelection(null);
      }
    };
    const releaseSpace = (event: KeyboardEvent) => {
      if (event.code === "Space") setSpaceHeld(false);
    };
    const blur = () => setSpaceHeld(false);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", releaseSpace);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", releaseSpace);
      window.removeEventListener("blur", blur);
    };
  }, [
    onDisconnect,
    onDuplicateNodes,
    onRemoveNode,
    onRemoveNodes,
    selectedNodeIds,
    selection,
  ]);

  // ─── 拖拽交互：鼠标事件 + window 级监听 + ref ───
  // 不用 PointerEvent：部分浏览器/内嵌 webview 不下发 pointer 事件，
  // 鼠标事件是全环境兼容的兜底方案。
  type DragInfo =
    | { type: "pan"; startX: number; startY: number; base: Viewport }
    | {
        type: "node";
        ids: string[];
        offsets: Record<string, { x: number; y: number }>;
      }
    | { type: "connect"; from: string }
    | {
        type: "marquee";
        startX: number;
        startY: number;
        baseSelection: string[];
      };

  const dragRef = useRef<DragInfo | null>(null);
  const clipboardRef = useRef<string[]>([]);
  const latestRef = useRef({
    toWorld,
    findInputPortAtPoint,
    onViewportChange,
    onMoveNodes,
    onConnect,
    onInteractionEnd,
  });
  latestRef.current = {
    toWorld,
    findInputPortAtPoint,
    onViewportChange,
    onMoveNodes,
    onConnect,
    onInteractionEnd,
  };

  const mouseMoveFrameRef = useRef<number | null>(null);
  const pendingMouseMoveRef = useRef<{
    clientX: number;
    clientY: number;
  } | null>(null);

  /** 触屏交互后浏览器补发的合成鼠标事件（以及 700ms 内的鼠标事件）一律跳过。 */
  const isSyntheticMouse = useCallback(
    (event: MouseEventWithTouchCapabilities | null | undefined) => {
      if (!event) return false;
      if (event.sourceCapabilities?.firesTouchEvents) return true;
      return Date.now() - lastTouchAtRef.current < TOUCH_MOUSE_WINDOW_MS;
    },
    [],
  );

  // ─── 拖拽核心：只依赖 clientX/clientY，鼠标与触屏（pointermove/pointerup）共用 ───
  const applyDragMove = useCallback((clientX: number, clientY: number) => {
    const drag = dragRef.current;
    if (!drag) return;
    const latest = latestRef.current;
    if (drag.type === "pan") {
      latest.onViewportChange({
        zoom: drag.base.zoom,
        x: drag.base.x + (clientX - drag.startX),
        y: drag.base.y + (clientY - drag.startY),
      });
    } else if (drag.type === "node") {
      const pos = latest.toWorld(clientX, clientY);
      const firstId = drag.ids[0];
      const firstOffset = firstId ? drag.offsets[firstId] : undefined;
      if (firstOffset) {
        const nextFirstX = pos.x - firstOffset.x;
        const nextFirstY = pos.y - firstOffset.y;
        latest.onMoveNodes(
          drag.ids.map((id) => {
            const offset = drag.offsets[id] ?? firstOffset;
            return {
              id,
              x: Math.round(nextFirstX + firstOffset.x - offset.x),
              y: Math.round(nextFirstY + firstOffset.y - offset.y),
            };
          }),
        );
      }
    } else if (drag.type === "marquee") {
      const cursor = latest.toWorld(clientX, clientY);
      const bounds = normalizeBounds(
        drag.startX,
        drag.startY,
        cursor.x,
        cursor.y,
      );
      setSelectionMarquee(bounds);
      const hitIds = nodesRef.current
        .filter((node) =>
          boundsIntersect(bounds, {
            x: node.x,
            y: node.y,
            width: NODE_WIDTH,
            height:
              interactionNodeHeights.current.get(node.id) ??
              estimatedNodeHeight(node),
          }),
        )
        .map((node) => node.id);
      const merged = drag.baseSelection.length
        ? [...new Set([...drag.baseSelection, ...hitIds])]
        : hitIds;
      setSelectedNodeIds((current) =>
        current.length === merged.length &&
        current.every((id, index) => id === merged[index])
          ? current
          : merged,
      );
      const nextSelection = merged.length
        ? ({ kind: "node", id: merged.at(-1)! } as const)
        : null;
      setSelection((current) =>
        current?.kind === nextSelection?.kind &&
        current?.id === nextSelection?.id
          ? current
          : nextSelection,
      );
    } else {
      setConnecting((current) =>
        current
          ? { ...current, cursor: latest.toWorld(clientX, clientY) }
          : current,
      );
    }
  }, []);

  /** 松手：结束拖拽；连线时先命中原生端口元素，再用 findInputPortAtPoint 吸附。 */
  const completeDrag = useCallback((clientX: number, clientY: number) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    latestRef.current.onInteractionEnd();
    setPanning(false);
    if (drag.type === "marquee") setSelectionMarquee(null);
    if (drag.type === "connect") {
      const elementAtPoint =
        typeof document.elementFromPoint === "function"
          ? document.elementFromPoint(clientX, clientY)
          : null;
      const hit = elementAtPoint?.closest("[data-in-port-node]") ?? null;
      const directTo = hit?.getAttribute("data-in-port-node");
      const directPort = hit?.getAttribute(
        "data-in-port-key",
      ) as InputPort | null;
      const snapped = latestRef.current.findInputPortAtPoint(
        clientX,
        clientY,
        drag.from,
      );
      const directNode = directTo
        ? graphRef.current.nodes.find((node) => node.id === directTo)
        : undefined;
      const directIsValid = Boolean(
        directNode &&
        directPort &&
        directNode.id !== drag.from &&
        nodeCanConnectToPort(
          graphRef.current.nodes.find((node) => node.id === drag.from)?.kind ??
            "note",
          directPort,
        ),
      );
      const to = directIsValid ? directTo : snapped?.nodeId;
      const toPort = directIsValid ? directPort : snapped?.port;
      if (to && toPort) {
        latestRef.current.onConnect(drag.from, to, toPort);
      }
      setConnecting(null);
    }
    interactionRectRef.current = null;
  }, []);

  /** 取消（窗口失焦、pointercancel）：不完成连线。 */
  const cancelDrag = useCallback(() => {
    dragRef.current = null;
    interactionRectRef.current = null;
    latestRef.current.onInteractionEnd();
    setPanning(false);
    setConnecting(null);
    setSelectionMarquee(null);
  }, []);

  // ─── 鼠标：window 级监听 + rAF 节流（触屏合成事件在这里被过滤） ───
  useEffect(() => {
    const cancelScheduledMove = () => {
      if (mouseMoveFrameRef.current !== null) {
        window.cancelAnimationFrame(mouseMoveFrameRef.current);
        mouseMoveFrameRef.current = null;
      }
    };
    const flushMouseMove = () => {
      mouseMoveFrameRef.current = null;
      const pending = pendingMouseMoveRef.current;
      pendingMouseMoveRef.current = null;
      if (pending) applyDragMove(pending.clientX, pending.clientY);
    };
    const handleMove = (event: MouseEvent) => {
      if (!dragRef.current) return;
      if (isSyntheticMouse(event)) return;
      pendingMouseMoveRef.current = {
        clientX: event.clientX,
        clientY: event.clientY,
      };
      if (mouseMoveFrameRef.current === null) {
        mouseMoveFrameRef.current =
          window.requestAnimationFrame(flushMouseMove);
      }
    };

    const handleUp = (event: MouseEvent) => {
      if (!dragRef.current) return;
      if (isSyntheticMouse(event)) return;
      pendingMouseMoveRef.current = {
        clientX: event.clientX,
        clientY: event.clientY,
      };
      cancelScheduledMove();
      flushMouseMove();
      completeDrag(event.clientX, event.clientY);
    };

    const handleBlur = () => {
      cancelScheduledMove();
      pendingMouseMoveRef.current = null;
      cancelDrag();
    };

    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
    window.addEventListener("blur", handleBlur);
    return () => {
      cancelScheduledMove();
      pendingMouseMoveRef.current = null;
      interactionRectRef.current = null;
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
      window.removeEventListener("blur", handleBlur);
    };
  }, [applyDragMove, cancelDrag, completeDrag, isSyntheticMouse]);

  const beginPanAt = useCallback((clientX: number, clientY: number) => {
    interactionRectRef.current = null;
    dragRef.current = {
      type: "pan",
      startX: clientX,
      startY: clientY,
      base: graphRef.current.viewport,
    };
    setPanning(true);
  }, []);

  const startPan = useCallback(
    (event: React.MouseEvent) => {
      event.preventDefault();
      beginPanAt(event.clientX, event.clientY);
    },
    [beginPanAt],
  );

  // ─── 空白处框选；中键始终平移，即使指针停在节点上 ───
  const handleCanvasMouseDown = (event: React.MouseEvent) => {
    // 触屏交互后浏览器补发的合成鼠标事件：画布、节点、连线都不再处理，避免重复
    if (isSyntheticMouse(event.nativeEvent)) return;
    setCanvasMenu(null);
    if (event.button === 1) {
      startPan(event);
      return;
    }
    if (event.button !== 0) return;
    const target = event.target as Element | null;
    if (
      target?.closest(
        "[data-node-id], [data-in-port-node], button, input, textarea, select, a",
      )
    ) {
      return;
    }
    interactionRectRef.current =
      containerRef.current?.getBoundingClientRect() ?? null;
    const start = toWorld(event.clientX, event.clientY);
    interactionNodeHeights.current = new Map(
      Array.from(
        containerRef.current?.querySelectorAll<HTMLElement>("[data-node-id]") ??
          [],
        (element) => [
          element.dataset.nodeId!,
          element.getBoundingClientRect().height /
            graphRef.current.viewport.zoom,
        ],
      ),
    );
    dragRef.current = {
      type: "marquee",
      startX: start.x,
      startY: start.y,
      baseSelection: event.shiftKey ? selectedNodeIds : [],
    };
    setSelectionMarquee({ x: start.x, y: start.y, width: 0, height: 0 });
    if (!event.shiftKey) {
      setSelectedNodeIds([]);
      setSelection(null);
    }
  };

  const beginNodeDrag = useCallback(
    (node: GraphNode, clientX: number, clientY: number) => {
      const selectedIds = selectedNodeIdsRef.current;
      interactionRectRef.current =
        containerRef.current?.getBoundingClientRect() ?? null;
      const origin = toWorld(clientX, clientY);
      const ids = selectedIds.includes(node.id) ? selectedIds : [node.id];
      if (!selectedIds.includes(node.id)) setSelectedNodeIds([node.id]);
      const idSet = new Set(ids);
      const offsets = Object.fromEntries(
        graphRef.current.nodes
          .filter((candidate) => idSet.has(candidate.id))
          .map((candidate) => [
            candidate.id,
            { x: origin.x - candidate.x, y: origin.y - candidate.y },
          ]),
      );
      dragRef.current = { type: "node", ids, offsets };
    },
    [toWorld],
  );

  const beginConnect = useCallback(
    (node: GraphNode, clientX: number, clientY: number) => {
      interactionRectRef.current =
        containerRef.current?.getBoundingClientRect() ?? null;
      dragRef.current = { type: "connect", from: node.id };
      setConnecting({
        from: node.id,
        cursor: toWorld(clientX, clientY),
      });
    },
    [toWorld],
  );

  // ─── 节点拖拽（整张卡片，除表单控件与端口） ───
  const handleNodeMouseDown = useCallback(
    (event: React.MouseEvent, node: GraphNode) => {
      if (isSyntheticMouse(event.nativeEvent)) return;
      if (event.button === 1) {
        event.stopPropagation();
        startPan(event);
        return;
      }
      if (event.button !== 0) return;
      event.stopPropagation();
      setSelection({ kind: "node", id: node.id });
      if (event.shiftKey) {
        setSelectedNodeIds((current) => {
          const next = current.includes(node.id)
            ? current.filter((id) => id !== node.id)
            : [...current, node.id];
          setSelection(next.length ? { kind: "node", id: node.id } : null);
          return next;
        });
        return;
      }
      const selectedIds = selectedNodeIdsRef.current;
      const target = event.target as HTMLElement;
      if (
        target.closest(
          "input, textarea, select, option, button, summary, a, [data-in-port-node]",
        )
      ) {
        if (!selectedIds.includes(node.id)) setSelectedNodeIds([node.id]);
        return;
      }
      event.preventDefault();
      beginNodeDrag(node, event.clientX, event.clientY);
    },
    [beginNodeDrag, isSyntheticMouse, startPan],
  );

  // ─── 连线：从输出端口拖出 ───
  const handleConnectStart = useCallback(
    (event: React.MouseEvent, node: GraphNode) => {
      if (isSyntheticMouse(event.nativeEvent)) return;
      if (event.button !== 0) return;
      event.stopPropagation();
      event.preventDefault();
      beginConnect(node, event.clientX, event.clientY);
    },
    [beginConnect, isSyntheticMouse],
  );

  const clearLongPressTimer = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearLongPressTimer, [clearLongPressTimer]);

  /** 长按空白处 / 右键：在画布坐标系里打开画布菜单。 */
  const openCanvasMenu = useCallback((clientX: number, clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const left = Math.min(
      Math.max(8, clientX - rect.left),
      Math.max(8, rect.width - 184),
    );
    const top = Math.min(
      Math.max(8, clientY - rect.top),
      Math.max(8, rect.height - 200),
    );
    setCanvasMenu({ x: left, y: top });
  }, []);

  const selectAllNodes = () => {
    const ids = nodesRef.current.map((node) => node.id);
    setSelectedNodeIds(ids);
    setSelection(ids.length ? { kind: "node", id: ids.at(-1)! } : null);
    setCanvasMenu(null);
  };

  const zoomAtCenter = (factor: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    const current = graphRef.current.viewport;
    const zoom = clampZoom(current.zoom * factor);
    if (!rect) {
      onViewportChange({ ...current, zoom });
      return;
    }
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const scale = zoom / current.zoom;
    onViewportChange({
      zoom,
      x: cx - (cx - current.x) * scale,
      y: cy - (cy - current.y) * scale,
    });
  };

  // ─── 触屏/触控笔：单指平移与拖节点、双指缩放、端口拖线、轻点、长按 ───
  // 鼠标事件保持上面的原流程；这里只处理 pointerType 为 touch/pen 的指针，
  // 并且用 isSyntheticMouse 屏蔽触屏后浏览器补发的 mousedown/mouseup。
  const handleTouchPointerDown = (
    event: React.PointerEvent<HTMLDivElement>,
  ) => {
    if (!isTouchPointerType(event.pointerType)) return;
    if (event.button > 0) return;
    const state = touchRef.current;
    lastTouchAtRef.current = Date.now();
    if (state.mode === "idle" && !state.pointers.has(event.pointerId)) {
      // 上一轮手势已结束（可能漏了 pointerup），清掉残留指针与拖拽
      state.pointers.clear();
      if (dragRef.current) cancelDrag();
    }
    state.pointers.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    });

    // 第二根手指落下：结束单指拖拽，转为以两指中点为中心的缩放 + 平移
    if (state.pointers.size === 2) {
      clearLongPressTimer();
      if (dragRef.current) {
        if (dragRef.current.type === "connect") {
          dragRef.current = null;
          setConnecting(null);
          interactionRectRef.current = null;
        } else {
          completeDrag(event.clientX, event.clientY);
        }
      }
      const [first, second] = Array.from(state.pointers.values());
      const rect = containerRef.current?.getBoundingClientRect();
      const base = graphRef.current.viewport;
      state.mode = "pinch";
      state.dragging = false;
      state.moved = true;
      state.nodeId = null;
      state.pinch = {
        distance: Math.max(
          1,
          Math.hypot(second.x - first.x, second.y - first.y),
        ),
        midX: (first.x + second.x) / 2 - (rect?.left ?? 0),
        midY: (first.y + second.y) / 2 - (rect?.top ?? 0),
        left: rect?.left ?? 0,
        top: rect?.top ?? 0,
        base,
      };
      return;
    }
    if (state.pointers.size > 2) return;

    // 单指新手势
    clearLongPressTimer();
    state.mode = "blank";
    state.dragging = false;
    state.moved = false;
    state.longPressFired = false;
    state.nodeId = null;
    state.pinch = null;
    state.startX = event.clientX;
    state.startY = event.clientY;
    setCanvasMenu(null);

    const target = event.target as Element | null;
    const outPort = target?.closest("[data-out-port-node]");
    const nodeElement = target?.closest("[data-node-id]");
    const control = target?.closest(
      "input, textarea, select, option, button, summary, a, [contenteditable='true'], [data-in-port-node], [data-canvas-floating]",
    );

    if (outPort) {
      const outNodeId = outPort.getAttribute("data-out-port-node");
      const node = outNodeId
        ? graphRef.current.nodes.find((item) => item.id === outNodeId)
        : undefined;
      if (node) {
        event.preventDefault();
        state.mode = "connect";
        beginConnect(node, event.clientX, event.clientY);
        return;
      }
    }

    if (control) {
      // 输入框、按钮、端口等交给浏览器：保证触屏上能聚焦、输入和点击
      state.mode = "idle";
      return;
    }

    containerRef.current?.focus({ preventScroll: true });

    if (tool === "hand" || spaceHeld) {
      state.mode = "pan";
      state.dragging = true;
      beginPanAt(event.clientX, event.clientY);
      return;
    }

    if (nodeElement) {
      const nodeId = nodeElement.getAttribute("data-node-id");
      const node = nodeId
        ? graphRef.current.nodes.find((item) => item.id === nodeId)
        : undefined;
      if (node) {
        state.mode = "node";
        state.nodeId = node.id;
        setSelection({ kind: "node", id: node.id });
        setSelectedNodeIds((current) =>
          current.includes(node.id) ? current : [node.id],
        );
        return;
      }
    }

    // 空白处：轻点取消选择、拖动平移、长按打开画布菜单（触屏不做框选）
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      const current = touchRef.current;
      if (current.mode !== "blank" || current.dragging || current.moved) return;
      current.longPressFired = true;
      openCanvasMenu(current.startX, current.startY);
      if (typeof navigator.vibrate === "function") navigator.vibrate(10);
    }, LONG_PRESS_MS);
  };

  const handleTouchPointerMove = useCallback(
    (event: PointerEvent) => {
      const state = touchRef.current;
      if (!state.pointers.has(event.pointerId)) return;
      // 只跳过鼠标；个环境 pointermove 的 pointerType 可能为空，这里不做严格判定
      if (event.pointerType === "mouse") return;
      lastTouchAtRef.current = Date.now();
      state.pointers.set(event.pointerId, {
        x: event.clientX,
        y: event.clientY,
      });

      if (state.mode === "pinch") {
        const gesture = state.pinch;
        if (!gesture) return;
        const [first, second] = Array.from(state.pointers.values());
        if (!first || !second) return;
        const distance = Math.hypot(second.x - first.x, second.y - first.y);
        const zoom = clampZoom(
          gesture.base.zoom * (distance / gesture.distance),
        );
        const scale = zoom / gesture.base.zoom;
        latestRef.current.onViewportChange({
          zoom,
          // 以两指中点为锚点缩放，同时跟随中点平移
          x:
            (first.x + second.x) / 2 -
            gesture.left -
            (gesture.midX - gesture.base.x) * scale,
          y:
            (first.y + second.y) / 2 -
            gesture.top -
            (gesture.midY - gesture.base.y) * scale,
        });
        return;
      }

      if (state.mode === "idle") return;
      // 长按已经弹出菜单：保持不动直到松手，避免菜单下面同时在平移
      if (state.longPressFired) return;

      if (!state.dragging) {
        const dx = event.clientX - state.startX;
        const dy = event.clientY - state.startY;
        if (Math.hypot(dx, dy) <= TOUCH_SLOP) return;
        state.moved = true;
        state.dragging = true;
        clearLongPressTimer();
        if (state.mode === "blank") {
          // 触屏上空白处单指拖动 = 平移画布
          beginPanAt(event.clientX, event.clientY);
        } else if (state.mode === "node" && state.nodeId) {
          const node = graphRef.current.nodes.find(
            (item) => item.id === state.nodeId,
          );
          if (node) beginNodeDrag(node, state.startX, state.startY);
        }
      }

      if (state.dragging || state.mode === "connect") {
        applyDragMove(event.clientX, event.clientY);
      }
    },
    [applyDragMove, beginNodeDrag, beginPanAt, clearLongPressTimer],
  );

  const handleTouchPointerUp = useCallback(
    (event: PointerEvent) => {
      const state = touchRef.current;
      if (!state.pointers.has(event.pointerId)) return;
      if (event.pointerType === "mouse") return;
      lastTouchAtRef.current = Date.now();
      state.pointers.set(event.pointerId, {
        x: event.clientX,
        y: event.clientY,
      });
      clearLongPressTimer();

      if (state.mode === "pinch") {
        state.pointers.delete(event.pointerId);
        state.dragging = false;
        if (state.pointers.size >= 2) return;
        state.pinch = null;
        if (state.pointers.size === 1) {
          // 还剩一根手指：接着平移
          const [remaining] = Array.from(state.pointers.values());
          state.mode = "pan";
          state.dragging = true;
          beginPanAt(remaining.x, remaining.y);
          return;
        }
        state.mode = "idle";
        return;
      }

      const wasDragging = state.dragging;
      state.pointers.delete(event.pointerId);
      if (state.mode === "connect" || wasDragging) {
        // 连线松手：completeDrag 里用 findInputPortAtPoint 吸附输入端口
        applyDragMove(event.clientX, event.clientY);
        completeDrag(event.clientX, event.clientY);
      } else if (
        state.mode === "blank" &&
        !state.moved &&
        !state.longPressFired
      ) {
        // 轻点空白 = 取消选择
        setSelectedNodeIds([]);
        setSelection(null);
      }
      state.mode = "idle";
      state.dragging = false;
      state.moved = false;
      state.longPressFired = false;
      state.nodeId = null;
      state.pinch = null;
    },
    [applyDragMove, beginPanAt, clearLongPressTimer, completeDrag],
  );

  const handleTouchPointerCancel = useCallback(
    (event: PointerEvent) => {
      const state = touchRef.current;
      if (!state.pointers.has(event.pointerId)) return;
      state.pointers.delete(event.pointerId);
      clearLongPressTimer();
      if (state.mode === "pinch" && state.pointers.size >= 2) return;
      if (state.mode === "pinch" && state.pointers.size === 1) {
        const [remaining] = Array.from(state.pointers.values());
        state.pinch = null;
        state.mode = "pan";
        state.dragging = true;
        beginPanAt(remaining.x, remaining.y);
        return;
      }
      if (dragRef.current) cancelDrag();
      state.mode = "idle";
      state.dragging = false;
      state.moved = false;
      state.longPressFired = false;
      state.nodeId = null;
      state.pinch = null;
    },
    [beginPanAt, cancelDrag, clearLongPressTimer],
  );

  useEffect(() => {
    const move = (event: PointerEvent) => handleTouchPointerMove(event);
    const up = (event: PointerEvent) => handleTouchPointerUp(event);
    const cancel = (event: PointerEvent) => handleTouchPointerCancel(event);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
    };
  }, [handleTouchPointerCancel, handleTouchPointerMove, handleTouchPointerUp]);

  const hasDraggedFiles = (event: React.DragEvent) =>
    Array.from(event.dataTransfer.types).includes("Files");

  const handleDragEnter = (event: React.DragEvent) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    fileDragDepthRef.current += 1;
    setFileDragActive(true);
  };

  const handleDragLeave = (event: React.DragEvent) => {
    if (!hasDraggedFiles(event)) return;
    fileDragDepthRef.current = Math.max(0, fileDragDepthRef.current - 1);
    if (fileDragDepthRef.current === 0) setFileDragActive(false);
  };

  const handleDrop = (event: React.DragEvent) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    fileDragDepthRef.current = 0;
    setFileDragActive(false);
    const files = Array.from(event.dataTransfer.files).filter((file) =>
      ["image/png", "image/jpeg", "image/webp"].includes(file.type),
    );
    if (files.length === 0) return;
    onDropFiles(files, toWorld(event.clientX, event.clientY));
  };

  const nodeActions = useMemo<CanvasNodeActions>(
    () => ({
      onUpdateNodeData: (id, patch) =>
        nodeActionRef.current.onUpdateNodeData(id, patch),
      onDuplicateNode: (id) => nodeActionRef.current.onDuplicateNode(id),
      onRemoveNode: (id) => nodeActionRef.current.onRemoveNode(id),
      onDisconnect: (id) => nodeActionRef.current.onDisconnect(id),
      onReorderReference: (id, direction) =>
        nodeActionRef.current.onReorderReference(id, direction),
      onRun: (id) => nodeActionRef.current.onRun(id),
      onCancel: (id) => nodeActionRef.current.onCancel(id),
      onUploadFile: (id, file) => nodeActionRef.current.onUploadFile(id, file),
      onOpenImage: (id, index) => nodeActionRef.current.onOpenImage(id, index),
      onResultAsReference: (id, image) =>
        nodeActionRef.current.onResultAsReference(id, image),
      onResultAsDesignImage: (id, image) =>
        nodeActionRef.current.onResultAsDesignImage(id, image),
      onDownloadImage: (image) => nodeActionRef.current.onDownloadImage(image),
      onNodeMouseDown: handleNodeMouseDown,
      onConnectStart: handleConnectStart,
    }),
    [handleConnectStart, handleNodeMouseDown],
  );
  const handleSelectEdge = useCallback((id: string) => {
    setSelection({ kind: "edge", id });
    setSelectedNodeIds([]);
  }, []);

  const nodeById = useMemo(
    () => new Map(graph.nodes.map((node) => [node.id, node])),
    [graph.nodes],
  );
  const selectedNodeIdSet = useMemo(
    () => new Set(selectedNodeIds),
    [selectedNodeIds],
  );
  const relations = useMemo(() => {
    const referenceGroups = new Map<string, GraphEdge[]>();
    const referenceOrders = new Map<string, number>();
    const modelSources = new Map<string, GraphNode>();
    const connectedPorts = new Set<string>();
    const frameLayers = new Map<string, GraphNode[]>();
    const incomingEdges = new Map<string, GraphEdge[]>();
    for (const edge of graph.edges) {
      const incoming = incomingEdges.get(edge.to) ?? [];
      incoming.push(edge);
      incomingEdges.set(edge.to, incoming);
      if (edge.toPort === "reference") {
        const group = referenceGroups.get(edge.to) ?? [];
        group.push(edge);
        referenceGroups.set(edge.to, group);
      }
      if (edge.toPort === "model" || edge.toPort === "quality") {
        connectedPorts.add(`${edge.to}:${edge.toPort}`);
      }
      if (edge.toPort === "model") {
        const source = nodeById.get(edge.from);
        if (source) modelSources.set(edge.to, source);
      }
      if (edge.toPort === "layer") {
        const source = nodeById.get(edge.from);
        if (source) {
          const layers = frameLayers.get(edge.to) ?? [];
          layers.push(source);
          frameLayers.set(edge.to, layers);
        }
      }
    }
    for (const group of referenceGroups.values()) {
      group.forEach((edge, index) => referenceOrders.set(edge.from, index + 1));
    }
    return {
      referenceOrders,
      modelSources,
      connectedPorts,
      frameLayers,
      incomingEdges,
    };
  }, [graph.edges, nodeById]);
  const connectingFrom = connecting ? nodeById.get(connecting.from) : undefined;

  return (
    <div
      ref={containerRef}
      data-node-canvas
      tabIndex={0}
      aria-label="节点编辑区"
      onMouseDownCapture={(event) => {
        // 触屏后浏览器补发的合成 mousedown：画布与节点都不再走鼠标流程，
        // 只保留输入框/按钮等控件的原生聚焦与点击。
        if (isSyntheticMouse(event.nativeEvent)) {
          const pressed = event.target as HTMLElement;
          if (
            !pressed.closest(
              "input, textarea, select, button, a, [contenteditable='true']",
            )
          ) {
            event.preventDefault();
            event.stopPropagation();
          }
          return;
        }
        const target = event.target as HTMLElement;
        if (
          !target.closest(
            "input, textarea, select, button, a, [contenteditable='true']",
          )
        )
          containerRef.current?.focus({ preventScroll: true });
        if (
          event.button === 1 ||
          (event.button === 0 && (tool === "hand" || spaceHeld))
        ) {
          event.stopPropagation();
          startPan(event);
        }
      }}
      onPointerDown={handleTouchPointerDown}
      onMouseDown={handleCanvasMouseDown}
      onContextMenu={(event) => {
        const target = event.target as HTMLElement;
        if (
          target.closest("input, textarea, select, [contenteditable='true']")
        ) {
          return;
        }
        // 画布内不弹系统菜单：右键与长按共用同一个画布菜单
        event.preventDefault();
        openCanvasMenu(event.clientX, event.clientY);
      }}
      onAuxClick={(event) => {
        if (event.button === 1) event.preventDefault();
      }}
      onDragEnter={handleDragEnter}
      onDragOver={(event) => {
        if (!hasDraggedFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={cn(
        "relative h-full w-full touch-none overflow-hidden bg-background outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-brand/50",
        panning
          ? "cursor-grabbing"
          : tool === "hand" || spaceHeld
            ? "cursor-grab"
            : "cursor-default",
      )}
      style={{
        backgroundImage:
          "radial-gradient(circle, rgb(var(--border) / 0.8) 1px, transparent 1px)",
        backgroundSize: `${24 * viewport.zoom}px ${24 * viewport.zoom}px`,
        backgroundPosition: `${viewport.x}px ${viewport.y}px`,
        // 触屏长按不弹系统选词/系统菜单，统一由画布手势处理
        WebkitTouchCallout: "none",
      }}
    >
      <div
        className="absolute left-0 top-0"
        style={{
          transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
          transformOrigin: "0 0",
        }}
      >
        {/* 连线层 */}
        <svg
          className="absolute left-0 top-0"
          style={{ overflow: "visible", pointerEvents: "none" }}
          width={1}
          height={1}
        >
          {graph.edges.map((edge) => {
            const fromNode = nodeById.get(edge.from);
            const toNode = nodeById.get(edge.to);
            if (!fromNode || !toNode) return null;
            return (
              <CanvasEdge
                key={edge.id}
                edge={edge}
                fromNode={fromNode}
                toNode={toNode}
                zoom={viewport.zoom}
                selected={
                  selection?.kind === "edge" && selection.id === edge.id
                }
                onSelect={handleSelectEdge}
                onPanStart={startPan}
              />
            );
          })}
          {connecting && connectingFrom ? (
            <path
              d={edgePath(outPortAnchor(connectingFrom), connecting.cursor)}
              fill="none"
              strokeWidth={1.5}
              strokeDasharray="6 4"
              className="stroke-brand"
            />
          ) : null}
        </svg>

        {/* 节点层 */}
        {graph.nodes.map((node) => (
          <CanvasNode
            key={node.id}
            node={node}
            models={models}
            history={history}
            edges={relations.incomingEdges.get(node.id) ?? EMPTY_EDGES}
            run={runs[node.id] ?? IDLE_RUN}
            uploading={Boolean(uploads[node.id])}
            validationHint={validationHints[node.id] ?? null}
            selected={selectedNodeIdSet.has(node.id)}
            active={selection?.kind === "node" && selection.id === node.id}
            connecting={connecting?.from === node.id}
            zoom={viewport.zoom}
            portHitSize={portHitSize}
            referenceOrder={relations.referenceOrders.get(node.id) ?? 0}
            modelSource={relations.modelSources.get(node.id)}
            modelConnected={relations.connectedPorts.has(`${node.id}:model`)}
            qualityConnected={relations.connectedPorts.has(
              `${node.id}:quality`,
            )}
            frameLayers={relations.frameLayers.get(node.id) ?? EMPTY_NODES}
            actions={nodeActions}
          />
        ))}

        {/* 输入端口锚点（生成节点，位置与 PORT_ROW 行高严格对齐） */}
        {graph.nodes
          .filter((node) => node.kind === "generate" || node.kind === "frame")
          .map((node) => (
            <NodeInputPorts
              key={node.id}
              node={node}
              zoom={viewport.zoom}
              portHitSize={portHitSize}
              connectingFromId={connecting?.from ?? null}
              connectingFromKind={connectingFrom?.kind ?? null}
            />
          ))}
        {selectionMarquee ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute z-40 border border-brand bg-brand/10"
            style={{
              left: selectionMarquee.x,
              top: selectionMarquee.y,
              width: selectionMarquee.width,
              height: selectionMarquee.height,
            }}
          />
        ) : null}
      </div>

      {selectedNodeIds.length > 0 ? (
        <div
          data-canvas-floating
          onMouseDown={(event) => event.stopPropagation()}
          className="absolute bottom-28 left-1/2 z-40 flex max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-2 rounded-md border border-border bg-surface px-3 py-2 text-xs shadow-[var(--shadow-md)]"
        >
          <span className="whitespace-nowrap tabular-nums text-text-muted">
            已选 {selectedNodeIds.length} 个节点
          </span>
          <Button
            variant="ghost"
            type="button"
            aria-label="复制所选节点"
            title="复制所选节点"
            onMouseDown={(event) => event.stopPropagation()}
            onClick={() => {
              const copied = onDuplicateNodes(selectedNodeIds);
              if (copied?.length) {
                setSelectedNodeIds(copied);
                setSelection({ kind: "node", id: copied.at(-1)! });
              }
            }}
            className="h-8 w-8 rounded p-0 text-text-muted hover:bg-surface-2 hover:text-foreground"
          >
            <Copy size={15} />
          </Button>
          <Button
            variant="ghost"
            type="button"
            aria-label="删除所选节点"
            title="删除所选节点"
            onMouseDown={(event) => event.stopPropagation()}
            onClick={() => {
              onRemoveNodes(selectedNodeIds);
              setSelectedNodeIds([]);
              setSelection(null);
            }}
            className="h-8 w-8 rounded p-0 text-danger hover:bg-danger/10"
          >
            <Trash2 size={15} />
          </Button>
        </div>
      ) : null}

      {selectedEdge ? (
        <div
          data-canvas-floating
          onMouseDown={(event) => event.stopPropagation()}
          className="absolute bottom-28 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 rounded-md border border-brand/40 bg-surface px-3 py-2 text-xs shadow-[var(--shadow-md)]"
        >
          <Unlink size={12} className="text-brand" />
          <span className="text-text-muted">已选中连线</span>
          <Button
            variant="ghost"
            type="button"
            aria-label="断开选中连线"
            title="断开选中连线"
            onMouseDown={(event) => event.stopPropagation()}
            onClick={() => {
              onDisconnect(selectedEdge.id);
              setSelection(null);
            }}
            className="h-8 w-8 rounded p-0 text-danger hover:bg-danger/10"
          >
            <Unlink size={15} />
          </Button>
        </div>
      ) : null}

      {graph.nodes.length === 0 ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <p className="text-xs text-text-faint">暂无节点</p>
        </div>
      ) : null}

      {fileDragActive ? (
        <div className="pointer-events-none absolute inset-3 z-50 flex items-center justify-center rounded-lg border border-dashed border-brand bg-background/75 backdrop-blur-[2px]">
          <div className="flex items-center gap-2 text-sm font-medium text-foreground">
            <ImagePlus size={16} className="text-brand" />
            添加参考图
          </div>
        </div>
      ) : null}

      {canvasMenu ? (
        <div
          role="menu"
          aria-label="画布菜单"
          className="absolute z-50 w-44 overflow-hidden rounded-md border border-border bg-surface py-1 text-xs shadow-[var(--shadow-md)]"
          style={{ left: canvasMenu.x, top: canvasMenu.y }}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.preventDefault()}
        >
          <button
            type="button"
            role="menuitem"
            onClick={selectAllNodes}
            className={CANVAS_MENU_ITEM_CLASS}
          >
            全选节点
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={selectedNodeIds.length === 0}
            onClick={() => {
              const copied = onDuplicateNodes(selectedNodeIds);
              if (copied?.length) {
                setSelectedNodeIds(copied);
                setSelection({ kind: "node", id: copied.at(-1)! });
              }
              setCanvasMenu(null);
            }}
            className={CANVAS_MENU_ITEM_CLASS}
          >
            复制所选节点
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={selectedNodeIds.length === 0}
            onClick={() => {
              onRemoveNodes(selectedNodeIds);
              setSelectedNodeIds([]);
              setSelection(null);
              setCanvasMenu(null);
            }}
            className={CANVAS_MENU_ITEM_CLASS}
          >
            删除所选节点
          </button>
          <div className="my-1 h-px bg-border" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              zoomAtCenter(1 / graphRef.current.viewport.zoom);
              setCanvasMenu(null);
            }}
            className={CANVAS_MENU_ITEM_CLASS}
          >
            重置缩放为 100%
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setSelectedNodeIds([]);
              setSelection(null);
              setCanvasMenu(null);
            }}
            className={CANVAS_MENU_ITEM_CLASS}
          >
            取消选择
          </button>
        </div>
      ) : null}
    </div>
  );
}
