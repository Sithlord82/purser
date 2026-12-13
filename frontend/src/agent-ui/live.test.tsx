import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderWithProviders } from "../test/render";
import { mockApi, ok } from "../test/api";
import { accountOut, budgetDetail, budgetLineOut, budgetStatus, statusLine } from "../test/fixtures";
import { AccountHeader } from "../components/register/AccountHeader";
import { BalanceSummary } from "../components/register/BalanceSummary";
import { LinesTable } from "../pages/budgets/LinesTable";
import { AgentProvider, useAgentPageFilters, useAgentUi } from "./AgentProvider";
import type { Changed } from "./live";
import { PreviousValue } from "./LiveRow";
import { createMockAgentUi } from "./testClient";
import { useLiveHighlight } from "./useLiveHighlight";

const sockets: MockSocket[] = [];

class MockSocket {
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  close = vi.fn();
  constructor(readonly url: URL) { sockets.push(this); }

  receive(message: object) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

beforeEach(() => {
  sockets.length = 0;
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", MockSocket);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(16, 16, 200, 24));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const tick = async (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it("polls while the socket is down, consumes live summary, and refetches on reconnect", async () => {
  const client = createMockAgentUi({ state: "connected" });
  const summary = vi.spyOn(client, "getSummary");
  const { unmount } = renderWithProviders(<AgentProvider client={client} isAdmin live><div /></AgentProvider>);

  await tick(1);
  expect(sockets[0].url.pathname).toBe("/ui/live");
  expect(sockets[0].url.search).toBe("");
  expect(summary).toHaveBeenCalledTimes(1);
  await tick(30_001);
  expect(summary).toHaveBeenCalledTimes(2);

  await act(async () => sockets[0].onopen?.());
  await tick(1);
  expect(summary).toHaveBeenCalledTimes(3);
  await act(async () => sockets[0].receive({
    type: "summary", queued: 3, claimed: 0, answered_unseen: 1,
    agent: { state: "connected", name: "Helper", icon_url: null, last_heard_at: null, token_name: null },
  }));
  await tick(1);
  expect(screen.getByRole("button", { name: "3 queued" })).toBeInTheDocument();
  await tick(30_001);
  expect(summary).toHaveBeenCalledTimes(3);

  await act(async () => sockets[0].onclose?.());
  await tick(1_001);
  expect(sockets).toHaveLength(2);
  await act(async () => sockets[1].onopen?.());
  await tick(1);
  expect(summary).toHaveBeenCalledTimes(4);
  unmount();
  expect(sockets[1].close).toHaveBeenCalledOnce();
});

it("refreshes the open thread and ongoing change evidence while the socket is down", async () => {
  let status = "Queued";
  function OpenThread() {
    const thread = useQuery({
      queryKey: ["agent-requests", "thread", "open"],
      queryFn: async () => status,
    });
    const changes = useQuery({
      queryKey: ["agent-requests", "changes", "open"],
      queryFn: async () => status === "Answered" ? "One recorded change" : "No recorded changes",
    });
    return <>
      <output aria-label="Open thread">{thread.data}</output>
      <output aria-label="Change evidence">{changes.data}</output>
    </>;
  }
  renderWithProviders(<AgentProvider client={createMockAgentUi()} isAdmin live><OpenThread /></AgentProvider>);
  await tick(1);
  expect(screen.getByLabelText("Open thread")).toHaveTextContent("Queued");
  status = "Answered";
  await tick(30_001);
  expect(screen.getByLabelText("Open thread")).toHaveTextContent("Answered");
  expect(screen.getByLabelText("Change evidence")).toHaveTextContent("One recorded change");
});

it("highlights the affected account figures and budget line after a transaction notice", async () => {
  let balance = "100.00";
  let spent = "20.00";
  mockApi({
    "GET /clock": ok({ ledger_today: "2026-11-17", timezone: "UTC" }),
    "GET /categories": ok([]),
  });
  function Ledger() {
    const account = useQuery({
      queryKey: ["account", "checking"],
      queryFn: async () => accountOut({ id: "checking", balance }),
    }).data;
    const budget = useQuery({
      queryKey: ["budget-status", "b-1"],
      queryFn: async () => budgetStatus({
        lines: [statusLine({ actual: spent }), statusLine({ category: "expenses.travel", actual: "40.00" })],
      }),
    }).data;
    if (!account || !budget) return null;
    return (
      <>
        <div data-testid="manual-account"><AccountHeader account={account} /></div>
        <div data-testid="linked-account">
          <BalanceSummary
            snapshot={{ status: "not_connected", kind: "latest", available_balance_status: "missing", time_precision: "unknown", freshness: "unknown" }}
            accountId="connected" currency="USD" manualBalance={account.balance} selected={false}
            href="?status=unmatched" onNavigate={() => {}}
          />
        </div>
        <LinesTable
          budgetId="b-1" status={budget} detail={budgetDetail()} mode="month" month="2026-11"
          applyFrom="current" ledgerToday="2026-11-17" name={(path) => path ?? ""} onSaved={() => {}}
        />
      </>
    );
  }
  const client = createMockAgentUi({ state: "connected", customName: "Ledger Helper" });
  renderWithProviders(<AgentProvider client={client} isAdmin live><Ledger /></AgentProvider>);
  await tick(1);
  const manual = screen.getByTestId("manual-account");
  const linked = screen.getByTestId("linked-account");
  expect(manual).toHaveTextContent("$100.00");
  expect(linked).toHaveTextContent("$100.00");
  expect(document.querySelector("[data-agent-live]")).toBeNull();

  balance = "93.00";
  spent = "27.00";
  await act(async () => sockets[0].receive({
    type: "changed", entities: [{ type: "transaction", id: "transaction" }], request_ids: ["request"],
  }));
  await tick(5);
  expect(manual.querySelector("[data-agent-live]")).toHaveTextContent("$93.00");
  expect(linked.querySelector("[data-agent-live]")).toHaveTextContent("$93.00");
  expect(manual.querySelector("del")).toHaveTextContent("$100.00");
  expect(linked.querySelector("del")).toHaveTextContent("$100.00");
  expect(linked).not.toHaveTextContent("Ledger Helper");
  expect(manual).not.toHaveTextContent("Ledger Helper");
  const lines = screen.getAllByTestId("budget-line");
  expect(lines[0]).toHaveAttribute("data-agent-live");
  expect(within(lines[0]).getAllByText("$27.00").length).toBeGreaterThan(0);
  expect(lines[0].querySelector('[data-col="actual"] del')).toHaveTextContent("$20.00");
  expect(lines[0]).not.toHaveTextContent("Ledger Helper");
  expect(lines[1]).not.toHaveAttribute("data-agent-live");

  await tick(200);
  await act(async () => sockets[0].receive({
    type: "changed", entities: [{ type: "transaction", id: "unrelated-transaction" }],
  }));
  await tick(1);
  expect(manual.querySelector("[data-agent-live]")).toHaveTextContent("$93.00");
  expect(linked.querySelector("[data-agent-live]")).toHaveTextContent("$93.00");
  expect(lines[0]).toHaveAttribute("data-agent-live");
  await tick(3_820);
  expect(document.querySelector("[data-agent-live]")).toBeNull();
});

function HighlightProbe({ value }: { value?: string }) {
  const element = useRef<HTMLDivElement>(null);
  const highlight = useLiveHighlight("account", "checking", { value }, element);
  return <div ref={element} {...highlight?.props} aria-label="Balance">
    {value}{highlight?.agent && <span>Agent wrote this</span>}
    <PreviousValue previous={highlight?.previous("value")} current={value} />
  </div>;
}

it.each(["93.00", "89.00"])("keeps the notice independent of a manual refresh displaying %s", async (manual) => {
  let finishNotice!: (value: string) => void;
  let finishOther!: (value: string) => void;
  const ledger = vi.fn(async () => manual)
    .mockImplementationOnce(async () => "100.00")
    .mockImplementationOnce(() => new Promise((resolve) => { finishNotice = resolve; }));
  const other = vi.fn(async () => "same")
    .mockImplementationOnce(async () => "same")
    .mockImplementationOnce(() => new Promise((resolve) => { finishOther = resolve; }));
  function Account() {
    const { data } = useQuery({ queryKey: ["account", "checking"], queryFn: ledger });
    useQuery({ queryKey: ["register", "other"], queryFn: other });
    return <HighlightProbe value={data} />;
  }
  const { queryClient } = renderWithProviders(
    <AgentProvider client={createMockAgentUi()} isAdmin live><Account /></AgentProvider>,
  );
  await tick(5);
  const balance = screen.getByLabelText("Balance");
  expect(balance).toHaveTextContent("100.00");
  await act(async () => sockets[0].receive({
    type: "changed", entities: [{ type: "account", id: "checking" }], request_ids: ["request"],
  }));
  await tick(5);
  expect(ledger).toHaveBeenCalledTimes(2);
  if (manual === "89.00") await act(async () => finishNotice("93.00"));
  await act(async () => queryClient.invalidateQueries({ queryKey: ["account", "checking"] }));
  await tick(5);
  expect(balance).toHaveTextContent(manual);
  expect(balance).not.toHaveAttribute("data-agent-live");
  if (manual === "93.00") await act(async () => finishNotice("93.00"));
  await act(async () => finishOther("same"));
  await tick(5);
  expect(balance).toHaveTextContent(manual);
  expect(balance).toHaveAttribute("data-agent-live");
  expect(balance).toHaveTextContent("Agent wrote this");
  if (manual === "93.00") expect(balance.querySelector("del")).toHaveTextContent("100.00");
  else expect(balance.querySelector("del")).toBeNull();
});

it("preserves an agent tag if an overlapping notice reads the same value", async () => {
  let finishFirst!: (value: string) => void;
  const ledger = vi.fn(async () => "93.00")
    .mockImplementationOnce(async () => "100.00")
    .mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }));
  function Account() {
    const { data } = useQuery({ queryKey: ["account", "checking"], queryFn: ledger });
    return <HighlightProbe value={data} />;
  }
  renderWithProviders(<AgentProvider client={createMockAgentUi()} isAdmin live><Account /></AgentProvider>);
  await tick(5);
  const balance = screen.getByLabelText("Balance");
  await act(async () => sockets[0].receive({
    type: "changed", entities: [{ type: "account", id: "checking" }], request_ids: ["request"],
  }));
  await tick(5);
  await act(async () => sockets[0].receive({
    type: "changed", entities: [{ type: "transaction", id: "unrelated" }],
  }));
  await act(async () => finishFirst("93.00"));
  await tick(15);
  expect(ledger).toHaveBeenCalledTimes(3);
  expect(balance).toHaveTextContent("93.00");
  expect(balance).toHaveAttribute("data-agent-live");
  expect(balance).toHaveTextContent("Agent wrote this");

  await act(async () => sockets[0].receive({ type: "changed", bulk: true }));
  await tick(5);
  expect(balance).toHaveTextContent("Agent wrote this");
  await tick(4_000);
  ledger.mockResolvedValueOnce("90.00");
  await act(async () => sockets[0].receive({ type: "changed", bulk: true }));
  await tick(5);
  expect(balance).toHaveTextContent("90.00");
  expect(balance).not.toHaveAttribute("data-agent-live");
});

