import { screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { apiMock, mockApi, ok } from "../test/api";
import { renderWithProviders } from "../test/render";
import { AgentProvider, useAgentUi } from "./AgentProvider";
import type { Thread, ThreadChanges, ThreadEntry } from "./panelClient";
import { createMockAgentUi } from "./testClient";

const at = "2026-12-12T15:00:00Z";
const question: ThreadEntry = {
  id: "message", seq: 1, at, kind: "question", author_name: "Demo member",
  text: "What is this charge?", refs: [], suggested_change: null, mode: "question", outcome: null,
};
const answer: ThreadEntry = {
  id: "answer", seq: 3, at, kind: "answer", author_name: null,
  text: "**Monthly bill**\n\n- First entry\n- Second entry\n\n1. Compare the dates\n\n<em>literal markup</em> [linked words](https://example.com) ![sample image](https://example.com/photo.png)",
  refs: [{ kind: "transaction", id: "earlier", label: "Last month's charge" }],
  suggested_change: "track it as a monthly bill", mode: "question", outcome: "answered",
};
const thread: Thread = {
  id: "request", status: "answered", mode: "question", created_at: at, queued_at: at,
  kinds: ["transaction"], text_preview: question.text, follow_up: false,
  anchors: [{ kind: "transaction", transaction_id: "tx", label: "Grove Market · $12.40" }],
  view: null, asker_name: question.author_name, prompt: null, prompt_version: "v1",
  claim_id: null, claimed_by: null, claimed_at: null, lease_until: null,
  answered_at: at, outcome: "answered", seen_at: null,
  entries: [question, { ...question, id: "progress", kind: "activity", seq: 2, text: "**Read the register**" }, answer],
};
const emptyChanges: ThreadChanges = { record: [], reported: [], unreported: [], overlap: false };
const client = () => createMockAgentUi({ state: "connected", customName: "Ledger Helper", answeredUnseen: 1 });
const button = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  mockApi({ "GET /clock": ok({ timezone: "UTC", ledger_today: "2026-12-12" }) });
});

function launch() {
  const ui = useAgentUi();
  return <button onClick={() => ui?.openPanel("request", "changes")}>Open changes</button>;
}

it("shows a thread, marks the displayed answer seen, opens a suggestion, and sends a reply in the selected mode", async () => {
  let current = thread;
  mockApi({
    "GET /agent-requests": ok([thread]),
    "GET /agent-requests/{id}": () => ok(current),
    "GET /agent-requests/{id}/changes": ok(emptyChanges),
    "POST /agent-requests/{id}/seen": () => {
      current = { ...current, seen_at: at };
      return ok(current);
    },
    "POST /agent-requests/{id}/reply": () => {
      current = { ...current, status: "queued", mode: "change", seen_at: null };
      return ok(current);
    },
  });
  const { user } = renderWithProviders(<AgentProvider client={client()} isAdmin={false}><p>Register</p></AgentProvider>);
  await user.click(await screen.findByRole("button", { name: "Ledger Helper 1 new answer" }));
  await user.click(await screen.findByRole("button", { name: /What is this charge/ }));
  const panel = await screen.findByRole("dialog", { name: "Ledger Helper" });
  const replyBox = await within(panel).findByRole("textbox", { name: "Ask a follow-up" });
  expect(within(panel).getByText("Monthly bill").tagName).toBe("STRONG");
  expect(within(panel).getByText(/\*\*Read the register\*\*/)).toBeInTheDocument();
  expect(within(panel).getAllByRole("listitem")).toHaveLength(3);
  expect(within(panel).getByText(/<em>literal markup<\/em>/)).toBeInTheDocument();
  expect(within(panel).queryByRole("link")).not.toBeInTheDocument();
  expect(within(panel).queryByRole("img")).not.toBeInTheDocument();
  expect(within(panel).getByRole("button", { name: "Last month's charge" })).toBeInTheDocument();
  expect(await within(panel).findByText(/made no changes/)).toBeInTheDocument();
  await waitFor(() => expect(apiMock.POST).toHaveBeenCalledWith("/agent-requests/{id}/seen", {
    params: { path: { id: "request" } }, body: { answer_id: "answer" },
  }));

  await user.click(button("Have Ledger Helper track it as a monthly bill"));
  const suggestion = await screen.findByRole("dialog", { name: "Have Ledger Helper change something" });
  expect(within(suggestion).getByRole("textbox")).toHaveValue("track it as a monthly bill");
  expect(within(suggestion).getByText("Grove Market · $12.40")).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(panel).toBeInTheDocument();

  await user.click(within(panel).getByRole("button", { name: "Have it change something" }));
  await user.type(replyBox, "Adjust it for next month.");
  await user.click(within(panel).getByRole("button", { name: /^Send$/ }));
  await waitFor(() => expect(apiMock.POST).toHaveBeenCalledWith("/agent-requests/{id}/reply", {
    params: { path: { id: "request" } }, body: { mode: "change", text: "Adjust it for next month." },
  }));
  await waitFor(() => expect(replyBox).toHaveValue(""));
});

