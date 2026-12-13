import { fireEvent, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { renderWithProviders } from "../test/render";
import { AgentGroup } from "./AgentGroup";

const cardName = "Helper isn’t connected right now.";
const findCard = () => screen.getByRole("region", { name: cardName });

function renderGroup(isAdmin = true) {
  const onAgent = vi.fn();
  const onPick = vi.fn();
  const onPage = vi.fn();
  const view = renderWithProviders(
    <AgentGroup
      agent={{ state: "disconnected", name: "Helper", lastHeardAt: "2026-11-17T00:00:00Z", tokenName: "Example token" }}
      activity={{ claimed: 0, answeredUnseen: 0 }}
      expireDays={7}
      onAgent={onAgent}
      onPick={onPick}
      onPage={onPage}
      connection={{ publicUrl: "https://purser.example.com", isAdmin }}
    />,
  );
  const agent = screen.getByRole("button", { name: "Helper not connected" });
  return { ...view, agent, onAgent, onPick, onPage };
}

it("opens one disconnected card on hover and copies the instructions without closing it", async () => {
  const { user, agent, onAgent } = renderGroup();
  const writeText = vi.spyOn(navigator.clipboard, "writeText");
  await user.hover(agent);

  const card = findCard();
  const copy = within(card).getByRole("button", { name: "Copy instructions" });
  expect(card).toHaveTextContent(/Last heard from .* with the token Example token/);
  expect(card).toHaveTextContent("Unanswered items expire after 7 days.");
  expect(card).toHaveTextContent("wss://purser.example.com/agent-ui/socket");
  expect(within(card).getByRole("link", { name: "Create a token…" })).toHaveAttribute("href", "/settings/agents");
  expect(within(card).getByRole("link", { name: "purser-ui skill" })).toBeVisible();

  await user.hover(copy);
  expect(findCard()).toBe(card);
  await user.click(copy);
  expect(writeText).toHaveBeenCalledWith(
    "Connect to the Purser UI at wss://purser.example.com/agent-ui/socket with your Purser token, or check for agent requests with the list_agent_requests tool. " +
    "Answer each question or change request that arrives, reading and changing data only through Purser’s MCP tools. Follow the purser-ui skill.",
  );
  expect(within(card).getByRole("button", { name: "Copied" })).toBeVisible();
  expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(onAgent).not.toHaveBeenCalled();
});

it("puts Copy next in the Tab order and returns focus to the agent on Escape", async () => {
  const { user, agent } = renderGroup(false);
  await user.tab();
  expect(agent).toHaveFocus();
  const card = findCard();
  expect(card).toHaveTextContent("Ask a Purser admin to create a token for your agent.");
  expect(within(card).queryByRole("link", { name: "Create a token…" })).not.toBeInTheDocument();

  await user.tab();
  expect(within(card).getByRole("button", { name: "Copy instructions" })).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(card).not.toBeInTheDocument();
  expect(agent).toHaveFocus();
  await user.tab();
  expect(screen.getByRole("button", { name: "Ask Helper" })).toHaveFocus();
});

it.each(["Helper", "not connected"])("opens the card when tapping %s and opens the panel on the next tap", async (label) => {
  const { user, agent, onAgent } = renderGroup();
  const target = within(agent).getByText(label);
  const tap = () => user.pointer([{ keys: "[TouchA>]", target }, { keys: "[/TouchA]", target }]);
  await tap();
  expect(findCard()).toBeVisible();
  expect(onAgent).not.toHaveBeenCalled();

  await tap();
  expect(screen.queryByRole("region", { name: cardName })).not.toBeInTheDocument();
  expect(onAgent).toHaveBeenCalledOnce();
});

it("keeps the disconnected tools available without opening a card or hint", async () => {
  const { user, onPick, onPage } = renderGroup();
  for (const name of ["Ask Helper", "Have Helper change…", "Ask about this page"]) {
    const button = screen.getByRole("button", { name });
    await user.hover(button);
    expect(screen.queryByRole("region", { name: cardName })).not.toBeInTheDocument();
    expect(button).not.toHaveAttribute("data-state");
    await user.click(button);
    expect(screen.queryByRole("region", { name: cardName })).not.toBeInTheDocument();
  }
  expect(onPick).toHaveBeenNthCalledWith(1, "question");
  expect(onPick).toHaveBeenNthCalledWith(2, "change");
  expect(onPage).toHaveBeenCalledOnce();
});

it("keeps its position on resize and returns focus if the window can no longer fit it", async () => {
  const { user, agent } = renderGroup();
  const group = screen.getByRole("group", { name: "Your AI agent, Helper" });
  const bounds = vi.spyOn(group, "getBoundingClientRect").mockReturnValue(new DOMRect(304, 24, 480, 42));
  await user.tab();
  await user.tab();
  const card = findCard();
  expect(within(card).getByRole("button", { name: "Copy instructions" })).toHaveFocus();

  vi.stubGlobal("innerWidth", 1000);
  bounds.mockReturnValue(new DOMRect(16, 68, 368, 76));
  fireEvent(window, new Event("resize"));
  expect(card).toHaveStyle({ left: "304px", top: "66px" });

  vi.stubGlobal("innerWidth", 390);
  fireEvent(window, new Event("resize"));
  expect(card).not.toBeInTheDocument();
  expect(agent).toHaveFocus();
  await user.hover(agent);
  expect(findCard()).toHaveStyle({ left: "16px", top: "144px" });
});
