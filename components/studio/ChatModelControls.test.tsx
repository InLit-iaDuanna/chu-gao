import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { ChatModelOption } from "@/lib/chat-model-options";
import { ChatModelControls } from "./ChatModelControls";

const fixed: ChatModelOption = {
  id: "fixed",
  displayName: "固定点价",
  reasoningEfforts: [],
  credits: 2,
  supportsVision: false,
  maxReferenceImages: 0,
};
const opus: ChatModelOption = {
  ...fixed,
  id: "claude-opus-5-5",
  displayName: "Opus 5.5",
  credits: 0,
  pricing: {
    type: "per_million_tokens",
    input: 100,
    output: 500,
    cacheRead: 5,
    cacheCreation: 60,
  },
  reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
  defaultReasoningEffort: "low",
  multiplier: 1,
};

it("lists models the way Claude's picker does: name, one line, a check", async () => {
  const onSelectModel = vi.fn();
  render(
    <ChatModelControls
      models={[fixed, opus]}
      model={fixed}
      onSelectModel={onSelectModel}
      onReasoningEffortChange={vi.fn()}
    />,
  );
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("button", { name: "模型与思考强度：固定点价" }),
  );
  const current = screen.getByRole("menuitemradio", { name: /固定点价/ });
  expect(current).toHaveAttribute("aria-checked", "true");
  expect(within(current).getByText("2 积分 / 轮")).toBeVisible();
  const option = screen.getByRole("menuitemradio", { name: /Opus 5.5/ });
  expect(within(option).getByText(/长文与复杂推理 · 按用量计费/)).toBeVisible();
  expect(within(option).queryByText(/百万 Token/)).not.toBeInTheDocument();
  // A model without effort levels has no effort row.
  expect(
    screen.queryByRole("menuitem", { name: "思考强度" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText("思考强度")).not.toBeInTheDocument();
  await user.click(option);
  expect(onSelectModel).toHaveBeenCalledWith(opus.id);
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
});

it("marks every per-token model with its multiplier against Opus 5.5", async () => {
  const sol: ChatModelOption = {
    ...opus,
    id: "gpt-6.2-sol",
    displayName: "GPT-6.2 Sol",
    multiplier: 0.8,
  };
  const astra: ChatModelOption = {
    ...opus,
    id: "gpt-6.2-astra",
    displayName: "GPT-6.2 Astra",
    multiplier: 4,
  };
  render(
    <ChatModelControls
      models={[fixed, opus, sol, astra]}
      model={opus}
      onSelectModel={vi.fn()}
      onReasoningEffortChange={vi.fn()}
    />,
  );
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("button", { name: /模型与思考强度：Opus 5.5/ }),
  );
  const row = (name: RegExp) => screen.getByRole("menuitemradio", { name });
  expect(within(row(/Opus 5\.5/)).getByText("×1")).toBeVisible();
  expect(within(row(/GPT-6\.2 Sol/)).getByText("×0.8")).toBeVisible();
  expect(within(row(/GPT-6\.2 Astra/)).getByText("×4")).toBeVisible();
  // A flat per-turn price has no multiplier to show.
  expect(within(row(/固定点价/)).queryByText(/^×/)).not.toBeInTheDocument();
  expect(screen.getByText("倍率以 Opus 5.5 为 1× 基准")).toBeVisible();
});

