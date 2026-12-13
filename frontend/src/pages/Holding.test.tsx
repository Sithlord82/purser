import { screen, within } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { HoldingsCard } from "../components/HoldingsCard";
import { apiMock, mockApi, ok } from "../test/api";
import { renderWithProviders } from "../test/render";
import Holding from "./Holding";
import Holdings from "./Holdings";

const account = {
  id: "broker", name: "Example Brokerage", type: "brokerage", currency: "USD", holdings_source: "manual",
};
const position = {
  id: "pos", symbol: "XLOT", name: "Example Fund", closed_at: null, quantity: "8", price: "20",
  price_as_of: "2025-02-28", market_value: "160", cost_basis: "80", unrealized_gain: "80", gain_pct: "100",
};
const lot = {
  id: "lot", acquired_on: "2024-02-29", acquisition: "rsu_vest", plan: "Example plan", term: "short",
  long_on: "2025-03-01", remaining: "8", opened_quantity: "10", market_value: "160",
  current_basis_per_share: "10", remaining_basis: "80", unrealized_gain: "80", gain_pct: "100",
};
const summary = {
  account_id: account.id, name: account.name, currency: "USD", source: "manual", as_of: "2025-02-28",
  lines: [{
    symbol: position.symbol, name: position.name, open_lots: 1, source: "manual", position_id: "pos",
    market_value: "160", quantity: "8", price: "20", unrealized_gain: "80", gain_pct: "100", weight_pct: "100",
  }],
  market_value: "160", cash: "0", total: "160", unvested: [],
};
const award = {
  symbol: "XLOT", units: "65", value: "1300", price: "20", price_as_of: "2025-02-28",
  next_vest_date: "2025-03-02", next_vest_units: "20", next_vest_value: "400", complete: true,
};
const clock = { "GET /clock": ok({ ledger_today: "2025-02-28", timezone: "UTC" }) };
const route = "/accounts/broker/holdings/XLOT";
const emptyGains = { sales: 0 };
const holdingRoutes = (ui = <Holding />) => (
  <Routes>
    <Route path="/holdings" element={ui} />
    <Route path="/accounts/:accountId" element={ui} />
    <Route path="/accounts/:accountId/holdings/:symbol" element={<Holding />} />
  </Routes>
);
const lots = {
  lots: [lot], position, unallocated_value: "0",
  summary: { open_lots: 1, unallocated_quantity: "0", capture: null },
  total: 1, next_cursor: null,
};

function detailMocks() {
  return {
    ...clock,
    "GET /accounts/{account_id}": ok(account),
    "GET /accounts/{account_id}/positions": ok([position]),
    "GET /positions/{position_id}/lots": ok(lots),
    "GET /accounts/{account_id}/holdings/summary": ok(summary),
    "GET /accounts/{account_id}/realized-gains": ok(emptyGains),
  };
}

function portfolio(accounts: object[]) {
  return { totals: [], stale_price: 0, no_price: 0, accounts };
}

function stubModal() {
  // jsdom has the dialog element, with no top-layer methods.
  const prototype = HTMLDialogElement.prototype;
  Object.defineProperties(prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
  });
  return () => {
    Reflect.deleteProperty(prototype, "showModal");
    Reflect.deleteProperty(prototype, "close");
  };
}

