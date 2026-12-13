import { Link } from "react-router-dom";
import type { PayoffOut } from "../../lib/loanTypes";
import { formatDate } from "../../lib/dates";
import { formatMoney } from "../../lib/money";
import { annualRate, PAYMENT_PERIODS, payoffMonth } from "./loanDisplay";

export function LoanFacts({ payoff }: { payoff?: PayoffOut | null }) {
  return (
    <div className="space-y-2">
      <h2 className="text-base font-semibold">Loan</h2>
      {payoff && <LoanTermsLine payoff={payoff} />}
    </div>
  );
}

function LoanTermsLine({ payoff }: { payoff: PayoffOut }) {
  const money = (amount: string) => formatMoney(amount, { currency: payoff.currency });
  const payment = payoff.has_payment_schedule ? payoff.scheduled_payment : payoff.required_payment;
  const cadence = payoff.has_payment_schedule ? payoff.scheduled_cadence : PAYMENT_PERIODS[payoff.payment_frequency].toLowerCase();
  const years = Math.floor(payoff.term_months / 12);
  const months = payoff.term_months % 12;
  const term = [years ? `${years} ${years === 1 ? "year" : "years"}` : "", months ? `${months} ${months === 1 ? "month" : "months"}` : ""].filter(Boolean).join(" ");
  return (
    <>
      <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-sm">
        <span><strong>{annualRate(payoff.current_annual_rate)}</strong> {payoff.rate_type}</span>
        {payment != null && (
          <span>
            <strong>{money(payment)}</strong> {payoff.has_payment_schedule ? "scheduled" : "required"}{cadence && ` ${cadence.toLowerCase()}`}
          </span>
        )}
        {payoff.next_due_on && (
          <span>
            Next due <strong>{formatDate(payoff.next_due_on)}</strong>
            {payoff.next_due_amount != null && `: ${money(payoff.next_due_amount)} required`}
          </span>
        )}
        <span>Started {payoffMonth(payoff.started_on)} · {term}</span>
        {payoff.rate_type === "adjustable" && payoff.next_rate_change_on && <span>Next change {formatDate(payoff.next_rate_change_on)}</span>}
        {payoff.interest_only_until && <span>Interest only until {formatDate(payoff.interest_only_until)}</span>}
      </div>
      {payoff.secured_by && (
        <p className="text-sm">
          Secured by{" "}
          <Link to={`/accounts/${payoff.secured_by.id}`} className="font-medium text-primary underline">
            {payoff.secured_by.name}
          </Link>
        </p>
      )}
    </>
  );
}

export function LoanFigures({ payoff }: { payoff: PayoffOut }) {
  const currency = payoff.currency;
  const money = (amount: string | null) => formatMoney(amount, { currency });
  const basis = payoff.has_payment_schedule ? "On your schedule" : "On required payments";
  return (
    <dl className="grid grid-cols-2 gap-px overflow-hidden border-t border-border bg-border sm:grid-cols-4">
      <Figure label="Interest paid to date" value={money(payoff.interest_paid_to_date)} />
      <Figure label={`Interest paid in ${payoff.year} so far`} value={money(payoff.interest_paid_ytd)} />
      <Figure
        label="Interest still to pay"
        value={money(payoff.interest_still_to_pay)}
        detail={basis + (payoff.lifetime_interest_saved == null
          ? ""
          : ` · about ${formatMoney(payoff.lifetime_interest_saved, { currency, places: 0 })} less over the life of the loan`)}
      />
      <Figure
        label="Projected payoff"
        value={payoffMonth(payoff.projected_payoff_on)}
        detail={basis + (payoff.original_payoff_on ? ` · original date ${payoffMonth(payoff.original_payoff_on)}` : "")}
        caps={payoff.rate_type === "adjustable"
          ? `If the rate rises to its caps · ${payoffMonth(payoff.caps_payoff_on)}`
          : null}
      />
    </dl>
  );
}

function Figure({ label, value, detail, caps }: { label: string; value: string; detail?: string; caps?: string | null }) {
  return (
    <div className="min-w-0 bg-card px-2 py-3 first:pl-0 sm:px-4">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-lg font-semibold leading-tight tabular-nums [overflow-wrap:anywhere] sm:text-xl">{value}</dd>
      {detail && <dd className="mt-1 text-xs leading-relaxed text-muted-foreground">{detail}</dd>}
      {caps && <dd className="mt-1 text-xs leading-relaxed text-muted-foreground">{caps}</dd>}
    </div>
  );
}
