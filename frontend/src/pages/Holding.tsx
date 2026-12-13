import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import type { components } from "../api/schema";
import { GainText, holdingsSummaryQuery } from "../components/HoldingsCard";
import { holdingLinkStyle, type Unvested } from "../components/HoldingLinks";
import { PageHeader } from "../components/PageHeader";
import { QueryState } from "../components/QueryState";
import { StatTile } from "../components/StatTile";
import { Button, Card, CardTitle, Table, Td, Th, buttonVariants } from "../components/ui";
import { api, errorDetail } from "../lib/api";
import { useSettledToday } from "../lib/clock";
import { formatDate } from "../lib/dates";
import { formatCoinPrice, formatMoney, moneySign } from "../lib/money";
import { symbolKey } from "../lib/symbols";
import { cn } from "../lib/utils";
import { fmtQuantity } from "./Positions";
import { LotDrawer, LotTerm, lotSource } from "./holding/LotDrawer";
import { Vesting } from "./holding/Vesting";

type Account = components["schemas"]["AccountOut"];
type Position = components["schemas"]["PositionOut"];
type LotPage = components["schemas"]["LotPageOut"];
type SaleGain = components["schemas"]["SaleGainOut"];

const holdingTile = "rounded-lg bg-muted/50 px-3 py-2";

const numeric = "text-right tabular-nums";
const muted = "text-xs text-muted-foreground";

export default function Holding() {
  const { accountId, symbol: routeSymbol } = useParams<{ accountId: string; symbol: string }>();
  const symbol = symbolKey(routeSymbol ?? "");
  const account = useQuery({
    queryKey: ["account", accountId],
    enabled: !!accountId,
    queryFn: async () => {
      const { data, error } = await api.GET("/accounts/{account_id}", {
        params: { path: { account_id: accountId! } },
      });
      if (!data || error) throw new Error(errorDetail(error));
      return data;
    },
  });
  return (
    <QueryState query={account} what="account">
      {(data) => data.type === "brokerage" && data.holdings_source === "manual"
        ? <ManualHolding key={`${data.id}/${symbol}`} account={data} symbol={symbol} />
        : <p className="text-sm text-muted-foreground">This account takes its holdings from a feed.</p>}
    </QueryState>
  );
}

function ManualHolding({ account, symbol }: { account: Account; symbol: string }) {
  const summary = useQuery(holdingsSummaryQuery(account.id));
  const positions = useQuery({
    queryKey: ["positions", account.id, "holding", symbol],
    queryFn: async () => {
      const { data, error } = await api.GET("/accounts/{account_id}/positions", {
        params: { path: { account_id: account.id }, query: { include_closed: true, symbol } },
      });
      if (!data || error) throw new Error(errorDetail(error));
      return data;
    },
  });
  return (
    <QueryState query={summary} what="holding summary">
      {(data) => (
        <QueryState query={positions} what="position">
          {(rows) => {
            const position = rows.find((row) => row.closed_at == null) ?? rows.at(-1);
            const award = data.unvested?.find((item) => item.symbol === symbol);
            return position || award ? (
              <HoldingDetail account={account} symbol={symbol} position={position} award={award} />
            ) : <p className="text-sm text-muted-foreground">No holding for {symbol} in this account.</p>;
          }}
        </QueryState>
      )}
    </QueryState>
  );
}

type SelectedLot = { id: string; trigger: HTMLButtonElement };

