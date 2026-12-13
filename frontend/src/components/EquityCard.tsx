import { useId } from "react";
import { useQuery } from "@tanstack/react-query";
import type { components } from "../api/schema";
import { api, errorDetail } from "../lib/api";
import { chartGeometry, monthTicks, stepBandPath, stepPath } from "../lib/balanceChart";
import { formatDate } from "../lib/dates";
import { compareMoney, formatMoney, formatMoneyCompact, formatThresholdMoney } from "../lib/money";
import { accountNamesQuery } from "../lib/names";
import { useWidth } from "../lib/useWidth";
import { Card, CardTitle, ErrorText } from "./ui";

type Equity = components["schemas"]["EquityOut"];
type Account = components["schemas"]["AccountOut"];

const PAD = { t: 22, r: 12, b: 26, l: 56 };
const HEIGHT = 220;

export function EquityCard({ account }: { account: Account }) {
  const result = useQuery({
    queryKey: ["account", account.id, "equity"],
    // TanStack cancels an in-flight refetch only after data exists. Seed
    // an empty cache entry so a write invalidates even the first read.
    initialData: null,
    initialDataUpdatedAt: 0,
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET("/accounts/{account_id}/equity", {
        params: { path: { account_id: account.id } },
        signal,
      });
      if (error) throw new Error(errorDetail(error));
      return data;
    },
  });
  const report = result.data;
  const names = useQuery({ ...accountNamesQuery, enabled: !!report?.loans.length });
  const nameById = new Map(names.data?.map((loan) => [loan.id, loan.name]));
  if (!report && account.secured_loan_ids.length === 0 && !result.isError) return null;
  if (report && !report.has_linked_loans) return null;

  const amount = (value: string | null, signDisplay: "auto" | "always" = "auto") =>
    formatMoney(value, { currency: account.currency, signDisplay, preservePrecision: true });
  const parts = report?.breakdown;
  return (
    <Card role="region" aria-label="Equity" className="min-w-0 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <CardTitle className="mb-0">Equity</CardTitle>
          {report && (
            <p className="mt-1 text-sm text-muted-foreground">
              Value {amount(report.value)}
              {report.loans.map((loan, index) => (
                <span key={loan.account_id}>
                  {index === 0 && report.owed != null ? " less " : " · "}
                  {nameById.get(loan.account_id) ?? "Secured loan"}{" "}
                  {formatMoney(loan.owed, { currency: loan.currency, preservePrecision: true })}
                </span>
              ))}
            </p>
          )}
        </div>
        {report?.equity != null && (
          <div className="sm:text-right">
            <p className="text-2xl font-semibold tabular-nums">{amount(report.equity)}</p>
            {report.owned_percent != null && (
              <p className="text-sm text-muted-foreground">
                You own {report.owned_percent}% · loan to value {report.loan_to_value_percent}%
              </p>
            )}
          </div>
        )}
      </div>
      <ErrorText>{result.error?.message}</ErrorText>
      {!report && result.isFetching && <p className="text-sm text-muted-foreground">Loading equity…</p>}
      {report && report.series.length === 0 && (
        <p className="text-sm text-muted-foreground">The property and its linked loans use different currencies.</p>
      )}
      {report && report.series.length > 0 && (
        <div className="grid min-w-0 gap-6 xl:grid-cols-2">
          <EquityChart report={report} />
          {(parts || report.principal_paid_this_year) && (
            <div className="min-w-0 space-y-4">
              {parts && (
                <div>
                  <h3 className="mb-2 text-sm text-muted-foreground">Built from</h3>
                  <dl className="divide-y divide-border border-t border-border text-sm">
                    <EquityRow label="Down payment" amount={amount(parts.down_payment)} />
                    <EquityRow label="Principal paid down" amount={amount(parts.principal_paid_down)} />
                    <EquityRow label="Change in value" amount={amount(parts.change_in_value, "always")} />
                    <EquityRow label="Improvements (money put in)" amount={amount(parts.improvements)} />
                    <EquityRow label="Equity today" amount={amount(report.equity)} total />
                  </dl>
                </div>
              )}
              {report.principal_paid_this_year && (
                <p className="text-sm text-muted-foreground">
                  In {report.as_of.slice(0, 4)} you paid down {amount(report.principal_paid_this_year)} of principal.
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

function EquityRow({ label, amount, total = false }: { label: string; amount: string; total?: boolean }) {
  return (
    <div className={`flex items-baseline justify-between gap-3 py-2.5${total ? " !border-t-2 !border-foreground font-semibold" : ""}`}>
      <dt>{label}</dt>
      <dd className="shrink-0 tabular-nums">{amount}</dd>
    </div>
  );
}

function EquityChart({ report }: { report: Equity }) {
  const [ref, measured] = useWidth<HTMLDivElement>();
  const id = useId();
  const reveal = `${id}-reveal`;
  const past = `${id}-past`;
  const future = `${id}-future`;
  const width = Math.max(PAD.l + PAD.r + 16, measured);
  const first = report.series[0];
  const last = report.series[report.series.length - 1];
  const today = report.series.find((point) => point.date === report.as_of) ?? last;
  const geometry = chartGeometry(
    report.series.map((p) => ({ date: p.date, balance: p.value })),
    { width, height: HEIGHT, pad: PAD },
    ["0", ...report.series.map((p) => p.owed)],
  );
  const todayX = geometry.x(report.as_of);
  const base = geometry.y("0");
  const owed = report.series.map((p): [number, number] => [geometry.x(p.date), geometry.y(p.owed)]);
  const owedLine = stepPath(owed);
  const owedArea = stepBandPath(owed, owed.map(([x]) => [x, base]));
  const equityArea = stepBandPath(geometry.xy, owed);
  const ticks = monthTicks(first.date, last.date, width - PAD.l - PAD.r)
    .filter(({ date }) => geometry.x(date) >= PAD.l + 10 && geometry.x(date) <= width - PAD.r - 10);
  const grid = [geometry.lo, "0", geometry.hi]
    .filter((value, index, values) => values.findIndex((v) => compareMoney(v, value) === 0) === index);
  const projected = last.date > report.as_of;
  const bookedChange = report.series.some((point) =>
    point.date > report.as_of && compareMoney(point.value, today.value) !== 0);
  const valueNote = `value ${bookedChange ? "then " : ""}held at ${formatThresholdMoney(last.value, report.currency)}`;
  const futureNote = [
    report.follows_schedule ? "your schedule" : null,
    report.holds_owed ? "loans without terms held at today’s owed balance" : null,
    bookedChange ? "booked value changes" : null,
    valueNote,
  ].filter(Boolean).join(", ");
  return (
    <figure ref={ref} className="min-w-0 space-y-2">
      <svg
        className="block max-w-full"
        width={width}
        height={HEIGHT}
        viewBox={`0 0 ${width} ${HEIGHT}`}
        role="img"
        aria-label={`Property value split into equity and owed from ${formatDate(first.date)} through ${formatDate(last.date)}`}
      >
        <defs>
          <clipPath id={reveal}>
            <rect className="chart-reveal" x={PAD.l} y={0} width={width - PAD.l} height={HEIGHT} />
          </clipPath>
          <clipPath id={past}>
            <rect x={0} y={0} width={todayX} height={HEIGHT} />
          </clipPath>
          <clipPath id={future}>
            <rect x={todayX} y={0} width={width - todayX} height={HEIGHT} />
          </clipPath>
        </defs>
        {grid.map((value) => (
          <g key={value}>
            <line x1={PAD.l} x2={width - PAD.r} y1={geometry.y(value)} y2={geometry.y(value)} className="stroke-border" />
            <text x={PAD.l - 6} y={geometry.y(value) + 3} textAnchor="end" className="fill-muted-foreground text-[10px]">
              {formatMoneyCompact(value, { currency: report.currency })}
            </text>
          </g>
        ))}
        <g clipPath={`url(#${reveal})`}>
          <g clipPath={`url(#${past})`}>
            <path d={owedArea} className="fill-muted-foreground/50" />
            <path d={equityArea} className="fill-success/85" />
            <path d={owedLine} fill="none" className="stroke-muted-foreground/75" />
          </g>
          <g clipPath={`url(#${future})`}>
            <path d={owedArea} className="fill-muted-foreground/22" />
            <path d={equityArea} className="fill-success/42" />
            <path d={owedLine} fill="none" className="stroke-muted-foreground/55" />
          </g>
          <line x1={todayX} x2={todayX} y1={PAD.t - 5} y2={HEIGHT - PAD.b} strokeDasharray="3 3" className="stroke-muted-foreground" />
          <text x={Math.min(todayX + 4, width - 34)} y={12} className="fill-muted-foreground text-[10px]">Today</text>
        </g>
        <circle cx={todayX} cy={geometry.y(today.value)} r={3} className="chart-pop fill-success" />
        {projected && (
          <circle
            data-testid="equity-owed-end"
            cx={geometry.x(last.date)}
            cy={geometry.y(last.owed)}
            r={3}
            className="chart-pop fill-muted-foreground"
          />
        )}
        {ticks.map(({ date, label }) => (
          <text key={date} x={geometry.x(date)} y={HEIGHT - 8} textAnchor="middle" className="fill-muted-foreground text-[10px]">
            {label}
          </text>
        ))}
      </svg>
      <figcaption className="space-y-1 text-sm text-muted-foreground">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="inline-flex items-center gap-2"><span aria-hidden="true" className="h-2.5 w-5 bg-success/85" />Equity</span>
          <span className="inline-flex items-center gap-2"><span aria-hidden="true" className="h-2.5 w-5 bg-muted-foreground/50" />Owed</span>
        </div>
        {projected && <p>Lighter after today: {futureNote}</p>}
      </figcaption>
    </figure>
  );
}
