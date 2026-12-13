import { useId, useState, type FormEvent, type ReactNode } from "react";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { InterestMethod, LoanKind, PaymentFrequency, RatePeriod, TermsInput, TermsOut } from "../../lib/loanTypes";
import { deleteLoanRate, deleteLoanTerms, loanPayoffKey, loanTermsKey, saveLoanRate, saveLoanTerms } from "../../lib/loanQueries";
import { formatDate } from "../../lib/dates";
import { formatMoney, moneyEditText } from "../../lib/money";
import { categoriesQuery } from "../../lib/names";
import { groupCategories } from "../CategorySelect";
import { Button, ErrorText, Input } from "../ui";
import { annualRate, PAYMENT_PERIODS } from "./loanDisplay";

const LOAN_KINDS: Record<LoanKind, string> = {
  mortgage: "Mortgage",
  heloc: "HELOC",
  home_equity: "Home equity",
  auto: "Auto",
  student: "Student",
  personal: "Personal",
  other: "Other",
};

const INTEREST_METHODS: Record<InterestMethod, string> = {
  monthly: "Monthly, on the balance",
  daily_simple: "Daily simple interest",
  semiannual_compound: "Compounded semi-annually",
};

const selectClass = "h-9 w-full min-w-0 rounded-md border border-border bg-card px-2 text-sm text-foreground";
const pairClass = "grid grid-cols-2 gap-x-3 gap-y-2";
const legendClass = "mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid min-w-0 grid-cols-1 gap-1 text-xs font-medium text-muted-foreground [&>input]:min-w-0 [&>input[type=date]]:px-2">
      <span>{label}</span>
      {children}
    </label>
  );
}

function Options({ values }: { values: Record<string, string> }) {
  return Object.entries(values).map(([value, label]) => <option key={value} value={value}>{label}</option>);
}

function value(fields: FormData, name: string) {
  return String(fields.get(name) ?? "").trim();
}

function optional(fields: FormData, name: string) {
  return value(fields, name) || null;
}

const methodFor = (kind: LoanKind): InterestMethod =>
  kind === "auto" || kind === "student" || kind === "personal" ? "daily_simple" : "monthly";

type LoanTermsFormProps = {
  terms: TermsOut | null;
  accountId: string;
  currency: string;
  onClose: () => void;
};

const writeKey = (accountId: string) => ["loan-terms-write", accountId];

export function LoanTermsForm(props: LoanTermsFormProps) {
  const pending = useIsMutating({ mutationKey: writeKey(props.accountId) }) > 0;
  const [waiting, setWaiting] = useState(pending);
  // If the panel was reopened during a write, initialize the fields from
  // the settled terms once that write updates the cache.
  if (waiting && pending) return <p role="status" className="text-sm text-muted-foreground">Saving loan terms…</p>;
  if (waiting) setWaiting(false);
  return <LoanTermsFields {...props} />;
}