function HoldingDetail({ account, symbol, position, award }: {
  account: Account;
  symbol: string;
  position?: Position;
  award?: Unvested;
}) {
  const [showClosed, setShowClosed] = useState(false);
  const [cursors, setCursors] = useState<string[]>([]);
  const [selected, setSelected] = useState<SelectedLot | null>(null);
  const currency = account.currency;
  const cursor = cursors.at(-1);
  const positionId = position?.id;
  const lots = useQuery({
    queryKey: ["position-lots", positionId, showClosed, cursor],
    enabled: positionId != null,
    queryFn: async () => {
      const { data, error } = await api.GET("/positions/{position_id}/lots", {
        params: { path: { position_id: positionId! }, query: { cursor, show_closed: showClosed } },
      });
      if (!data || error) throw new Error(errorDetail(error));
      return data;
    },
  });
  const lotPage = lots.data;
  const holding = lotPage?.position;
  const price = holding?.price ?? (position == null ? award?.price : null);
  const priceDate = holding?.price_as_of ?? (position == null ? award?.price_as_of : null);
  const quote = holding?.kind === "crypto" ? formatCoinPrice(price, { currency }) : formatMoney(price, { currency });
  const openLot = (id: string, trigger: HTMLButtonElement) => setSelected({ id, trigger });

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <nav className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground" aria-label="Breadcrumb">
        <Link className={holdingLinkStyle} to="/holdings">Investments</Link><span aria-hidden="true">/</span>
        <Link className={holdingLinkStyle} to={`/accounts/${account.id}`}>{account.name}</Link><span aria-hidden="true">/</span>
        <span aria-current="page" className="text-foreground">{symbol}</span>
      </nav>
      <PageHeader
        title={<><span className="font-mono">{symbol}</span>{position?.name && <> <span className="text-lg font-medium text-muted-foreground">{position.name}</span></>}</>}
        subtitle={<>{account.name} · entered in Purser{price && priceDate && ` · ${quote} as of ${formatDate(priceDate)}`}</>}
        actions={<Link className={buttonVariants({ variant: "outline" })} to={`/accounts/${account.id}?tab=positions`}>Edit positions</Link>}
      />
      {(holding || !position) && (
        <section aria-label={`${symbol} totals`} className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <StatTile className={holdingTile} label="Shares" value={fmtQuantity(holding?.quantity ?? "0")} />
          <StatTile className={holdingTile} label="Value" value={formatMoney(holding ? holding.market_value : "0", { currency })} />
          <StatTile className={holdingTile} label="Cost basis" value={formatMoney(holding ? holding.cost_basis : "0", { currency })} />
          <StatTile className={holdingTile} label="Unrealized gain" value={
            <GainText amount={holding?.unrealized_gain ?? null} pct={holding?.gain_pct ?? null} currency={currency} showPercentOnPhone />
          } />
        </section>
      )}

      <Card role="region" aria-label="Lots">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="mb-0">Lots</CardTitle>
            {(lotPage || !position) && (
              <p className={muted}>
                {lotPage?.summary.open_lots ?? 0} open {lotPage?.summary.open_lots === 1 ? "lot" : "lots"}, oldest first
                {lotPage?.summary.capture && ` · broker's lot list captured ${formatDate(lotPage.summary.capture.as_of)} (${lotPage.summary.capture.completeness})`}
              </p>
            )}
          </div>
          {position && (
            <label className="inline-flex min-h-9 cursor-pointer items-center gap-2 text-sm">
              <input className="size-4 accent-primary" type="checkbox" checked={showClosed}
                onChange={(event) => { setCursors([]); setShowClosed(event.target.checked); }} />
              Show closed lots
            </label>
          )}
        </div>
        <QueryState query={lots} what="lots">
          {(data) => (
            <>
              <LotsTable page={data} currency={currency} openLot={openLot} />
              {(cursors.length > 0 || data.next_cursor != null) && (
                <div className="mt-3 flex justify-end gap-2">
                  <Button variant="outline" size="sm" disabled={!cursors.length}
                    onClick={() => setCursors((current) => current.slice(0, -1))}>Previous lots</Button>
                  <Button variant="outline" size="sm" disabled={data.next_cursor == null}
                    onClick={() => data.next_cursor != null && setCursors((current) => [...current, data.next_cursor!])}>Next lots</Button>
                </div>
              )}
            </>
          )}
        </QueryState>
        {position && <Realized accountId={account.id} symbol={symbol} currency={currency} />}
      </Card>
      {award && <Vesting accountId={account.id} symbol={symbol} currency={currency} openLot={openLot} />}
      {selected && <LotDrawer selection={selected} accountId={account.id} accountName={account.name}
        symbol={symbol} currency={currency} onClose={() => setSelected(null)} />}
    </div>
  );
}

