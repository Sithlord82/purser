import { useAgentUi } from "./AgentProvider";

export function AgentLiveTag() {
  const name = useAgentUi()?.summary?.agent.name;
  return name ? <span className="inline-block max-w-full rounded-full bg-agent px-1.5 py-0.5 text-xs font-medium break-words text-agent-foreground">{name}</span> : null;
}

export function PreviousValue({ previous, current }: { previous: string | null | undefined; current: string | null | undefined }) {
  return previous === undefined || previous === current ? null : (
    <del className="block text-xs font-normal text-muted-foreground">{previous || "—"}</del>
  );
}