it("drops a notice when the displayed period changes during its own refetch", async () => {
  let finishNovember!: (value: string) => void;
  const november = vi.fn(async () => "100.00").mockImplementationOnce(async () => "110.00")
    .mockImplementationOnce(() => new Promise((resolve) => { finishNovember = resolve; }));
  const october = vi.fn(async () => "185.00").mockImplementationOnce(async () => "200.00");
  function PeriodBalance() {
    const [period, setPeriod] = useState("2026-11");
    useAgentPageFilters({ period });
    const { data } = useQuery({
      queryKey: ["budget-status", period],
      queryFn: () => period === "2026-11" ? november() : october(),
    });
    return <>
      <button type="button" onClick={() => setPeriod("2026-10")}>October</button>
      <HighlightProbe value={data} />
    </>;
  }
  renderWithProviders(<AgentProvider client={createMockAgentUi()} isAdmin live><PeriodBalance /></AgentProvider>);
  await tick(5);
  const balance = screen.getByLabelText("Balance");
  expect(balance).toHaveTextContent("110.00");
  await act(async () => sockets[0].receive({
    type: "changed", entities: [{ type: "account", id: "checking" }], request_ids: ["request"],
  }));
  await tick(5);
  expect(november).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button", { name: "October" }));
  await tick(5);
  expect(balance).toHaveTextContent("200.00");
  expect(balance).not.toHaveAttribute("data-agent-live");
  await act(async () => sockets[0].receive({
    type: "changed", entities: [{ type: "account", id: "checking" }], request_ids: ["request"],
  }));
  await tick(5);
  expect(balance).toHaveTextContent("185.00");
  expect(balance.querySelector("del")).toHaveTextContent("200.00");
  expect(balance).toHaveTextContent("Agent wrote this");
  await act(async () => finishNovember("100.00"));
  await tick(5);
  expect(balance).toHaveTextContent("185.00");
  expect(balance).not.toHaveTextContent("110.00");
});

