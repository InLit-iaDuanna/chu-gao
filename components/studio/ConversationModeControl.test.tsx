import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

import { TALK_PERSONAS } from "@/lib/chat-conversation-mode";

import {
  ConversationModeControl,
  useTalkPersona,
} from "./ConversationModeControl";

beforeEach(() => localStorage.clear());

it("offers Xiie's personality for 对谈 and 倾听, and reports the pick", async () => {
  const onChange = vi.fn();
  const onPersonaChange = vi.fn();
  render(
    <ConversationModeControl
      mode="dialogue"
      persona="sharp"
      onChange={onChange}
      onPersonaChange={onPersonaChange}
    />,
  );
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("button", { name: "对话模式：对谈 · 毒舌损友" }),
  );
  const menu = screen.getByRole("menu");
  expect(menu.getAttribute("aria-label")).toBe("对话模式");
  // The popup must scroll on a small phone instead of running off screen.
  // The bound lives in the .ui-menu-scroll utility, which survives the old
  // WebViews that drop the max-h-[…var(…)] form.
  expect(menu.className).toContain("ui-menu-scroll");
  expect(screen.getByText("Xiie 的性格")).toBeVisible();
  for (const item of TALK_PERSONAS)
    expect(
      screen.getByRole("menuitemradio", { name: new RegExp(item.label) }),
    ).toBeVisible();
  const current = screen.getByRole("menuitemradio", { name: /毒舌损友/ });
  expect(current).toHaveAttribute("aria-checked", "true");
  await user.click(screen.getByRole("menuitemradio", { name: /慵懒随性/ }));
  expect(onPersonaChange).toHaveBeenCalledWith("lazy");
  expect(onChange).not.toHaveBeenCalled();
});

it("keeps 详答 free of a personality list", async () => {
  render(
    <ConversationModeControl
      mode="detail"
      onChange={vi.fn()}
      onPersonaChange={vi.fn()}
    />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "对话模式：详答" }));
  expect(screen.queryByText("Xiie 的性格")).not.toBeInTheDocument();
  expect(screen.getByRole("menuitemradio", { name: /详答/ })).toHaveAttribute(
    "aria-checked",
    "true",
  );
});

it("remembers the persona per conversation, next to the mode", async () => {
  function Harness({ id }: { id: string | null }) {
    const [persona, setPersona] = useTalkPersona(id);
    return (
      <button type="button" onClick={() => setPersona("calm")}>
        {persona}
      </button>
    );
  }
  const view = render(<Harness id="c1" />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "gentle" }));
  expect(
    screen.getByRole("button", { name: "calm" }),
    "the pick applies at once",
  ).toBeInTheDocument();
  expect(localStorage.getItem("chugao.talk-persona.v1.c1")).toBe("calm");
  // Another conversation starts at the default, and c1 keeps its own.
  view.rerender(<Harness id="c2" />);
  expect(screen.getByRole("button", { name: "gentle" })).toBeInTheDocument();
  view.rerender(<Harness id="c1" />);
  expect(screen.getByRole("button", { name: "calm" })).toBeInTheDocument();
});
