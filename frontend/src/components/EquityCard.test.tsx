import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { components } from "../api/schema";
import { fail, mockApi, ok, type Reply } from "../test/api";
import { accountOut } from "../test/fixtures";
import { renderWithProviders } from "../test/render";
import { AssetPanel } from "./AssetPanel";
import { EquityCard } from "./EquityCard";

const house = accountOut({ id: "home", type: "property", secured_loan_ids: ["loan"] });
const loan = accountOut({ id: "loan", name: "Mortgage", type: "loan", secured_by_id: "home" });
const report: components["schemas"]["EquityOut"] = {
  account_id: "home",
  currency: "USD",
  as_of: "2026-12-12",
  value: "585000.0000",
  owed: "421744.7200",
  equity: "163255.2800",
  owned_percent: "28",
  loan_to_value_percent: "72",
  breakdown: {
    first_common_on: "2023-03-24",
    down_payment: "50000.0000",
    principal_paid_down: "28255.2800",
    change_in_value: "85000.0000",
    improvements: "0.0000",
  },
  principal_paid_this_year: "10052.2100",
  has_linked_loans: true,
  loans: [{ account_id: "loan", currency: "USD", owed: "421744.7200" }],
  series: [
    { date: "2023-03-24", value: "500000.0000", owed: "450000.0000" },
    { date: "2026-12-12", value: "585000.0000", owed: "421744.7200" },
    { date: "2047-01-01", value: "585000.0000", owed: "0" },
  ],
  follows_schedule: true,
  holds_owed: false,
};

describe("EquityCard", () => {
  it("shows the build, dated chart and net paydown", async () => {
    mockApi({
      "GET /accounts/{account_id}/equity": ok(report),
      "GET /accounts": ({ params }) => {
        expect(params?.query?.include_hidden).toBe(true);
        return ok([loan]);
      },
    });
    renderWithProviders(<EquityCard account={house} />);
    const card = screen.getByRole("region", { name: "Equity" });
    expect(within(card).getByText("Loading equity…")).toBeInTheDocument();
    expect(await within(card).findByText(/Mortgage \$421,744\.72/)).toBeInTheDocument();
    expect(within(card).getByText("You own 28% · loan to value 72%")).toBeInTheDocument();
    expect(within(card).getByRole("img", { name: /property value split into equity and owed/i })).toBeInTheDocument();
    const zeroLine = within(card).getByText("$0").parentElement?.querySelector("line");
    expect(zeroLine).toBeInTheDocument();
    expect(within(card).getByTestId("equity-owed-end")).toHaveAttribute("cy", zeroLine?.getAttribute("y1"));
    expect(within(card).getByText("Lighter after today: your schedule, value held at $585,000")).toBeInTheDocument();
    expect(within(card).getByText("+$85,000.00")).toBeInTheDocument();
    expect(within(card).getByText("In 2026 you paid down $10,052.21 of principal.")).toBeInTheDocument();
    expect(within(card).queryByText(/of it extra/)).not.toBeInTheDocument();
  });

  it("shows held debt, underwater equity and missing breakdown", async () => {
    mockApi({
      "GET /accounts/{account_id}/equity": ok({
        ...report,
        equity: "-10.0001",
        owned_percent: "-1",
        loan_to_value_percent: "101",
        breakdown: null,
        principal_paid_this_year: null,
        follows_schedule: false,
        holds_owed: true,
      }),
      "GET /accounts": ok([loan]),
    });
    renderWithProviders(<EquityCard account={house} />);
    expect(await screen.findByText("-$10.0001")).toBeInTheDocument();
    expect(screen.getByText(/loans without terms held at today’s owed balance/)).toBeInTheDocument();
    expect(screen.queryByText("Built from")).not.toBeInTheDocument();
    expect(screen.queryByText(/you paid down/)).not.toBeInTheDocument();
  });

  it("shows a read error", async () => {
    mockApi({ "GET /accounts/{account_id}/equity": fail(500, "Equity could not load") });
    renderWithProviders(<EquityCard account={house} />);
    expect(await screen.findByText("Equity could not load")).toBeInTheDocument();
  });

  it("restarts the initial read after the property unlinks a loan", async () => {
    let finish!: (reply: Reply) => void;
    const first = new Promise<Reply>((resolve) => { finish = resolve; });
    let reads = 0;
    mockApi({
      "GET /accounts": ok([loan]),
      "GET /accounts/{account_id}/equity": () => {
        reads += 1;
        return reads === 1 ? first : ok({ ...report, has_linked_loans: false, loans: [] });
      },
      "PATCH /accounts/{account_id}": ok({ ...loan, secured_by_id: null }),
    });
    const { user } = renderWithProviders(<><AssetPanel account={house} /><EquityCard account={house} /></>);
    await user.click(await screen.findByRole("button", { name: "Unlink Mortgage" }));
    await waitFor(() => expect(reads).toBe(2));
    await act(async () => { finish(ok(report)); });
    expect(screen.queryByRole("region", { name: "Equity" })).not.toBeInTheDocument();
  });
});