it("offers the effort levels inline and marks the default and the current one", async () => {
  const onReasoningEffortChange = vi.fn();
  render(
    <ChatModelControls
      models={[fixed, opus]}
      model={opus}
      reasoningEffort="high"
      onSelectModel={vi.fn()}
      onReasoningEffortChange={onReasoningEffortChange}
    />,
  );
  const user = userEvent.setup();
  const trigger = screen.getByRole("button", {
    name: "模型与思考强度：Opus 5.5，High",
  });
  expect(trigger).toHaveTextContent("Opus 5.5High");
  await user.click(trigger);
  const levels = await screen.findAllByRole("button", {
    name: /^(Low|Medium|High|XHigh|Max)/,
  });
  expect(levels.map((item) => item.textContent?.replace("默认", ""))).toEqual([
    "Low",
    "Medium",
    "High",
    "XHigh",
    "Max",
  ]);
  expect(screen.getByRole("button", { name: /^High/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(
    within(screen.getByRole("button", { name: /^Low/ })).getByText("默认"),
  ).toBeVisible();
  // One row at 320px: no wrapping, labels never break, buttons may shrink.
  const levelRow = levels[0].parentElement;
  expect(levelRow).toHaveClass("flex", "flex-nowrap");
  expect(levelRow).not.toHaveClass("flex-wrap");
  for (const level of levels) {
    expect(level).toHaveClass("min-w-0", "whitespace-nowrap");
  }
  await user.click(screen.getByRole("button", { name: /^Max/ }));
  expect(onReasoningEffortChange).toHaveBeenCalledTimes(1);
  expect(onReasoningEffortChange).toHaveBeenCalledWith("max");
  // A plain button, not a menu item: the menu stays open for another pick.
  expect(screen.getByRole("menu")).toBeInTheDocument();
});

it("is one flat menu with a fixed height and an inline check on the current model", async () => {
  render(
    <ChatModelControls
      models={[fixed, opus]}
      model={opus}
      reasoningEffort="high"
      onSelectModel={vi.fn()}
      onReasoningEffortChange={vi.fn()}
    />,
  );
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("button", { name: /模型与思考强度：Opus 5\.5/ }),
  );
  const menus = screen.getAllByRole("menu");
  expect(menus).toHaveLength(1);
  const menu = menus[0];
  // No nested submenu: its trigger would be a menuitem with aria-haspopup.
  expect(within(menu).queryAllByRole("menuitem")).toHaveLength(0);
  expect(menu.querySelector("[aria-haspopup]")).toBeNull();
  // A fixed, computable height cap; never Radix's available-height variable.
  expect(menu).toHaveClass(
    "max-h-[min(60dvh,420px)]",
    "overflow-y-auto",
    "overscroll-contain",
    "studio-model-menu-scroll",
  );
  expect(menu.className).not.toMatch(/available-height/);
  // 6px top and bottom inside the scrolled content.
  expect(menu.firstElementChild).toHaveClass("p-1.5");

  const current = screen.getByRole("menuitemradio", { name: /Opus 5\.5/ });
  const other = screen.getByRole("menuitemradio", { name: /固定点价/ });
  expect(current).toHaveAttribute("aria-checked", "true");
  expect(current.querySelectorAll("svg.lucide-check")).toHaveLength(1);
  expect(other.querySelector("svg.lucide-check")).toBeNull();
  // No Menu.ItemIndicator: it renders a span carrying data-state in the item.
  for (const item of screen.getAllByRole("menuitemradio")) {
    expect(item.querySelector("[data-state]")).toBeNull();
  }
  // The only check on the page sits inside the current row.
  expect(document.querySelectorAll("svg.lucide-check")).toHaveLength(1);
});

it("scrolls the current model into view each time the menu opens", async () => {
  const targets: Array<[Element, unknown]> = [];
  const scrollIntoView = vi
    .spyOn(HTMLElement.prototype, "scrollIntoView")
    .mockImplementation(function (this: HTMLElement, options) {
      targets.push([this, options]);
    });
  try {
    render(
      <ChatModelControls
        models={[fixed, opus]}
        model={opus}
        onSelectModel={vi.fn()}
        onReasoningEffortChange={vi.fn()}
      />,
    );
    const user = userEvent.setup();
    const trigger = screen.getByRole("button", {
      name: /模型与思考强度：Opus 5\.5/,
    });
    await user.click(trigger);
    expect(targets).toHaveLength(1);
    expect(targets[0][0]).toBe(
      screen.getByRole("menuitemradio", { name: /Opus 5\.5/ }),
    );
    expect(targets[0][1]).toEqual({ block: "nearest" });

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    await user.click(trigger);
    expect(targets).toHaveLength(2);
    expect(targets[1][0]).toBe(
      screen.getByRole("menuitemradio", { name: /Opus 5\.5/ }),
    );
    expect(targets[1][1]).toEqual({ block: "nearest" });
  } finally {
    scrollIntoView.mockRestore();
  }
});

it("still opens where scrollIntoView does not exist", async () => {
  const original = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollIntoView",
  );
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  try {
    expect(
      (document.body as Partial<HTMLElement>).scrollIntoView,
    ).toBeUndefined();
    render(
      <ChatModelControls
        models={[fixed, opus]}
        model={opus}
        onSelectModel={vi.fn()}
        onReasoningEffortChange={vi.fn()}
      />,
    );
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: /模型与思考强度：Opus 5\.5/ }),
    );
    expect(
      screen.getByRole("menuitemradio", { name: /Opus 5\.5/ }),
    ).toHaveAttribute("aria-checked", "true");
  } finally {
    if (original) {
      Object.defineProperty(HTMLElement.prototype, "scrollIntoView", original);
    }
  }
});
