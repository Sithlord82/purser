import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useQuery } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { loanTermsQuery } from "../../lib/loanQueries";
import { apiMock, fail, mockApi, ok } from "../../test/api";
import { accountOut } from "../../test/fixtures";
import { renderWithProviders } from "../../test/render";
import { LoanTermsForm } from "./LoanTermsForm";
import { terms } from "./loanTestFixtures";

const advanced = {
  ...terms,
  kind: "home_equity",
  payment_frequency: "semimonthly",
  interest_method: "semiannual_compound",
  interest_only_until: "2028-01-01",
  balloon_on: "2039-03-24",
  required_payment: null,
  adjustable: {
    index: "Example index",
    margin: "2.7500",
    first_change_on: "2030-05-01",
    every_months: 6,
    caps: { first: "5.0000", each: "1.0000", lifetime: "6.0000" },
    floor: "2.7500",
  },
} satisfies typeof terms;

function mockCategories() {
  mockApi({
    "GET /categories": ok([
      accountOut({ id: "cat-interest", type: "category_expense", path: "expenses.home_interest", name: "Loan interest" }),
      accountOut({ id: "cat-income", type: "category_income", path: "income.interest", name: "Interest income" }),
    ]),
  });
}

function FormFromQuery() {
  const result = useQuery(loanTermsQuery(terms.account_id));
  if (result.data === undefined) return null;
  return <LoanTermsForm terms={result.data} accountId={terms.account_id} currency="USD" onClose={() => {}} />;
}

