import { ChevronRight } from "lucide-react";
import { Link } from "react-router-dom";
import type { components } from "../api/schema";
import { formatDate } from "../lib/dates";
import { formatMoney, moneySign } from "../lib/money";
import { fmtQuantity } from "../pages/Positions";

type Line = components["schemas"]["HoldingsSummaryLineOut"];
export type Unvested = components["schemas"]["UnvestedOut"];

export const holdingLinkStyle = "font-medium text-primary underline-offset-4 hover:underline";

export function holdingPath(accountId: string, symbol: string) {
  return `/accounts/${accountId}/holdings/${encodeURIComponent(symbol)}`;
}

export function unvestedUnits(award: Unvested) {
  if (award.complete) return fmtQuantity(award.units);
  return moneySign(award.units) > 0 ? `At least ${fmtQuantity(award.units)}` : "—";
}

export function HoldingSymbol({
  accountId, line, className,
}: {
  accountId: string;
  line: Line;
  className?: string;
}) {
  return line.open_lots == null ? (
    <span className={className}>{line.symbol}</span>
  ) : (
    <Link className={`${className ?? ""} ${holdingLinkStyle}`} to={holdingPath(accountId, line.symbol)}>
      {line.symbol}
    </Link>
  );
}

export function HoldingLotCount({ line, award }: { line: Line; award?: Unvested }) {
  if (line.open_lots == null) return null;
  const unitLabel = award && (unvestedUnits(award) === "—" ? "unvested units unknown" : `${unvestedUnits(award)} unvested`);
  return (
    <div className="text-xs text-muted-foreground">
      {line.open_lots} {line.open_lots === 1 ? "lot" : "lots"}{unitLabel && ` · ${unitLabel}`}
    </div>
  );
}

export function UnvestedBlock({
  accountId, currency, awards = [],
}: {
  accountId: string;
  currency: string;
  awards?: Unvested[];
}) {
  if (awards.length === 0) return null;
  return (
    <section className="mt-3 rounded-lg bg-muted/50 px-3 py-2 text-sm" aria-label="Unvested">
      <div>
        <strong className="font-semibold">Unvested</strong>{" "}
        <span className="text-muted-foreground">· not in this total</span>
      </div>
      {awards.map((award) => (
        <div key={award.symbol} className="flex flex-wrap items-center justify-between gap-x-3">
          <span className="text-xs text-muted-foreground">
            {award.symbol} {unvestedUnits(award)} units
            {award.value != null && (award.complete || moneySign(award.units) > 0)
              ? ` ≈ ${formatMoney(award.value, { currency })} at today's price` : ""}
            {award.next_vest_date && (
              <> · next vest {formatDate(award.next_vest_date)}, {fmtQuantity(award.next_vest_units)} units</>
            )}
          </span>
          <Link className={`${holdingLinkStyle} inline-flex min-h-11 items-center gap-1`}
            to={`${holdingPath(accountId, award.symbol)}#vesting`}>
            Vesting schedule{awards.length > 1 && <span className="sr-only"> for {award.symbol}</span>}
            <ChevronRight aria-hidden="true" className="size-3.5" />
          </Link>
        </div>
      ))}
    </section>
  );
}