it("shows the report and audit record, marks overlap and unreported writes, and only offers readable history", async () => {
  const change = { ...thread, mode: "change", seen_at: at, entries: [question, { ...answer, mode: "change", suggested_change: null }] };
  const changes: ThreadChanges = {
    reported: [{ answer_id: "answer", kind: "transaction", id: "tx", label: "Grove Market", note: "Moved to Groceries", not_found: false }],
    record: [
      {
        audit_id: "record1", seq: 1, at, entity_type: "transaction", entity_id: "tx", action: "transaction.categorize",
        before: { category: "Uncategorized" }, after: { category: "Groceries" },
        undo: { tool: "update_transaction", arguments: { category: "Uncategorized" } },
      },
      {
        audit_id: "record2", seq: 2, at, entity_type: "schedule", entity_id: "bill", action: "schedule.update",
        before: { amount: "-12.40" }, after: { amount: "-15.00" }, undo: null,
      },
    ],
    unreported: [{ kind: "schedule", id: "bill" }], overlap: true,
  };
  mockApi({ "GET /agent-requests/{id}": ok(change), "GET /agent-requests/{id}/changes": ok(changes) });
  const Launch = launch;
  const { user } = renderWithProviders(<AgentProvider client={client()} isAdmin={false}><Launch /></AgentProvider>);
  await user.click(button("Open changes"));
  const changeList = await screen.findByRole("region", { name: "Show what changed" });
  expect(within(changeList).getByText("What Ledger Helper reported")).toBeInTheDocument();
  expect(within(changeList).getByText("Moved to Groceries")).toBeInTheDocument();
  expect(within(changeList).getByText("Purser’s record")).toBeInTheDocument();
  expect(within(changeList).getByText("Everything Ledger Helper changed while working on this")).toBeInTheDocument();
  expect(within(changeList).getByText(/other requests at the same time/)).toBeInTheDocument();
  expect(within(changeList).getByText("not reported")).toBeInTheDocument();
  expect(within(changeList).getByText("bill")).toBeInTheDocument();
  expect(within(changeList).getByText("Uncategorized")).toBeInTheDocument();
  expect(within(changeList).getByText("Groceries")).toBeInTheDocument();
  expect(within(changeList).getByText("-12.40")).toBeInTheDocument();
  expect(within(changeList).getByText("-15.00")).toBeInTheDocument();
  expect(within(changeList).getByText(/edit the transaction back/)).toBeInTheDocument();
  expect(within(changeList).getAllByRole("button", { name: /history/i })).toHaveLength(1);
  expect(screen.getByText(/changed 1 row/)).toBeInTheDocument();
});

it("resends a cleared request by opening the replacement and keeping the original readable", async () => {
  const closed: Thread = { ...thread, status: "cleared", entries: [question], answered_at: null };
  const replacement: Thread = {
    ...closed, id: "replacement", status: "queued",
    entries: [{ ...question, id: "new-question", text: "Please review the latest question." }],
  };
  mockApi({
    "GET /agent-requests": ok([closed]),
    "GET /agent-requests/{id}": ({ params }) => ok(params?.path?.id === closed.id ? closed : replacement),
    "POST /agent-requests/{id}/resend": ok(replacement, 201),
  });
  const { user } = renderWithProviders(<AgentProvider client={client()} isAdmin={false}><div /></AgentProvider>);
  await user.click(await screen.findByRole("button", { name: "Ledger Helper 1 new answer" }));
  await user.click(await screen.findByRole("button", { name: /What is this charge/ }));
  await user.click(await screen.findByRole("button", { name: "Resend" }));
  expect(await screen.findByText("Please review the latest question.")).toBeInTheDocument();
  await user.click(button("Back to recent threads"));
  await user.click(await screen.findByRole("button", { name: /What is this charge/ }));
  expect(await screen.findByText("This request was cleared.")).toBeInTheDocument();
});

it("reaches a new answer beyond a full page of open threads", async () => {
  const open = Array.from({ length: 30 }, (_, index) => ({
    id: "open-" + index, status: "queued", mode: "question", text_preview: "Waiting " + index,
    kinds: ["transaction"], created_at: at, queued_at: at, follow_up: false,
  }));
  mockApi({
    "GET /agent-requests": ({ params }) => ok(params?.query?.before_open
      ? [{ ...thread, seen_at: null, transaction_ids: ["tx"] }] : open),
  });
  const { user } = renderWithProviders(<AgentProvider client={client()} isAdmin={false}><div /></AgentProvider>);
  await user.click(await screen.findByRole("button", { name: "Ledger Helper 1 new answer" }));
  expect(await screen.findByText("Waiting 0")).toBeInTheDocument();
  expect(screen.queryByText("New answer")).not.toBeInTheDocument();
  await user.click(button("Show older threads"));
  expect(await screen.findByText("New answer")).toBeInTheDocument();
  expect(screen.getByText("Waiting 29")).toBeInTheDocument();
  expect(apiMock.GET).toHaveBeenCalledWith("/agent-requests", expect.objectContaining({
    params: { query: { limit: 30, before: at, before_id: "open-29", before_open: true } },
  }));
});

