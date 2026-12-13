import { AgentGroup } from "./AgentGroup";
import type { AgentSummary } from "./AgentProvider";
import { QueueChip } from "./QueueChip";
import type { AgentMode } from "./types";

export function AgentBar({
  summary,
  expireDays,
  publicUrl,
  isAdmin,
  pickMode,
  onPick,
  onPage,
  onPanel,
  onConnect,
  onClear,
}: {
  summary: AgentSummary;
  expireDays: number;
  publicUrl: string;
  isAdmin: boolean;
  pickMode: AgentMode | null;
  onPick: (mode: AgentMode) => void;
  onPage: (anchor: HTMLElement) => void;
  onPanel: () => void;
  onConnect: (anchor: HTMLElement | null) => void;
  onClear: () => Promise<void>;
}) {
  return (
    <div className="mb-4 flex min-w-0 flex-wrap items-center gap-2">
      <AgentGroup
        agent={summary.agent}
        activity={summary}
        expireDays={expireDays}
        pickMode={pickMode}
        onAgent={(event) => {
          if (summary.agent.state === "never") onConnect(event.currentTarget);
          else onPanel();
        }}
        onPick={onPick}
        onPage={(event) => onPage(event.currentTarget)}
        connection={{ publicUrl, isAdmin }}
      />
      <QueueChip
        count={summary.queued}
        name={summary.agent.name}
        expireDays={expireDays}
        onClear={onClear}
        onConnect={onConnect}
      />
    </div>
  );
}
