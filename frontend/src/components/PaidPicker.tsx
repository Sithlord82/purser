/** Posted rows on the account within ten days of a scheduled date — the
 * candidates "Mark paid" (the register) and "Pick the right one" (a review
 * card, #705) can settle the expectation against (#236). */

import { useQuery } from "@tanstack/react-query";
import { api, errorDetail } from "../lib/api";
import { addDays, formatDate } from "../lib/dates";
import { formatMoney } from "../lib/money";
import { cn } from "../lib/utils";
import { QueryState } from "./QueryState";
import { Button } from "./ui";

export default function PaidPicker({
  accountPath,
  currency,
  around,
  transferId,
  onPick,
  onCancel,
}: {
  accountPath: string;
  currency?: string | null;
  around: string;
  transferId?: string;
  onPick: (postedId: string) => void;
  onCancel: () => void;
}) {
  const candidates = useQuery({
    queryKey: ["paid-candidates", accountPath, around, transferId],
    queryFn: async () => {
      if (transferId) {
        const { data, error } = await api.GET("/expected/{transaction_id}/candidates", {
          params: { path: { transaction_id: transferId } },
        });
        if (error) throw new Error(errorDetail(error));
        return (data?.rows ?? []).map((row) => ({ ...row, id: row.transaction_id }));
      }
      const { data, error } = await api.GET("/transactions", {
        params: {
          query: {
            account: accountPath,
            status: ["posted", "pending"],
            start: addDays(around, -10),
            end: addDays(around, 10),
            limit: 25,
          },
        },
      });
      if (error) throw new Error(errorDetail(error));
      // A trade's cash moves only with its trade (#390, decision 103): it
      // never settles a bill, so it is never offered here.
      return (data?.items ?? []).filter(
        (c) => !c.schedule_id && !c.securities_trade && !c.value_change && !c.starting_balance,
      );
    },
  });
  return (
    <div className={cn(
      "rounded-md border border-border p-2 text-sm",
      transferId && "sticky left-4 w-[calc(100cqw-2rem)] sm:left-6 sm:w-[calc(100cqw-7.5rem)]",
    )}>
      <p className="mb-1 text-muted-foreground">
        {transferId ? "Which bank transfer matches this transaction?" : "Which bank row paid this? (±10 days)"}
      </p>
      <QueryState
        query={candidates}
        what="nearby transactions"
        empty={transferId ? "No matching bank transfers near that date." : "No posted rows near that date."}
      >
        {(rows) => (
          <div className="flex flex-col gap-1">
            {rows.map((c) => (
              <button
                key={c.id}
                className={cn(
                  "items-center rounded px-2 py-1 text-left hover:bg-muted",
                  transferId
                    ? "grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 @md:grid-cols-[7rem_minmax(0,1fr)_auto]"
                    : "flex gap-3",
                )}
                onClick={() => onPick(c.id)}
              >
                <span className={cn("whitespace-nowrap", transferId ? "col-span-2 @md:col-span-1" : "w-28")}>
                  {formatDate(c.date)}
                </span>
                <span className={transferId ? "min-w-0" : "grow truncate"}>{c.payee ?? c.description ?? "—"}</span>
                <span className="whitespace-nowrap">{formatMoney(c.amount, { currency })}</span>
              </button>
            ))}
          </div>
        )}
      </QueryState>
      <Button size="sm" variant="ghost" className="mt-2" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}
