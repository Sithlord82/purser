import { usePickable } from "../agent-ui/Pickable";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { components } from "../api/schema";
import { api, errorDetail } from "../lib/api";
import {
  FORECAST_OPTIONS,
  FLOOR_TYPES,
  HISTORY_PHRASES,
  eventCount,
  forecastQuery,
  isHistory,
  joinSeries,
  includeHistoryLow,
  lowIndex,
  offeredOptions,
  type BalancePoint,
  type ChartRanges,
  type ForecastRange,
  type HistoryRange,
} from "../lib/accountChart";
import { ATTENTION_PAGE } from "../lib/attention";
import { dayNumber, isLiabilityType, shownValue } from "../lib/balanceChart";
import { formatDate } from "../lib/dates";
import { amountBasisLabel } from "../lib/labels";
import { compareMoney, formatEstimate, formatMoney, formatNonzeroMoney, formatThresholdMoney, moneySign, negateMoney, sumMoney, typographicMinus } from "../lib/money";
import { cn } from "../lib/utils";
import { EstimatedAmount } from "./EstimatedAmount";
import { OccurrenceCertainty, OccurrenceEvidence } from "./OccurrenceCertainty";
import { Segmented } from "./Segmented";
import { TrendChart, type TrendBand, type TrendReference } from "./TrendChart";
import { DetailCard } from "./Tooltip";
import { Card } from "./ui";

type AccountOut = components["schemas"]["AccountOut"];
type BalanceHistoryOut = components["schemas"]["BalanceHistoryOut"];
type ForecastOut = components["schemas"]["ForecastOut"];

const METHOD_HINTS: Record<string, string> = {
  "postings+holdings": "Cash and holdings",
};

/** "12.50" -> "12.5", "10.00" -> "10", "0.00" -> "0": a percent the API
 * sends at two places, without its trailing zeros. */
