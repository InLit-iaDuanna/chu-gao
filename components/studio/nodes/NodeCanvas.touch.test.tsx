import {
  act,
  createEvent,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NodeCanvas } from "./NodeCanvas";
import type { GraphNode, NodeGraphState } from "./node-graph-types";

/**
 * jsdom 没有 PointerEvent，fireEvent.pointerDown 会退化成 Event，
 * React 的 SyntheticPointerEvent 就拿不到 pointerId/pointerType。
 * 这里做最小 polyfill，让 pointer 事件带上手势需要的字段。
 */
class PointerEventPolyfill extends MouseEvent {
  readonly pointerId: number;
  readonly pointerType: string;
  readonly isPrimary: boolean;
  readonly width: number;
  readonly height: number;
  readonly pressure: number;

  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 0;
    this.pointerType = init.pointerType ?? "";
    this.isPrimary = init.isPrimary ?? false;
    this.width = init.width ?? 1;
    this.height = init.height ?? 1;
    this.pressure = init.pressure ?? 0.5;
  }
}

if (typeof window.PointerEvent === "undefined") {
  Object.defineProperty(window, "PointerEvent", {
    configurable: true,
    writable: true,
    value: PointerEventPolyfill,
  });
}

/** 单指/多指触摸事件的初始化参数。 */
function touch(
  pointerId: number,
  clientX: number,
  clientY: number,
  extra: Partial<PointerEventInit> = {},
): PointerEventInit {
  return {
    pointerId,
    pointerType: "touch",
    isPrimary: pointerId === 1,
    clientX,
    clientY,
    button: 0,
    buttons: 1,
    ...extra,
  };
}

const LIFTED: Partial<PointerEventInit> = { button: 0, buttons: 0 };

function makeGraph(): NodeGraphState {
  return {
    nodes: [
      { id: "prompt-1", kind: "prompt", x: 0, y: 0, data: { text: "" } },
      {
        id: "model-1",
        kind: "model",
        x: 0,
        y: 300,
        data: { modelId: null, n: 1 },
      },
      { id: "generate-1", kind: "generate", x: 600, y: 100, data: {} },
    ],
    edges: [],
    viewport: { x: 0, y: 0, zoom: 1 },
  };
}

/**
 * 用受控组件包一层 NodeCanvas：拖拽/缩放/连线都真正回写到 graph，
 * 这样断言既能看到回调参数，也能看到 DOM 里的位置变化。
 */
function renderCanvas(initial: NodeGraphState = makeGraph()) {
  const spies = {
    onMoveNodes: vi.fn(),
    onViewportChange: vi.fn(),
    onConnect: vi.fn(),
    onInteractionEnd: vi.fn(),
    onUpdateNodeData: vi.fn(),
  };

  function Harness() {
    const [graph, setGraph] = useState<NodeGraphState>(initial);
    return (
      <NodeCanvas
        tool="select"
        graph={graph}
        models={[]}
        history={[]}
        runs={{}}
        uploads={{}}
        validationHints={{}}
        onMoveNodes={(moves) => {
          spies.onMoveNodes(moves);
          setGraph((current) => ({
            ...current,
            nodes: current.nodes.map((node) => {
              const move = moves.find((item) => item.id === node.id);
              return move ? { ...node, x: move.x, y: move.y } : node;
            }),
          }));
        }}
        onInteractionEnd={spies.onInteractionEnd}
        onUpdateNodeData={(id, patch) => {
          spies.onUpdateNodeData(id, patch);
          setGraph((current) => ({
            ...current,
            nodes: current.nodes.map((node) =>
              node.id === id
                ? ({ ...node, data: { ...node.data, ...patch } } as GraphNode)
                : node,
            ),
          }));
        }}
        onDuplicateNode={() => undefined}
        onDuplicateNodes={() => undefined}
        onRemoveNode={() => undefined}
        onRemoveNodes={() => undefined}
        onConnect={spies.onConnect}
        onReorderReference={() => undefined}
        onDisconnect={() => undefined}
        onViewportChange={(viewport) => {
          spies.onViewportChange(viewport);
          setGraph((current) => ({ ...current, viewport }));
        }}
        onRun={() => undefined}
        onCancel={() => undefined}
        onUploadFile={() => undefined}
        onDropFiles={() => undefined}
        onOpenImage={() => undefined}
        onResultAsReference={() => undefined}
        onResultAsDesignImage={() => undefined}
        onDownloadImage={() => undefined}
      />
    );
  }

  const view = render(<Harness />);
  const canvas =
    view.container.querySelector<HTMLElement>("[data-node-canvas]")!;
  const node = (id: string) =>
    view.container.querySelector<HTMLElement>(`[data-node-id="${id}"]`)!;
  return { view, spies, canvas, node };
}