describe("holding links", () => {
  it("links a manual symbol and keeps feed rows plain", async () => {
    mockApi({
      ...detailMocks(),
      "GET /holdings/portfolio": ok(portfolio([
        summary,
        { ...summary, account_id: "feed", name: "Example Feed", source: "feed",
          lines: [{ ...summary.lines[0], symbol: "XFED", source: "feed", open_lots: null }] },
      ])),
    });
    const { user } = renderWithProviders(holdingRoutes(<Holdings />), { route: "/holdings" });
    expect(await screen.findByText("1 lot")).toBeVisible();
    expect(screen.getByText("XFED")).toBeVisible();
    expect(screen.queryByRole("link", { name: "XFED" })).toBeNull();
    await user.click(screen.getByRole("link", { name: "XLOT" }));
    expect(await screen.findByRole("region", { name: "Lots" })).toBeVisible();
    expect(await screen.findByRole("table", { name: "Lots" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Vesting" })).toBeNull();
    expect(apiMock.GET.mock.calls.some(([path]) => path === "/accounts/{account_id}/awards")).toBe(false);
  });

  it.each(["investments", "account"])("links an award with no owned shares from %s", async (entry) => {
    const onlyAward = { ...summary, lines: [], market_value: "0", total: "0", unvested: [award] };
    mockApi({
      ...detailMocks(),
      "GET /accounts/{account_id}/positions": ok([]),
      "GET /accounts/{account_id}/holdings/summary": ok(onlyAward),
      "GET /holdings/portfolio": ok(portfolio([onlyAward])),
      "GET /accounts/{account_id}/awards": ok({
        unvested: [award], awards: [activeAward], capture: null,
      }),
    });
    const isPortfolio = entry === "investments";
    const view = renderWithProviders(holdingRoutes(isPortfolio ? <Holdings /> : (
      <HoldingsCard accountId={account.id} currency="USD" />
    )), { route: isPortfolio ? "/holdings" : "/accounts/broker" });
    const link = await screen.findByRole("link", { name: "Vesting schedule" });
    expect(link).toHaveAttribute("href", `${route}#vesting`);
    await view.user.click(link);
    expect(await screen.findByRole("region", { name: "Vesting" })).toBeVisible();
    expect(screen.getByRole("region", { name: "Lots" })).toHaveTextContent("0 open lots");
  });
});

describe("lots and vesting", () => {
  it("shows an unallocated row and requests closed lots from the same holding", async () => {
    mockApi({
      ...detailMocks(),
      "GET /positions/{position_id}/lots": (init) => ok({
        ...lots,
        lots: init.params?.query?.show_closed ? [{ ...lot, acquired_on: "2022-06-02" }, lot] : [lot],
        position: { ...position, cost_basis: null, unrealized_gain: null, gain_pct: null },
        unallocated_value: "40",
        summary: { ...lots.summary, unallocated_quantity: "2" },
      }),
    });
    const { user } = renderWithProviders(holdingRoutes(), { route });
    const unallocated = await screen.findByRole("rowheader", { name: "Not in a lot" });
    expect(unallocated.parentElement).toHaveTextContent("$40.00");
    expect(within(screen.getByRole("region", { name: "XLOT totals" })).getAllByText("—")).toHaveLength(2);
    expect(screen.getByText("long Mar 1, 2025")).toBeVisible();
    expect(screen.getByRole("link", { name: "Edit positions" })).toHaveAttribute("href", "/accounts/broker?tab=positions");
    await user.click(screen.getByLabelText("Show closed lots"));
    expect(await screen.findByRole("button", { name: "Jun 2, 2022" })).toBeVisible();
  });

  it("shows the vested opening, allocated sale and register link, and restores focus on close", async () => {
    const restoreModal = stubModal();
    mockApi({
      ...detailMocks(),
      "GET /lots/{lot_id}": ok({
        ...lot, cost_basis: "100", external_ref: null, external_ref_withheld: true,
        opening: { kind: "vest", occurred_on: "2024-02-29", quantity: "10", price: "10" },
        vest: { date: "2024-02-29", gross: "15", withheld: "5", delivered: "10", price: "10" },
        disposition_rows: [
          { id: "sale", live: true, event_kind: "sell", disposed_on: "2025-02-27", quantity: "2",
            method: "specific", price: "25", cost_basis: "20", proceeds: "50", realized_gain: "30",
            term: "short", transaction_id: "cash-row" },
          { id: "undone", live: false, event_kind: "sell", disposed_on: "2025-02-25", quantity: "5" },
        ],
      }),
      "GET /accounts/{account_id}/realized-gains": ok({
        sales: 1, year: 2025, last_sale_on: "2025-02-27",
        long_sales: { gain: "0", incomplete: false }, short_sales: { gain: "30", incomplete: false },
      }),
    });
    try {
      const { user } = renderWithProviders(holdingRoutes(), { route });
      const trigger = await screen.findByRole("button", { name: "Feb 29, 2024" });
      await user.click(trigger);
      const dialog = await screen.findByRole("dialog", { name: "Lot acquired Feb 29, 2024" });
      expect(within(dialog).getByText("15 units")).toBeVisible();
      expect(within(dialog).getByText("5 shares")).toBeVisible();
      expect(within(dialog).getByText("10 shares")).toBeVisible();
      expect(within(dialog).getByText("Price at vest (fair market value)").parentElement).toHaveTextContent("$10.00");
      expect(within(dialog).getByText("+10 shares at $10.00 · basis $100.00")).toBeVisible();
      expect(within(dialog).getByText(/Proceeds \$50.00/)).toHaveTextContent("basis $20.00 · gain +$30.00, short-term");
      expect(within(dialog).getByRole("link", { name: "Open the sale in the register" })).toHaveAttribute(
        "href", "/accounts/broker?transaction=cash-row",
      );
      expect(within(dialog).queryByText(/Sold 5 shares/)).toBeNull();
      await user.click(within(dialog).getByRole("button", { name: "Close" }));
      expect(trigger).toHaveFocus();
      expect(screen.getByText(/From 1 sale/)).toBeVisible();
    } finally {
      restoreModal();
    }
  });

  it.each([
    { price: null, displayedPrice: "—", history: "+10 shares · basis $100.00" },
    { price: "9", displayedPrice: "$9.00", history: "+10 shares at $9.00 · basis $100.00" },
  ])("shows only the recorded opening price ($price) in lot history", async ({ price, displayedPrice, history }) => {
    const restoreModal = stubModal();
    mockApi({
      ...detailMocks(),
      "GET /lots/{lot_id}": ok({
        ...lot, acquisition: "buy", plan: null, basis_per_share: "10", cost_basis: "100",
        opening: { kind: "buy", occurred_on: lot.acquired_on, quantity: "10", price, fees: "10" },
        vest: null, disposition_rows: [],
      }),
    });
    const { user, unmount } = renderWithProviders(holdingRoutes(), { route });
    try {
      await user.click(await screen.findByRole("button", { name: "Feb 29, 2024" }));
      const dialog = within(await screen.findByRole("dialog", { name: "Lot acquired Feb 29, 2024" }));
      const opening = within(dialog.getByRole("region", { name: "How it opened" }));
      expect(opening.getByText("Price").parentElement).toHaveTextContent(`Price${displayedPrice}`);
      expect(within(dialog.getByRole("region", { name: "History" })).getByText(history)).toBeVisible();
    } finally {
      unmount();
      restoreModal();
    }
  });

  it("tags the next, due, recorded and forfeited vests, and folds a fully vested award", async () => {
    mockApi({
      ...detailMocks(),
      "GET /accounts/{account_id}/holdings/summary": ok({ ...summary, unvested: [award] }),
      "GET /accounts/{account_id}/awards": ok({
        unvested: [award], capture: null,
        awards: [activeAward, {
          ...activeAward, id: "done", plan: "Completed award", vested_quantity: "15", granted_quantity: "15",
          unvested_quantity: "0", next_vest_date: null, vests: [activeAward.vests[0]],
        }],
      }),
    });
    const { user } = renderWithProviders(holdingRoutes(), { route });
    const schedule = await screen.findByRole("table", { name: "Example plan vest schedule" });
    const row = (day: string) => within(schedule).getByRole("rowheader", { name: day }).parentElement!;
    expect(row("Feb 28, 2025")).toHaveTextContent("Due, not recorded");
    expect(row("Mar 2, 2025")).toHaveTextContent("Next · in 2 days");
    expect(within(row("May 2, 2025")).getAllByRole("cell")[1]).toBeEmptyDOMElement();
    expect(row("Apr 2, 2025")).toHaveTextContent("Forfeited");
    expect(row("Feb 29, 2024")).toHaveTextContent("15Vested");
    expect(within(row("Feb 29, 2024")).getByRole("button")).toHaveTextContent("Feb 29, 2024");
    expect(screen.queryByRole("table", { name: "Completed award vest schedule" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show schedule" }));
    expect(screen.getByRole("table", { name: "Completed award vest schedule" })).toBeVisible();
  });

  it("shows only the folded line for a fully vested award with no vest rows", async () => {
    const fullyVested = {
      ...award, units: "0", value: "0", next_vest_date: null, next_vest_units: null, next_vest_value: null,
    };
    mockApi({
      ...detailMocks(),
      "GET /accounts/{account_id}/holdings/summary": ok({ ...summary, unvested: [fullyVested] }),
      "GET /accounts/{account_id}/awards": ok({
        unvested: [fullyVested], capture: { as_of: "2025-02-28" },
        awards: [{
          ...activeAward, vested_quantity: "100", unvested_quantity: "0", next_vest_date: null,
          reported_vested_quantity: "100", reported_as_of: "2025-02-28", vests: [],
        }],
      }),
    });
    renderWithProviders(holdingRoutes(), { route });
    const vesting = within(await screen.findByRole("region", { name: "Vesting" }));
    expect(vesting.getByText("Granted Feb 20, 2024 · 100 units · fully vested")).toBeVisible();
    expect(vesting.queryByRole("button", { name: "Show schedule" })).toBeNull();
    expect(vesting.queryByRole("table")).toBeNull();
  });
});

const activeAward = {
  id: "active", plan: "Example plan", granted_on: "2024-02-20", granted_quantity: "100", vested_quantity: "15",
  unvested_known: true, unvested_quantity: "65", next_vest_date: "2025-03-02",
  vests: [
    { id: "vested", vest_date: "2024-02-29", status: "vested", quantity: "20", lot_id: "lot",
      vested_gross: "15", vested_withheld: "5", vested_net: "10", vested_fmv: "10" },
    { id: "due", vest_date: "2025-02-28", status: "scheduled", quantity: "20" },
    { id: "next", vest_date: "2025-03-02", status: "scheduled", quantity: "20" },
    { id: "forfeited", vest_date: "2025-04-02", status: "forfeited", quantity: "20" },
    { id: "future", vest_date: "2025-05-02", status: "scheduled", quantity: "20" },
  ],
};