it("highlights a budget line that becomes seasonal at the same current target", async () => {
  let monthAmounts: (string | null)[] | null = null;
  mockApi({ "GET /categories": ok([]), "GET /clock": ok({ ledger_today: "2026-11-17", timezone: "UTC" }) });
  function Budget() {
    const detail = useQuery({
      queryKey: ["budgets", "detail", "b-1"],
      queryFn: async () => budgetDetail({ lines: [budgetLineOut({ month_amounts: monthAmounts })] }),
    }).data;
    const status = useQuery({
      queryKey: ["budget-status", "b-1", "2026-11"],
      queryFn: async () => budgetStatus({ lines: [statusLine()] }),
    }).data;
    return detail && status && (
      <LinesTable budgetId="b-1" status={status} detail={detail} mode="month" month="2026-11"
        applyFrom="current" ledgerToday="2026-11-17" name={(path) => path ?? ""} onSaved={() => {}} />
    );
  }
  renderWithProviders(<AgentProvider client={createMockAgentUi()} isAdmin live><Budget /></AgentProvider>);
  await tick(5);
  const row = screen.getByTestId("budget-line");
  expect(row).not.toHaveTextContent("seasonal");
  monthAmounts = [...Array<null>(11).fill(null), "650.00"];
  await act(async () => sockets[0].receive({
    type: "changed", entities: [{ type: "budget", id: "b-1" }], request_ids: ["request"],
  }));
  await tick(5);
  expect(row).toHaveTextContent("seasonal");
  expect(row).toHaveAttribute("data-agent-live");
  expect(row.querySelector("del")).toHaveTextContent("Monthly");
});

