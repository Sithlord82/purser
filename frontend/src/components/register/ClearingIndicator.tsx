import { Check } from "lucide-react";
import type { components } from "../../api/schema";
import { formatDate } from "../../lib/dates";
import { Hint } from "../Tooltip";

export function ClearingIndicator({
  status,
  date,
}: {
  status: components["schemas"]["TransactionOut"]["clearing_status"];
  date: string | null | undefined;
}) {
  if (!status || !date) return null;
  const day = formatDate(date).split(",")[0];
  const text = {
    cleared: `Cleared: the bank posted it on ${day}`,
    pending: `Pending at the bank since ${day}: seen, not posted yet`,
    not_cleared: `Not cleared: in Purser since ${day}, the online sync has not seen it yet`,
  }[status];
  return (
    <Hint focusable announced text={text}>
      <span className="inline-flex h-5 w-5 items-center justify-center rounded-sm" role="img" aria-label={text}>
        {status === "cleared" ? (
          <Check aria-hidden size={16} className="text-success" />
        ) : status === "pending" ? (
          <span aria-hidden className="h-3.5 w-3.5 overflow-hidden rounded-full border border-warning">
            <span className="block h-full w-1/2 bg-warning" />
          </span>
        ) : (
          <span aria-hidden className="h-3.5 w-3.5 rounded-full border border-muted-foreground" />
        )}
      </span>
    </Hint>
  );
}