export function trimZeros(value: string): string {
  return value.includes(".") ? value.replace(/0+$/, "").replace(/\.$/, "") : value;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function SummaryTile({
  label,
  value,
  detail,
  warning = false,
  valueClassName,
}: {
  label: string;
  value: ReactNode;
  detail: ReactNode;
  warning?: boolean;
  valueClassName?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-0.5 rounded-lg px-3.5 py-2.5", warning ? "bg-destructive-soft text-destructive" : "bg-muted")}>
      <span className={cn("text-xs", !warning && "text-muted-foreground")}>{label}</span>
      <span className={cn("text-xl font-semibold leading-tight tracking-tight tabular-nums", valueClassName)}>{value}</span>
      <span className={cn("text-xs", !warning && "text-muted-foreground")}>{detail}</span>
    </div>
  );
}

/** The most events a day card lists before "+N more". */
const DAY_CARD_EVENTS = 5;

/** The account page's Balance card (#594, #1144): the balance history as the
 * solid line up to Today and, when the forecast is on, the forecast after it
 * as the dashed line, in one chart. Two ranges are chosen separately (how far
 * back, how far ahead); the page keeps them in its address. A liability
 * charts what is owed, on both sides of Today.
 *
 * Summary tiles show the history change, the lowest point on the whole
 * plot and the forecast end when the balance moves. Selecting a day hands its date
 * and whether it is ahead of today to `onPickDate`. */
export function BalanceCard({
  account,
  ranges,
  onRangesChange,
  onPickDate,
}: {
  account: AccountOut;
  ranges: ChartRanges;
  onRangesChange: (next: ChartRanges) => void;
  onPickDate?: (date: string, ahead: boolean) => void;
}) {
  const owed = isLiabilityType(account.type);
  const currency = account.currency;
  const floor = FLOOR_TYPES.has(account.type) ? account.min_balance : null;
  const limit = account.type === "credit_card" ? account.credit_limit : null;
  const lowLabel = owed ? "Most owed" : "Lowest";
  const closed = !!account.closed_at;
  const money = (v: string | null | undefined) => formatMoney(v, { currency });
  // A day card's event amount, signed as a change with a real minus sign
  // (decision 210): "+$2,400.00", "−$455.00"; an estimated one "≈ −$95.00" (#556).
  const eventAmount = (e: { amount: string; certainty?: { amount_estimated: boolean } | null }) =>
    e.certainty?.amount_estimated
      ? formatEstimate(e.amount, { currency, signDisplay: "always" })
      : typographicMinus(formatMoney(e.amount, { currency, signDisplay: "always" }));
  const range = ranges.history;
  const days = ranges.forecast === "off" ? null : Number(ranges.forecast);

  const history = useQuery({
    queryKey: ["balance-history", account.id, range],
    queryFn: async () => {
      const { data, error } = await api.GET("/accounts/{account_id}/balance/history", {
        params: { path: { account_id: account.id }, query: { range } },
      });
      if (error) throw new Error(errorDetail(error));
      return data as BalanceHistoryOut;
    },
    placeholderData: (previous) => previous,
  });
  const forecast = useQuery({
    ...forecastQuery(account.id, days),
    placeholderData: (previous) => previous,
  });
  // History can finish during matching while the forecast keeps retrying.
  // Refresh it once matching finishes before replacing the displayed pair.
  const [refreshHistory, setRefreshHistory] = useState(false);
  const refetchHistory = history.refetch;
  const readingForecast = days != null && forecast.fetchStatus !== "idle";
  if (readingForecast && forecast.failureCount > 0 && !refreshHistory) setRefreshHistory(true);
  useEffect(() => {
    if (!refreshHistory || readingForecast) return;
    if (days == null || forecast.isError) {
      setRefreshHistory(false);
      return;
    }
    let current = true;
    void refetchHistory().finally(() => {
      if (current) setRefreshHistory(false);
    });
    return () => { current = false; };
  }, [refreshHistory, readingForecast, days, range, forecast.isError, refetchHistory]);

  // Draw once (#1152): the chart waits for both answers for the chosen
  // ranges (a failed forecast leaves the history to draw alone, with its
  // error), and until then keeps what it last drew, dimmed, rather than
  // replaying the draw-in on the previous range's placeholder data. A
  // background refetch of the same ranges is fresh at once: no dim, no replay.
  const rangeKey = `${account.id}:${range}:${ranges.forecast}`;
  const ready =
    history.data != null &&
    !history.isPlaceholderData &&
    !history.isError &&
    history.fetchStatus === "idle" &&
    !readingForecast &&
    !refreshHistory &&
    (days == null || forecast.isError || (forecast.data != null && !forecast.isPlaceholderData));
  const [shown, setShown] = useState<{
    hist: BalanceHistoryOut;
    fc: ForecastOut | undefined;
    range: HistoryRange;
    forecast: ForecastRange;
    key: string;
  } | null>(null);
  const freshFc = days != null && !forecast.isError ? forecast.data : undefined;
  if (ready && (shown?.hist !== history.data || shown?.fc !== freshFc || shown?.key !== rangeKey)) {
    setShown({ hist: history.data, fc: freshFc, range, forecast: ranges.forecast, key: rangeKey });
  }
  const hist = shown?.hist;
  const fc = shown?.fc;
  // The windows the drawn chart covers (the chosen ones once it has drawn).
  // The server answers a window the account's history does not cover as
  // all (#1208): the drawn chart's window is its answer.
  const answered = shown?.hist.range;
  const shownRange = isHistory(answered) ? answered : (shown?.range ?? range);
  const drawKey = shown?.key ?? rangeKey;
  const stale = shown != null && shown.key !== rangeKey;
  // Only the windows the account's history covers, the chosen one pressed
  // at once while it loads.
  const historyOptions = offeredOptions(hist?.ranges);
  const historyValue = stale ? range : shownRange;

  const view = useMemo(() => {
    if (!hist || hist.first_activity == null) return null;
    const joined = joinSeries(hist, fc, owed);
    const { points } = joined;
    if (points.length < 2) return null;
    const joinIndex = includeHistoryLow(points, hist, joined.joinIndex, owed);
    const ahead = joinIndex >= 0;
    const index = lowIndex(points, owed);
    const low = points[index];
    const forecastPoints = ahead ? points.slice(joinIndex + 1) : [];
    const changed = ahead && forecastPoints.some((p) => compareMoney(p.balance, points[joinIndex].balance) !== 0);
    const end = changed ? forecastPoints.at(-1) : undefined;
    const underFloor = floor != null && compareMoney(low.balance, floor) < 0;
    const overLimit = limit != null && forecastPoints.some((p) => compareMoney(p.balance, limit) > 0);
    const dots = points.flatMap((p, i) => i !== index && p.ahead && eventCount(p.day) > 0 ? [i] : []);
    const band: (TrendBand | null)[] | null = points.some((p) => p.band) ? points.map((p) => p.band ?? null) : null;
    const spanDays = dayNumber(points[points.length - 1].date) - dayNumber(points[0].date);
    return { points, joinIndex, ahead, index, low, end, underFloor, overLimit, dots, band, spanDays };
  }, [hist, fc, owed, floor, limit]);

  const change = hist ? (owed ? negateMoney(hist.change) : hist.change) : null;
  // A window that opens near zero makes any percent absurd (+31,864%), so
  // past 1,000% the amount speaks alone.
  const rawPct = hist?.change_pct ?? null;
  const changePct =
    rawPct != null && compareMoney(rawPct.replace(/^-/, ""), "1000") < 0 ? (owed ? negateMoney(rawPct) : rawPct) : null;
  // Good news is green: a balance going up, or what is owed going down.
  const changeGood = change != null && (owed ? moneySign(change) < 0 : moneySign(change) > 0);
  const changeFlat = change == null || moneySign(change) === 0;

  const today = fc?.days[0]?.date ?? null;
  const forecastDays = shown?.forecast;
  const threshold = limit ?? floor;
  const references: TrendReference[] = threshold != null ? [{
    id: limit != null ? "limit" : "floor",
    value: threshold,
    valueLabel: formatThresholdMoney(threshold, currency),
    label: limit != null ? "Limit" : "Minimum",
    shade: limit == null,
  }] : [];
  const warning = view?.underFloor || view?.overLimit;
  const lowDetail = view && (view.underFloor || view.overLimit) && threshold != null
    ? `${formatDate(view.low.date)} · ${formatNonzeroMoney(
        view.underFloor
          ? sumMoney([threshold, negateMoney(view.low.balance)])
          : sumMoney([view.low.balance, negateMoney(threshold)]),
        currency,
      )} ${view.underFloor ? "below" : "over"} your ${formatThresholdMoney(threshold, currency)} ${view.underFloor ? "minimum" : "limit"}`
    : view && `${formatDate(view.low.date)}${view.low.ahead ? " · forecast" : ""}`;

  // The figures behind the change chip, all the server's (#1153): the
  // window's first point, today's balance and the change, as owed on a
  // liability's chart. The forecast is not in them.
  const period = HISTORY_PHRASES[shownRange];
  const changeText =
    change != null
      ? `${formatMoney(change, { currency, signDisplay: "always" })}${changePct != null ? ` (${moneySign(changePct) > 0 ? "+" : ""}${trimZeros(changePct)}%)` : ""}`
      : "";
  const opening = hist?.points[0] ?? null;
  const openingText = opening ? money(shownValue(opening.balance, owed)) : "";
  const currentText = hist ? money(shownValue(hist.current, owed)) : "";
  // The chip's words for a screen reader (the card is visual only); the
  // period is the lead just before it.
  const changeWords = opening
    ? `Change ${changeText}, from ${openingText} on ${formatDate(opening.date)} to ${currentText} today. The forecast is not counted.`
    : `Change ${changeText}. The forecast is not counted.`;
  const changeCard = (
    <div className="flex flex-col gap-1" data-testid="change-card">
      <span className="font-semibold">{period}</span>
      {opening && (
        <div className="flex justify-between gap-2">
          <span className="text-muted-foreground">{formatDate(opening.date)}</span>
          <span className="font-medium">{openingText}</span>
        </div>
      )}
      <div className="flex justify-between gap-2">
        <span className="text-muted-foreground">Today</span>
        <span className="font-medium">{currentText}</span>
      </div>
      <div className="flex justify-between gap-2 border-t border-border pt-1">
        <span className="text-muted-foreground">Change</span>
        <span className="font-semibold">{changeText}</span>
      </div>
      <span className="text-xs text-muted-foreground">The forecast is not counted.</span>
    </div>
  );

  const label = view
    ? `${owed ? "Amount owed" : "Balance"} ${period.toLowerCase()}: ${money(view.points[0].balance)} on ${formatDate(view.points[0].date)}` +
      (view.ahead
        ? `, ${money(view.points[view.joinIndex].balance)} today.`
        : ` to ${money(view.points[view.points.length - 1].balance)} on ${formatDate(view.points[view.points.length - 1].date)}.`) +
      ` ${lowLabel} ${money(view.low.balance)} on ${lowDetail}.` +
      (view.end ? ` In ${forecastDays} days, ${money(view.end.balance)} on ${formatDate(view.end.date)}.` : "") +
      " Use the arrow keys to read each day."
    : "";
  const percentText = changePct == null ? "" : `${moneySign(changePct) > 0 ? "+" : ""}${trimZeros(changePct)}% · `;
  const tiles = view && change != null && (
    <div
      className={cn("mt-3 grid gap-3", view.end ? "sm:grid-cols-3" : "sm:grid-cols-2")}
      data-testid="balance-summary-tiles"
    >
      <SummaryTile
        label={`Change, ${period.toLowerCase()}`}
        value={
          <DetailCard focusable card={changeCard}>
            <span data-testid="balance-change">
              <span aria-hidden="true">{formatMoney(change, { currency, signDisplay: "always" })}{owed && " owed"}</span>
              <span className="sr-only">{changeWords}</span>
            </span>
          </DetailCard>
        }
        valueClassName={changeFlat ? "text-muted-foreground" : changeGood ? "text-success" : "text-destructive"}
        detail={`${percentText}the forecast is not counted`}
      />
      <SummaryTile label={lowLabel} value={money(view.low.balance)} detail={lowDetail} warning={warning} />
      {view.end && (
        <SummaryTile
          label={`In ${forecastDays} days`}
          value={`${money(view.end.balance)}${owed ? " owed" : ""}`}
          detail={`${formatDate(view.end.date)} · forecast`}
        />
      )}
    </div>
  );

  const scheduled = fc?.coverage.schedules_active ?? 0;
  const flat = !!fc && scheduled === 0 && fc.days.every((d) => d.events.length === 0);
  const banded = !!fc && fc.days.some((d) => d.low != null && d.high != null);

  const chartName = fc ? "Balance and forecast" : "Balance history";
  const chart = usePickable<HTMLDivElement>(
    {
      kind: "chart",
      chart: fc ? "forecast" : "balance_history",
      account_id: account.id,
      range: view ? { start: view.points[0].date, end: view.points[view.points.length - 1].date } : shownRange,
      series: [
        owed ? "amount owed" : "balance",
        ...(fc ? ["forecast"] : []),
        ...(banded ? ["estimated range"] : []),
        ...references.map(({ label }) => label),
      ],
    },
    `Chart · ${chartName} · ${account.name} · ${period}${fc && forecastDays ? ` + ${forecastDays} days` : ""}`,
  );
  return (
    // Clipped sideways only: the day card hangs below the plot (#1143).
    <Card {...chart.props} className="overflow-x-clip p-4 sm:px-6 sm:py-4" role="region" aria-label="Balance">
      <TrendChart
        title={
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <h2 className="text-sm font-semibold">
              {owed ? "Amount owed" : "Balance"}
              {hist && METHOD_HINTS[hist.method] && (
                <span className="text-xs font-normal text-muted-foreground"> · {METHOD_HINTS[hist.method]}</span>
              )}
            </h2>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              {historyOptions.length > 0 && (
                <div className="flex items-center gap-2">
                  <span aria-hidden="true" className="text-xs text-muted-foreground">
                    History
                  </span>
                  <Segmented
                    label="History"
                    options={historyOptions}
                    value={historyValue}
                    onChange={(history) => onRangesChange({ ...ranges, history })}
                  />
                </div>
              )}
              {!closed && (
                <div className="flex items-center gap-2">
                  <span aria-hidden="true" className="text-xs text-muted-foreground">
                    Forecast
                  </span>
                  <Segmented
                    label="Forecast"
                    options={FORECAST_OPTIONS}
                    value={ranges.forecast}
                    onChange={(next) => onRangesChange({ ...ranges, forecast: next })}
                  />
                </div>
              )}
            </div>
          </div>
        }
        points={view?.points ?? null}
        currency={currency}
        label={label}
        drawKey={drawKey}
        stale={stale}
        loading={!shown && !history.isError}
        error={
          history.error
            ? `Could not load the balance history: ${history.error.message}`
            : forecast.error && days != null
              ? `Could not load the forecast: ${forecast.error.message}`
              : null
        }
        empty={hist && !view ? "No balance history yet." : null}
        marks={view ? [{ index: view.index, label: lowLabel, direct: true, above: owed, warning }] : undefined}
        references={references}
        dots={view?.dots}
        band={view?.band}
        dashFrom={view?.ahead ? view.joinIndex : undefined}
        nowIndex={view?.ahead ? view.joinIndex : undefined}
        todayLine={!!view?.ahead}
        height={210}
        spanDays={view?.spanDays}
        onPick={onPickDate ? (date) => onPickDate(date, today != null && date > today) : undefined}
        summary={tiles || undefined}
        header={(hovered) => {
          const point = hovered as BalancePoint | null;
          return point && (
            <>
              <span className="text-lg font-semibold">{money(point.balance)}</span>
              <span className="text-sm text-muted-foreground">
                {formatDate(point.date)}
                {point.ahead &&
                  `, forecast${eventCount(point.day) > 0 ? `, ${eventCount(point.day)} scheduled` : ""}`}
              </span>
            </>
          );
        }}
        dayCard={(point) => {
          const p = point as BalancePoint;
          const day = p.ahead ? p.day : undefined;
          if (!day || day.events.length === 0) return null;
          const ranged =
            p.band != null && (compareMoney(p.band.low, p.balance) !== 0 || compareMoney(p.band.high, p.balance) !== 0);
          return (
            <>
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-semibold">{formatDate(p.date)}</span>
                <span className="text-xs text-muted-foreground">Forecast</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">{owed ? "Owed after" : "Balance after"}</span>
                <span className="font-semibold">{money(p.balance)}</span>
              </div>
              {ranged && p.band && (
                <div className="flex justify-between gap-2 text-xs text-muted-foreground">
                  <span>Could be</span>
                  <span>
                    {money(p.band.low)} to {money(p.band.high)}
                  </span>
                </div>
              )}
              <div className="mb-1 mt-1.5 border-t border-border" />
              {day.events.slice(0, DAY_CARD_EVENTS).map((e, i) => (
                <div key={i} className="flex justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block truncate">{e.label}</span>
                    {e.certainty?.amount_estimated && e.basis && (
                      <span className="block truncate text-xs text-muted-foreground">{amountBasisLabel(e.basis)}</span>
                    )}
                    {e.overdue && <span className="block text-xs text-destructive">overdue</span>}
                  </span>
                  <span
                    className={cn("shrink-0 whitespace-nowrap", moneySign(e.amount) > 0 && "font-medium text-success")}
                  >
                    {eventAmount(e)}
                  </span>
                </div>
              ))}
              {day.events.length > DAY_CARD_EVENTS && (
                <span className="text-xs text-muted-foreground">+{day.events.length - DAY_CARD_EVENTS} more</span>
              )}
            </>
          );
        }}
      />

      {view && fc && (
        <>
          <p className="mt-2 text-xs text-muted-foreground">
            {flat
              ? "No scheduled transactions on this account, so the forecast is flat."
              : `Dashed: what ${plural(scheduled, "scheduled transaction")} will do to the balance.` +
                (banded ? " Shaded: the range of the estimated amounts." : "")}
            {fc.coverage.suggestions_open > 0 && (
              <>
                {" "}
                <Link to={ATTENTION_PAGE} className="underline">
                  {plural(fc.coverage.suggestions_open, "suggestion")} open
                </Link>
                .
              </>
            )}
            {(fc.coverage.matches_pending ?? 0) > 0 &&
              ` ${fc.coverage.matches_pending} awaiting match confirmation (left out as paid).`}
            {/* A cash account's worst case, when its estimates could take it
                under its minimum (or zero) though the expected line stays above. */}
            {!owed &&
              fc.pessimistic_low &&
              compareMoney(fc.pessimistic_low.balance, fc.min_balance ?? "0") < 0 &&
              !fc.first_shortfall &&
              ` Could dip to ${money(fc.pessimistic_low.balance)} on ${formatDate(fc.pessimistic_low.date)} if estimates come in at the edge of their range.`}
            {onPickDate && " Select a day to see it in the register."}
          </p>
          <details className="mt-1 text-sm">
            <summary className="cursor-pointer text-xs font-medium text-primary">Upcoming and estimate details</summary>
            <div className="max-h-80 space-y-2 overflow-auto">
              {fc.days.flatMap((day) =>
                day.events.map((event, index) => (
                  <div key={`${day.date}-${index}`}>
                    <span>
                      {formatDate(day.date)} · {event.label} ·{" "}
                      {event.certainty?.amount_estimated ? (
                        <EstimatedAmount value={event.amount} currency={currency} />
                      ) : (
                        money(event.amount)
                      )}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {" "}
                      · Amount calculation: {event.basis ? amountBasisLabel(event.basis) : "not recorded"}
                    </span>
                    <OccurrenceCertainty value={event.certainty} />
                    {event.certainty?.slot && (
                      <OccurrenceEvidence
                        slot={event.certainty.slot}
                        onSaved={() => {
                          void forecast.refetch();
                        }}
                      />
                    )}
                  </div>
                )),
              )}
            </div>
          </details>
        </>
      )}
      {view && !fc && onPickDate && (
        <p className="mt-1 text-xs text-muted-foreground">Select a day to see its transactions.</p>
      )}
    </Card>
  );
}