it("emits readable changes before refreshing dependent ledger queries and refetches active threads", async () => {
  const client = createMockAgentUi({ state: "connected" });
  const ledger = vi.fn(async () => "value");
  const thread = vi.fn(async () => "thread");
  const observed = vi.fn<(change: Changed) => void>();
  function Observer() {
    const subscribe = useAgentUi()?.subscribeChanged;
    useQuery({ queryKey: ["budgets", "status"], queryFn: ledger });
    useQuery({ queryKey: ["agent-requests", "thread", "item"], queryFn: thread });
    useEffect(() => subscribe?.(observed), [subscribe]);
    return null;
  }
  renderWithProviders(<AgentProvider client={client} isAdmin live><Observer /></AgentProvider>);
  await tick(1);
  let readsAtNotice: number | undefined;
  observed.mockImplementation(() => { readsAtNotice = ledger.mock.calls.length; });

  const change = {
    type: "changed", entities: [{ type: "transaction", id: "txn" }], request_ids: ["item"],
  };
  await act(async () => sockets[0].receive(change));
  await tick(1);
  expect(observed).toHaveBeenCalledWith(expect.objectContaining(change));
  expect(readsAtNotice).toBe(1);
  expect(ledger).toHaveBeenCalledTimes(2);
  expect(thread).toHaveBeenCalledTimes(1);
  await act(async () => sockets[0].receive({ type: "request", id: "item", status: "answered" }));
  await tick(1);
  expect(thread).toHaveBeenCalledTimes(2);
});


it("refreshes Rules and transaction pickers after ordinary change frames", async () => {
  const client = createMockAgentUi({ state: "connected" });
  const rules = vi.fn(async () => []);
  const candidates = vi.fn(async () => []);
  function Readers() {
    useQuery({ queryKey: ["rules"], queryFn: rules });
    useQuery({ queryKey: ["paid-candidates", "expected-row"], queryFn: candidates });
    return null;
  }
  renderWithProviders(<AgentProvider client={client} isAdmin live><Readers /></AgentProvider>);
  await tick(1);

  await act(async () => sockets[0].receive({ type: "changed", entities: [{ type: "rule", id: "rule" }] }));
  await tick(1);
  expect(rules).toHaveBeenCalledTimes(2);

  const reads = candidates.mock.calls.length;
  await act(async () => sockets[0].receive({ type: "changed", entities: [{ type: "transaction", id: "row" }] }));
  await tick(1);
  expect(candidates).toHaveBeenCalledTimes(reads + 1);
});

it("starts a new ledger read when a change arrives during the first fetch", async () => {
  const client = createMockAgentUi({ state: "connected" });
  let finishOld!: (value: string) => void;
  const ledger = vi.fn(async () => "125.00").mockImplementationOnce(
    () => new Promise((resolve) => { finishOld = resolve; }),
  );
  function Balance() {
    const balance = useQuery({ queryKey: ["account", "checking"], queryFn: ledger });
    return <output aria-label="Balance">{balance.data}</output>;
  }
  function View() {
    const [show, setShow] = useState(false);
    return (
      <>
        <button onClick={() => setShow(true)}>Show balance</button>
        {show && <Balance />}
      </>
    );
  }
  renderWithProviders(<AgentProvider client={client} isAdmin live><View /></AgentProvider>);
  await tick(1);
  await act(async () => sockets[0].onopen?.());
  await tick(1);
  fireEvent.click(screen.getByRole("button", { name: "Show balance" }));
  await tick(1);
  expect(ledger).toHaveBeenCalledTimes(1);

  await act(async () => sockets[0].receive({ type: "changed", entities: [{ type: "transaction", id: "row" }] }));
  await tick(1);
  expect(ledger).toHaveBeenCalledTimes(2);
  await act(async () => finishOld("100.00"));
  await tick(1);
  expect(screen.getByLabelText("Balance")).toHaveTextContent("125.00");
});