it("uses each answer's own report or claim record in its footer", async () => {
  const entries = [
    { ...question, mode: "change" as const },
    { ...answer, id: "first", seq: 2, mode: "change" as const, text: "I edited the register." },
    { ...question, id: "follow-up", kind: "reply" as const, seq: 3, text: "What did that do?" },
    { ...answer, id: "second", seq: 4, text: "The total stayed the same." },
  ];
  mockApi({
    "GET /agent-requests": ok([thread]),
    "GET /agent-requests/{id}": ok({ ...thread, seen_at: at, entries }),
    "GET /agent-requests/{id}/changes": ok({
      ...emptyChanges,
      answer_record_counts: { first: 2, second: 0 },
      active_record_count: 0,
    }),
  });
  const { user } = renderWithProviders(<AgentProvider client={client()} isAdmin={false}><div /></AgentProvider>);
  await user.click(await screen.findByRole("button", { name: "Ledger Helper 1 new answer" }));
  await user.click(await screen.findByRole("button", { name: /What is this charge/ }));
  const answers = await screen.findAllByRole("article", { name: "Agent answer" });
  expect(await within(answers[0]).findByText(/changed 2 rows/)).toBeInTheDocument();
  expect(within(answers[1]).getByText(/made no changes/)).toBeInTheDocument();
});

it("keeps a card for each completed change even when a question is the latest answer", async () => {
  const uiClient = client();
  vi.spyOn(uiClient, "send").mockResolvedValue({ id: "request" });
  const entries = [
    { ...question, mode: "change" as const },
    { ...answer, id: "first", seq: 2, mode: "change" as const, text: "First change completed." },
    { ...question, id: "second-request", kind: "reply" as const, seq: 3, mode: "change" as const },
    { ...answer, id: "second", seq: 4, mode: "change" as const, text: "Second change completed." },
    { ...question, id: "follow-up", kind: "reply" as const, seq: 5 },
    { ...answer, id: "third", seq: 6, text: "The total stayed the same." },
  ];
  mockApi({
    "GET /agent-requests/{id}": ok({ ...thread, seen_at: at, entries }),
    "GET /agent-requests/{id}/changes": ok({
      ...emptyChanges,
      reported: [
        { answer_id: "first", kind: "transaction", id: "tx", label: "Market", note: "Changed", not_found: false },
      ],
      answer_record_counts: { first: 1, second: 0, third: 0 },
      active_record_count: 0,
    }),
  });
  function StartChange() {
    const ui = useAgentUi();
    return <button type="button" onClick={(event) => ui?.openPopover(
      [{ anchor: { kind: "page", route: "/", title: "Overview" }, label: "Overview" }],
      "change", "Update the ledger.", event.currentTarget,
    )}>Start change</button>;
  }
  const { user } = renderWithProviders(<AgentProvider client={uiClient} isAdmin={false}><StartChange /></AgentProvider>);
  await screen.findByRole("button", { name: "Ledger Helper 1 new answer" });
  await user.click(button("Start change"));
  await user.click(await screen.findByRole("button", { name: "Send to Ledger Helper" }));
  const first = await screen.findByRole("heading", { name: "Request done · 1 changed" });
  expect(screen.getByRole("heading", { name: "Request done · 0 changed" })).toBeInTheDocument();
  await user.click(within(first.closest("section")!).getByRole("button", { name: "Dismiss request result" }));
  expect(first).not.toBeInTheDocument();
  expect(screen.getByText("Second change completed.")).toBeInTheDocument();
  expect(screen.queryByText("The total stayed the same.")).not.toBeInTheDocument();

  const card = screen.getByRole("region", { name: "Request done" });
  const changesButton = within(card).getByRole("button", { name: "Show what changed" });
  await user.click(changesButton);
  const panel = await screen.findByRole("dialog", { name: "Ledger Helper" });
  expect(await within(panel).findByRole("region", { name: "Show what changed" })).toBeInTheDocument();
  await user.click(within(panel).getByRole("button", { name: "Hide what changed" }));
  expect(within(panel).queryByRole("region", { name: "Show what changed" })).not.toBeInTheDocument();
  await user.click(changesButton);
  expect(await within(panel).findByRole("region", { name: "Show what changed" })).toBeInTheDocument();
});