describe("Loan terms panel (#1290)", () => {
  it("round-trips the fields and explains the dedicated expense category", async () => {
    mockCategories();
    mockApi({ "PUT /accounts/{account_id}/loan-terms": ok(advanced) });
    const close = vi.fn();
    const { user } = renderWithProviders(
      <LoanTermsForm terms={advanced} accountId={terms.account_id} currency="USD" onClose={close} />,
    );
    expect(await screen.findByRole("option", { name: "Loan interest" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Interest income" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Interest category")).toHaveAccessibleDescription("Pick a category used only for this loan’s interest.");
    expect(screen.getByLabelText("Interest category")).toHaveValue("cat-interest");
    expect(screen.getByLabelText("Kind")).toHaveValue("home_equity");
    expect(screen.getByLabelText("Original amount")).toHaveValue("450000.00");
    expect(screen.getByLabelText("Principal and interest")).toHaveValue("");
    expect(screen.getByRole("heading", { name: "Adjustable settings" })).toBeVisible();
    expect(screen.getByLabelText("First cap (%)")).toHaveValue("5.0000");
    await user.click(screen.getByRole("button", { name: "Save terms" }));
    const { account_id, initial_required_payment, rates, ...input } = advanced;
    expect(apiMock.PUT).toHaveBeenCalledWith("/accounts/{account_id}/loan-terms", {
      params: { path: { account_id } },
      body: { ...input, original_amount: "450000.00" },
    });
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
  });

  it("shows the adjustable settings only for Adjustable and keeps the server's refusal in the editor", async () => {
    mockCategories();
    mockApi({ "PUT /accounts/{account_id}/loan-terms": fail(422, "The original rate is out of range.") });
    const close = vi.fn();
    const { user } = renderWithProviders(
      <LoanTermsForm terms={terms} accountId={terms.account_id} currency="USD" onClose={close} />,
    );
    expect(screen.queryByRole("heading", { name: "Adjustable settings" })).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Rate", { exact: true }), "adjustable");
    expect(screen.getByRole("heading", { name: "Adjustable settings" })).toBeVisible();
    await user.selectOptions(screen.getByLabelText("Rate", { exact: true }), "fixed");
    expect(screen.queryByRole("heading", { name: "Adjustable settings" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save terms" }));
    expect(await screen.findByText("The original rate is out of range.")).toBeVisible();
    expect(screen.getByLabelText("Original annual rate (%)")).toHaveValue("6.3750");
    expect(close).not.toHaveBeenCalled();
  });

  it("creates terms using string amounts and the selected kind's default interest method", async () => {
    mockCategories();
    mockApi({ "PUT /accounts/{account_id}/loan-terms": ok(undefined, 204) });
    const { user } = renderWithProviders(<LoanTermsForm terms={null} accountId={terms.account_id} currency="USD" onClose={() => {}} />);
    await user.selectOptions(screen.getByLabelText("Kind"), "auto");
    expect(screen.getByLabelText("How interest is charged")).toHaveValue("daily_simple");
    fireEvent.change(screen.getByLabelText("Original amount"), { target: { value: "12345.6789" } });
    fireEvent.change(screen.getByLabelText("Started"), { target: { value: "2026-05-06" } });
    fireEvent.change(screen.getByLabelText("Term (months)"), { target: { value: "36" } });
    fireEvent.change(screen.getByLabelText("Original annual rate (%)"), { target: { value: "5.8750" } });
    await user.click(screen.getByRole("button", { name: "Save terms" }));
    expect(apiMock.PUT).toHaveBeenCalledWith("/accounts/{account_id}/loan-terms", {
      params: { path: { account_id: terms.account_id } },
      body: expect.objectContaining({
        original_amount: "12345.6789",
        term_months: 36,
        annual_rate: "5.8750",
        interest_method: "daily_simple",
      }),
    });
    expect(apiMock.PUT.mock.calls[0][1]?.body).not.toHaveProperty("first_payment_on");
  });

  it("adds, edits and deletes a dated rate using its own routes", async () => {
    mockCategories();
    const rate = { effective_on: "2030-05-01", annual_rate: "7.1250", payment: "2900.4100", note: "Announced adjustment" };
    let rates = [...terms.rates];
    mockApi({
      "GET /accounts/{account_id}/loan-terms": () => ok({ ...terms, rates }),
      "POST /accounts/{account_id}/loan-terms/rates": (init) => {
        rates = [...terms.rates, init.body as typeof rate];
        return ok(rates[1]);
      },
      "DELETE /accounts/{account_id}/loan-terms/rates": () => {
        rates = [...terms.rates];
        return ok(undefined, 204);
      },
    });
    const { user } = renderWithProviders(<FormFromQuery />);
    await user.click(await screen.findByRole("button", { name: "+ Rate change" }));
    fireEvent.change(screen.getByLabelText("Effective on"), { target: { value: rate.effective_on } });
    fireEvent.change(screen.getByLabelText("New annual rate (%)"), { target: { value: rate.annual_rate } });
    fireEvent.change(screen.getByLabelText("New principal and interest"), { target: { value: rate.payment } });
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: rate.note } });
    await user.click(screen.getByRole("button", { name: "Save rate change" }));
    expect(apiMock.POST).toHaveBeenCalledWith("/accounts/{account_id}/loan-terms/rates", {
      params: { path: { account_id: terms.account_id } },
      body: rate,
    });
    const list = within(screen.getByRole("list", { name: "Rate periods" }));
    expect(await list.findByText("7.125%")).toBeVisible();
    await user.click(list.getByRole("button", { name: "Edit rate from May 1, 2030" }));
    expect(screen.getByLabelText("Note")).toHaveValue(rate.note);
    fireEvent.change(screen.getByLabelText("New annual rate (%)"), { target: { value: "7.0000" } });
    await user.click(screen.getByRole("button", { name: "Save rate change" }));
    expect(await list.findByText("7%")).toBeVisible();
    await user.click(list.getByRole("button", { name: "Edit rate from May 1, 2030" }));
    await user.click(screen.getByRole("button", { name: "Delete rate change" }));
    expect(apiMock.DELETE).toHaveBeenCalledWith("/accounts/{account_id}/loan-terms/rates", {
      params: { path: { account_id: terms.account_id }, query: { effective_on: rate.effective_on } },
    });
    await waitFor(() => expect(list.queryByText("7%")).not.toBeInTheDocument());
    expect(list.getByText("6.375%")).toBeVisible();
    expect(apiMock.PUT).not.toHaveBeenCalled();
  });
});