function LoanTermsFields({ terms, accountId, currency, onClose }: LoanTermsFormProps) {
  const qc = useQueryClient();
  const categories = useQuery(categoriesQuery);
  const expenses = (categories.data ?? []).filter((category) => category.type === "category_expense");
  const categoryIds = new Map(expenses.map((expense) => [expense.path, expense.id]));
  const [category, setCategory] = useState(terms?.interest_category_id ?? "");
  const [kind, setKind] = useState<LoanKind>(terms?.kind ?? "other");
  const [method, setMethod] = useState<InterestMethod>(terms?.interest_method ?? methodFor(kind));
  const [methodChosen, setMethodChosen] = useState(terms != null);
  const [adjustable, setAdjustable] = useState(terms?.adjustable != null);
  const [rateEditor, setRateEditor] = useState<RatePeriod | "new" | null>(null);
  const categoryHelp = useId();
  const paymentHelp = useId();
  const rateFormId = useId();

  const refreshPayoff = () => qc.invalidateQueries({ queryKey: loanPayoffKey(accountId) });
  const termsWrite = useMutation({
    mutationKey: writeKey(accountId),
    mutationFn: async (body: TermsInput | null) => {
      if (body) return saveLoanTerms(accountId, body);
      await deleteLoanTerms(accountId);
      return null;
    },
    onSuccess: async (data) => {
      const queryKey = loanTermsKey(accountId);
      await qc.cancelQueries({ queryKey });
      if (data !== undefined) qc.setQueryData(queryKey, data);
      void refreshPayoff();
      await qc.invalidateQueries({ queryKey });
    },
  });
  const rateWrite = useMutation({
    mutationKey: writeKey(accountId),
    mutationFn: (change: RatePeriod | string) => typeof change === "string"
      ? deleteLoanRate(accountId, change)
      : saveLoanRate(accountId, change),
    onSuccess: async () => {
      setRateEditor(null);
      await Promise.all([qc.invalidateQueries({ queryKey: loanTermsKey(accountId) }), refreshPayoff()]);
    },
  });
  const busy = termsWrite.isPending || rateWrite.isPending;
  const settings = terms?.adjustable;

  function submitTerms(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const firstPayment = value(fields, "first_payment_on");
    termsWrite.mutate({
      kind,
      original_amount: value(fields, "original_amount"),
      started_on: value(fields, "started_on"),
      term_months: Number(value(fields, "term_months")),
      ...(firstPayment && { first_payment_on: firstPayment }),
      payment_frequency: value(fields, "payment_frequency") as PaymentFrequency,
      required_payment: optional(fields, "required_payment"),
      interest_category_id: category || null,
      interest_method: method,
      annual_rate: value(fields, "annual_rate"),
      interest_only_until: optional(fields, "interest_only_until"),
      balloon_on: optional(fields, "balloon_on"),
      adjustable: adjustable ? {
        index: optional(fields, "index"),
        margin: optional(fields, "margin"),
        first_change_on: value(fields, "first_change_on"),
        every_months: Number(value(fields, "every_months")),
        caps: {
          first: optional(fields, "first_cap"),
          each: optional(fields, "each_cap"),
          lifetime: optional(fields, "lifetime_cap"),
        },
        floor: optional(fields, "floor"),
      } : null,
    }, { onSuccess: onClose });
  }

  function submitRate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    rateWrite.mutate({
      effective_on: value(fields, "effective_on"),
      annual_rate: value(fields, "annual_rate"),
      payment: optional(fields, "payment"),
      note: optional(fields, "note"),
    });
  }

  function editRate(next: RatePeriod | "new" | null) {
    rateWrite.reset();
    setRateEditor(next);
  }

  const editedRate = rateEditor === "new" ? null : rateEditor;
  return (
    <>
      <form id={rateFormId} onSubmit={submitRate} />
      <form onSubmit={submitTerms}>
        <fieldset disabled={busy} className="grid min-w-0 gap-6 lg:grid-cols-3">
          <fieldset className="min-w-0 space-y-2">
            <legend className={legendClass}>The loan</legend>
            <Field label="Kind">
              <select
                className={selectClass}
                value={kind}
                onChange={(event) => {
                  const next = event.target.value as LoanKind;
                  setKind(next);
                  if (!methodChosen) setMethod(methodFor(next));
                }}
              >
                <Options values={LOAN_KINDS} />
              </select>
            </Field>
            <div className={pairClass}>
              <Field label="Original amount">
                <Input name="original_amount" inputMode="decimal" required defaultValue={terms ? moneyEditText(terms.original_amount) : ""} />
              </Field>
              <Field label="Started">
                <Input name="started_on" className="loan-date" type="date" required defaultValue={terms?.started_on} />
              </Field>
              <Field label="Term (months)">
                <Input name="term_months" type="number" min={1} required defaultValue={terms?.term_months} />
              </Field>
              <Field label="First payment">
                <Input name="first_payment_on" className="loan-date" type="date" defaultValue={terms?.first_payment_on} />
              </Field>
              <Field label="Payments">
                <select className={selectClass} name="payment_frequency" defaultValue={terms?.payment_frequency ?? "monthly"}>
                  <Options values={PAYMENT_PERIODS} />
                </select>
              </Field>
              <Field label="Principal and interest">
                <Input
                  name="required_payment"
                  inputMode="decimal"
                  aria-describedby={paymentHelp}
                  placeholder={terms ? moneyEditText(terms.initial_required_payment) : undefined}
                  defaultValue={terms?.required_payment == null ? "" : moneyEditText(terms.required_payment)}
                />
              </Field>
            </div>
            <p id={paymentHelp} className="text-sm text-muted-foreground">
              Worked out from the terms. Type your lender’s figure to use it instead.
            </p>
            <Field label="Interest category">
              <select
                className={selectClass}
                value={category}
                aria-describedby={categoryHelp}
                onChange={(event) => setCategory(event.target.value)}
              >
                <option value="">None</option>
                {category && !expenses.some((expense) => expense.id === category) && (
                  <option value={category}>Current category</option>
                )}
                {groupCategories(expenses).map((group) => (
                  <optgroup key={group.options[0].path} label={group.label}>
                    {group.options.map((option) => (
                      <option key={option.path} value={categoryIds.get(option.path)}>{option.name}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </Field>
            <p id={categoryHelp} className="text-sm text-muted-foreground">Pick a category used only for this loan’s interest.</p>
            <ErrorText>{categories.error?.message}</ErrorText>
          </fieldset>

          <fieldset className="min-w-0 space-y-2">
            <legend className={legendClass}>Interest</legend>
            <Field label="How interest is charged">
              <select
                className={selectClass}
                value={method}
                onChange={(event) => {
                  setMethodChosen(true);
                  setMethod(event.target.value as InterestMethod);
                }}
              >
                <Options values={INTEREST_METHODS} />
              </select>
            </Field>
            <div className={pairClass}>
              <Field label="Rate">
                <select className={selectClass} value={adjustable ? "adjustable" : "fixed"} onChange={(event) => setAdjustable(event.target.value === "adjustable")}>
                  <option value="fixed">Fixed</option>
                  <option value="adjustable">Adjustable</option>
                </select>
              </Field>
              <Field label="Original annual rate (%)">
                <Input name="annual_rate" inputMode="decimal" required defaultValue={terms?.annual_rate} />
              </Field>
            </div>
            {terms && (
              <ul aria-label="Rate periods" className="divide-y divide-border text-sm">
                {terms.rates.map((rate, i) => (
                  <li key={rate.effective_on} className="flex flex-wrap items-center justify-between gap-x-2 py-2">
                    <span>From {formatDate(rate.effective_on)}</span>
                    <strong>{annualRate(rate.annual_rate)}</strong>
                    {rate.payment != null && <span>{formatMoney(rate.payment, { currency })}</span>}
                    {i > 0 && (
                      <Button type="button" size="sm" variant="ghost" aria-label={`Edit rate from ${formatDate(rate.effective_on)}`} onClick={() => editRate(rate)}>
                        Edit
                      </Button>
                    )}
                    {rate.note && <span className="basis-full text-xs text-muted-foreground [overflow-wrap:anywhere]">{rate.note}</span>}
                  </li>
                ))}
              </ul>
            )}
            {rateEditor == null && (
              <Button type="button" size="sm" variant="outline" disabled={!terms} disabledReason="Save terms before adding rate changes." onClick={() => editRate("new")}>
                + Rate change
              </Button>
            )}
            {rateEditor && (
              <div key={editedRate?.effective_on ?? "new"} className="space-y-2 rounded-lg border border-border p-3">
                <div className={pairClass}>
                  <Field label="Effective on">
                    <Input form={rateFormId} name="effective_on" className="loan-date" type="date" required readOnly={editedRate != null} autoFocus={editedRate == null} defaultValue={editedRate?.effective_on} />
                  </Field>
                  <Field label="New annual rate (%)">
                    <Input form={rateFormId} name="annual_rate" inputMode="decimal" required autoFocus={editedRate != null} defaultValue={editedRate?.annual_rate} />
                  </Field>
                </div>
                <Field label="New principal and interest">
                  <Input form={rateFormId} name="payment" inputMode="decimal" defaultValue={editedRate?.payment == null ? "" : moneyEditText(editedRate.payment)} />
                </Field>
                <Field label="Note">
                  <Input form={rateFormId} name="note" defaultValue={editedRate?.note ?? ""} />
                </Field>
                <ErrorText>{rateWrite.error?.message}</ErrorText>
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" form={rateFormId} size="sm">Save rate change</Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => editRate(null)}>Cancel rate change</Button>
                  {editedRate && (
                    <Button type="button" size="sm" variant="ghost" className="text-destructive" onClick={() => rateWrite.mutate(editedRate.effective_on)}>
                      Delete rate change
                    </Button>
                  )}
                </div>
              </div>
            )}
            <fieldset hidden={!adjustable} disabled={!adjustable} className="mt-3 min-w-0 border-t border-border pt-3">
              <h3 className="mb-2 text-sm font-semibold">Adjustable settings</h3>
              <div className={pairClass}>
                <Field label="Index">
                  <Input name="index" defaultValue={settings?.index ?? ""} />
                </Field>
                <Field label="Margin (%)">
                  <Input name="margin" inputMode="decimal" defaultValue={settings?.margin ?? ""} />
                </Field>
                <Field label="First change">
                  <Input name="first_change_on" className="loan-date" type="date" required defaultValue={settings?.first_change_on} />
                </Field>
                <Field label="Then every (months)">
                  <Input name="every_months" type="number" min={1} required defaultValue={settings?.every_months} />
                </Field>
                <Field label="First cap (%)">
                  <Input name="first_cap" inputMode="decimal" defaultValue={settings?.caps?.first ?? ""} />
                </Field>
                <Field label="Each cap (%)">
                  <Input name="each_cap" inputMode="decimal" defaultValue={settings?.caps?.each ?? ""} />
                </Field>
                <Field label="Lifetime cap (%)">
                  <Input name="lifetime_cap" inputMode="decimal" defaultValue={settings?.caps?.lifetime ?? ""} />
                </Field>
                <Field label="Floor (%)">
                  <Input name="floor" inputMode="decimal" defaultValue={settings?.floor ?? ""} />
                </Field>
              </div>
            </fieldset>
          </fieldset>

          <fieldset className="min-w-0 space-y-2">
            <legend className={legendClass}>Special periods</legend>
            <Field label="Interest only until">
              <Input name="interest_only_until" className="loan-date" type="date" defaultValue={terms?.interest_only_until ?? ""} />
            </Field>
            <Field label="Balloon payment due">
              <Input name="balloon_on" className="loan-date" type="date" defaultValue={terms?.balloon_on ?? ""} />
            </Field>
            <p className="text-sm text-muted-foreground">
              Mortgage insurance and escrow are lines on the payment schedule, like any other part of the payment. The terms do not track them.
            </p>
          </fieldset>
        </fieldset>
        <ErrorText>{termsWrite.error?.message}</ErrorText>
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          {terms && (
            <Button
              type="button"
              className="mr-auto text-destructive"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                if (window.confirm("Delete these loan terms and rate changes?")) termsWrite.mutate(null, { onSuccess: onClose });
              }}
            >
              Delete terms
            </Button>
          )}
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy}>Save terms</Button>
        </div>
      </form>
    </>
  );
}