function LotsTable({ page, currency, openLot }: {
  page: LotPage;
  currency: string;
  openLot: (id: string, trigger: HTMLButtonElement) => void;
}) {
  const money = (value: string | null) => formatMoney(value, { currency });
  const { position, summary, lots, unallocated_value } = page;
  return (
    <Table aria-label="Lots" scrollLabel="Scroll lots" className="whitespace-nowrap [&_td]:px-2 [&_th]:px-2">
      <thead>
        <tr>
          <Th scope="col">Acquired</Th><Th scope="col">Source</Th>
          <Th scope="col" className={numeric}>Shares</Th><Th scope="col" className={numeric}>Cost / share</Th>
          <Th scope="col" className={numeric}>Cost basis</Th><Th scope="col" className={numeric}>Value</Th>
          <Th scope="col" className={numeric}>Gain</Th><Th scope="col">Term</Th>
        </tr>
      </thead>
      <tbody>
        {lots.map((lot) => (
          <tr key={lot.id} className="align-top hover:bg-muted/50">
            <Th scope="row" className="text-foreground">
              <button type="button" className={holdingLinkStyle} onClick={(event) => openLot(lot.id, event.currentTarget)}>
                {formatDate(lot.acquired_on)}
              </button>
            </Th>
            <Td className="max-sm:whitespace-normal">
              {lotSource(lot.acquisition)}{lot.plan && <div className={muted}>{lot.plan}</div>}
            </Td>
            <Td className={numeric}>
              {fmtQuantity(lot.remaining)}
              {lot.opened_quantity != null && fmtQuantity(lot.opened_quantity) !== fmtQuantity(lot.remaining) && (
                <div className={cn(muted, "max-sm:whitespace-normal")}>of {fmtQuantity(lot.opened_quantity)} acquired</div>
              )}
            </Td>
            <Td className={numeric}>{position.kind === "crypto" ? formatCoinPrice(lot.current_basis_per_share, { currency }) : money(lot.current_basis_per_share)}</Td>
            <Td className={numeric}>{money(lot.remaining_basis)}</Td>
            <Td className={numeric}>{money(lot.market_value)}</Td>
            <Td className={numeric}><GainText amount={lot.unrealized_gain} pct={null} currency={currency} /></Td>
            <Td><LotTerm term={lot.term} longOn={lot.long_on} /></Td>
          </tr>
        ))}
        {moneySign(summary.unallocated_quantity) > 0 && (
          <tr className="text-muted-foreground">
            <Th scope="row" colSpan={2}>Not in a lot</Th>
            <Td className={numeric}>{fmtQuantity(summary.unallocated_quantity)}</Td>
            <Td className={numeric}>—</Td><Td className={numeric}>—</Td>
            <Td className={numeric}>{money(unallocated_value)}</Td>
            <Td className={numeric}>—</Td><Td />
          </tr>
        )}
      </tbody>
      <tfoot className="font-semibold">
        <tr>
          <Th scope="row" colSpan={2} className="text-foreground">Total</Th>
          <Td className={numeric}>{fmtQuantity(position.quantity)}</Td><Td />
          <Td className={numeric}>{money(position.cost_basis)}</Td><Td className={numeric}>{money(position.market_value)}</Td>
          <Td className={numeric}><GainText amount={position.unrealized_gain} pct={null} currency={currency} /></Td><Td />
        </tr>
      </tfoot>
    </Table>
  );
}

function Realized({ accountId, symbol, currency }: { accountId: string; symbol: string; currency: string }) {
  const today = useSettledToday();
  const year = today ? Number(today.slice(0, 4)) : null;
  const gains = useQuery({
    queryKey: ["realized-gains", accountId, symbol, year],
    enabled: year != null,
    queryFn: async () => {
      const { data, error } = await api.GET("/accounts/{account_id}/realized-gains", {
        params: { path: { account_id: accountId }, query: { year: year!, symbol } },
      });
      if (!data || error) throw new Error(errorDetail(error));
      return data;
    },
  });
  const amount = (term: SaleGain) => (
    <><GainText amount={term.gain} pct={null} currency={currency} />{term.gain != null && term.incomplete && " (partial)"}</>
  );
  return (
    <QueryState query={gains} what="realized gains">
      {(data) => data.sales > 0 && (
        <p className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-sm">
          <strong className="font-semibold">Realized in {data.year}</strong>
          <span>Long-term {amount(data.long_sales)}</span>
          <span>Short-term {amount(data.short_sales)}</span>
          <span className="text-muted-foreground">
            From {data.sales} {data.sales === 1 ? "sale" : "sales"}
            {data.sales === 1 && data.last_sale_on && ` (${formatDate(data.last_sale_on)})`}
          </span>
        </p>
      )}
    </QueryState>
  );
}
