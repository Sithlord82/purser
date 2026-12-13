import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pin } from "lucide-react";
import { useAgentUi } from "./AgentProvider";
import { getTransactionPins, transactionPinsKey } from "./panelClient";

export function useTransactionPins(hasTransactions: boolean) {
  const ui = useAgentUi();
  const queryClient = useQueryClient();
  const pins = useQuery({
    queryKey: transactionPinsKey,
    queryFn: ({ signal }) => getTransactionPins(signal),
    enabled: !!ui?.settings?.enabled && hasTransactions,
  }).data;
  useEffect(() => {
    if (!pins?.size) return;
    const next = Math.min(...[...pins.values()].map((pin) => pin.expiresAt ?? Infinity));
    if (Number.isFinite(next)) {
      const timeout = window.setTimeout(() => {
        void queryClient.invalidateQueries({ queryKey: transactionPinsKey });
      }, Math.max(1_000, next - Date.now()));
      return () => window.clearTimeout(timeout);
    }
  }, [pins, queryClient]);
  return pins;
}

export function TransactionPin({ threadId, payee }: { threadId?: string; payee: string }) {
  const ui = useAgentUi();
  if (!threadId || !ui?.settings?.enabled) return null;
  return (
    <button
      type="button"
      aria-label={"Open agent request about " + payee}
      onClick={() => ui.openPanel(threadId)}
      className="mr-1 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-agent text-agent-foreground align-middle focus-visible:ring-2 focus-visible:ring-agent"
    >
      <Pin size={12} aria-hidden="true" />
    </button>
  );
}