describe("NodeCanvas 触屏手势", () => {
  beforeEach(() => {
    // jsdom 没实现布局，getBoundingClientRect 全是 0，画布坐标 == client 坐标
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      width: 390,
      height: 700,
      top: 0,
      left: 0,
      right: 390,
      bottom: 700,
      toJSON: () => ({}),
    } as DOMRect);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("单指拖动节点会改变节点位置", () => {
    const { canvas, node, spies } = renderCanvas();
    const card = node("prompt-1");
    expect(card.style.left).toBe("0px");

    fireEvent.pointerDown(card, touch(1, 20, 20));
    // 超过 8px 阈值才算拖拽；节点从按下点开始跟手
    fireEvent.pointerMove(canvas, touch(1, 80, 60));
    fireEvent.pointerUp(canvas, touch(1, 80, 60, LIFTED));

    expect(spies.onMoveNodes).toHaveBeenCalled();
    expect(spies.onMoveNodes).toHaveBeenLastCalledWith([
      { id: "prompt-1", x: 60, y: 40 },
    ]);
    expect(node("prompt-1").style.left).toBe("60px");
    expect(node("prompt-1").style.top).toBe("40px");
    expect(spies.onInteractionEnd).toHaveBeenCalledTimes(1);
  });

  it("单指拖动空白处平移画布（触屏不做框选）", () => {
    const { canvas, spies } = renderCanvas();

    fireEvent.pointerDown(canvas, touch(1, 100, 100));
    // 第一次越过阈值只用来起手，之后按位移平移
    fireEvent.pointerMove(canvas, touch(1, 150, 130));
    fireEvent.pointerMove(canvas, touch(1, 200, 160));
    fireEvent.pointerUp(canvas, touch(1, 200, 160, LIFTED));

    expect(spies.onViewportChange).toHaveBeenLastCalledWith({
      zoom: 1,
      x: 50,
      y: 30,
    });
  });

  it("双指以中点为锚点缩放，并沿用 0.25~1.75 的缩放上下限", () => {
    const { canvas, spies } = renderCanvas();

    fireEvent.pointerDown(canvas, touch(1, 100, 100));
    fireEvent.pointerDown(canvas, touch(2, 200, 100));
    // 两指间距 100 → 140，以中点 (150,100) 为中心放大到 1.4
    fireEvent.pointerMove(canvas, touch(2, 240, 100));

    const zoomed = spies.onViewportChange.mock.lastCall?.[0] as {
      zoom: number;
      x: number;
      y: number;
    };
    expect(zoomed.zoom).toBeCloseTo(1.4, 5);
    // 中点保持不动的推导：x = mid - (startMid - base.x) * scale
    expect(zoomed.x).toBeCloseTo(-40, 5);
    expect(zoomed.y).toBeCloseTo(-40, 5);

    // 间距拉到 300 时被上限钳制到 1.75
    fireEvent.pointerMove(canvas, touch(2, 400, 100));
    expect(spies.onViewportChange.mock.lastCall?.[0]).toMatchObject({
      zoom: 1.75,
    });

    fireEvent.pointerUp(canvas, touch(2, 400, 100, LIFTED));
    fireEvent.pointerUp(canvas, touch(1, 100, 100, LIFTED));
  });

  it("从输出端口单指拖出，松手吸附到输入端口建立连线", () => {
    const { canvas, spies } = renderCanvas();
    const outPort = canvas.querySelector<HTMLElement>(
      '[data-out-port-node="prompt-1"]',
    )!;
    expect(outPort).not.toBeNull();

    // generate-1 的 prompt 输入端口锚点 = (600, 100 + 34 + 11)
    fireEvent.pointerDown(outPort, touch(1, 250, 17));
    fireEvent.pointerMove(canvas, touch(1, 520, 120));
    fireEvent.pointerUp(canvas, touch(1, 604, 148, LIFTED));

    expect(spies.onConnect).toHaveBeenCalledTimes(1);
    expect(spies.onConnect).toHaveBeenCalledWith(
      "prompt-1",
      "generate-1",
      "prompt",
    );
  });

  it("轻点节点选中，轻点空白取消选择", () => {
    const { canvas, node } = renderCanvas();

    fireEvent.pointerDown(node("prompt-1"), touch(1, 20, 20));
    fireEvent.pointerUp(canvas, touch(1, 20, 20, LIFTED));
    expect(node("prompt-1").getAttribute("aria-selected")).toBe("true");

    fireEvent.pointerDown(canvas, touch(1, 300, 600));
    fireEvent.pointerUp(canvas, touch(1, 300, 600, LIFTED));
    expect(node("prompt-1").getAttribute("aria-selected")).toBeNull();
  });

  it("空白处长按 500ms 打开画布菜单，移动超过 8px 则取消", () => {
    vi.useFakeTimers();
    const { canvas } = renderCanvas();

    fireEvent.pointerDown(canvas, touch(1, 120, 400));
    act(() => {
      vi.advanceTimersByTime(560);
    });
    expect(screen.getByRole("menu", { name: "画布菜单" })).toBeTruthy();
    fireEvent.pointerUp(canvas, touch(1, 120, 400, LIFTED));

    // 先移动再等待：长按被取消，不会弹菜单
    fireEvent.pointerDown(canvas, touch(1, 120, 400));
    fireEvent.pointerMove(canvas, touch(1, 140, 400));
    act(() => {
      vi.advanceTimersByTime(800);
    });
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.pointerUp(canvas, touch(1, 140, 400, LIFTED));
  });

  it("触屏后浏览器补发的 mouse 事件不会再走一遍鼠标流程", () => {
    const { canvas, node } = renderCanvas();

    fireEvent.pointerDown(node("prompt-1"), touch(1, 20, 20));
    fireEvent.pointerUp(canvas, touch(1, 20, 20, LIFTED));
    expect(node("prompt-1").getAttribute("aria-selected")).toBe("true");

    // 浏览器在 tap 之后补发的合成 mousedown/mouseup：不应把选中切到另一个节点
    fireEvent.mouseDown(node("model-1"), {
      button: 0,
      clientX: 20,
      clientY: 320,
    });
    fireEvent.mouseUp(canvas, { button: 0, clientX: 20, clientY: 320 });
    expect(node("prompt-1").getAttribute("aria-selected")).toBe("true");
    expect(node("model-1").getAttribute("aria-selected")).toBeNull();
  });

  it("按在输入框上不阻止默认行为，也不会拖动节点", () => {
    const { canvas, node, spies } = renderCanvas();
    const textarea = node("prompt-1").querySelector("textarea")!;

    const down = createEvent.pointerDown(textarea, touch(1, 20, 60));
    fireEvent(textarea, down);
    expect(down.defaultPrevented).toBe(false);

    fireEvent.pointerMove(canvas, touch(1, 90, 150));
    fireEvent.pointerUp(canvas, touch(1, 90, 150, LIFTED));
    expect(spies.onMoveNodes).not.toHaveBeenCalled();

    fireEvent.change(textarea, { target: { value: "触屏输入" } });
    expect(spies.onUpdateNodeData).toHaveBeenCalledWith("prompt-1", {
      text: "触屏输入",
    });
    expect(textarea.value).toBe("触屏输入");
  });

  it("鼠标拖拽行为保持原样", () => {
    const { canvas, node, spies } = renderCanvas();

    fireEvent.mouseDown(node("prompt-1"), {
      button: 0,
      clientX: 20,
      clientY: 20,
    });
    fireEvent.mouseMove(canvas, { clientX: 60, clientY: 60 });
    fireEvent.mouseUp(canvas, { button: 0, clientX: 60, clientY: 60 });

    expect(spies.onMoveNodes).toHaveBeenLastCalledWith([
      { id: "prompt-1", x: 40, y: 40 },
    ]);
    expect(node("prompt-1").style.left).toBe("40px");
  });
});
