import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from "react";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, WandSparkles, X } from "lucide-react";
import { Segmented } from "../components/Segmented";
import { Button, ErrorText } from "../components/ui";
import { useFormatTimestamp } from "../lib/clock";
import { relativeTime } from "../lib/relativeTime";
import { AgentChip, AnchorChips, anchorItem, referenceLabel } from "./AgentChip";
import { AgentIcon, type AgentPresence } from "./AgentGroup";
import { AgentText } from "./AgentText";
import { useAgentUi } from "./AgentProvider";
import {
  getThreads, latestAnswer, latestEntry, markSeen, reply, resend, THREAD_PAGE_SIZE, threadListKey, useThread, useThreadChanges,
  type Thread, type ThreadEntry, type ThreadItem,
} from "./panelClient";
import { ShowWhatChanged } from "./ShowWhatChanged";
import { MAX_REQUEST_TEXT, type AgentMode } from "./types";

export type PanelView = "changes" | "reply";
export type PanelSelection = { threadId?: string; view?: PanelView };
export type TrackChange = (id: string, afterSeq?: number) => void;

const statuses = {
  queued: "Queued",
  claimed: "Working",
  answered: "Answered",
  expired: "Expired",
  cleared: "Cleared",
};
const modes = [
  { value: "question", label: "Ask" },
  { value: "change", label: "Have it change something" },
] as const;

const actionStyle = "rounded text-left text-sm font-medium text-agent hover:underline focus-visible:ring-2 focus-visible:ring-agent";

function ThreadList({ select }: { select: (id: string) => void }) {
  const timestamp = useFormatTimestamp();
  const query = useInfiniteQuery({
    queryKey: threadListKey,
    initialPageParam: null as ThreadItem | null,
    queryFn: ({ pageParam, signal }) => getThreads(pageParam, signal),
    getNextPageParam: (last) => last.length === THREAD_PAGE_SIZE ? last.at(-1) : undefined,
  });
  if (query.isPending) return <p role="status">Loading threads…</p>;
  if (!query.data) return <ErrorText>{query.error?.message ?? "Could not load threads."}</ErrorText>;
  const items = [...new Map(query.data.pages.flat().map((item) => [item.id, item])).values()];
  return (
    <>
      <h3 className="mb-2 font-semibold">Recent threads</h3>
      {items.length === 0 && <p className="text-muted-foreground">No agent requests yet.</p>}
      <ul className="divide-y divide-border">
        {items.map((item) => (
          <li key={item.id}>
            <button type="button" className="block w-full rounded-md px-2 py-3 text-left hover:bg-agent-soft focus-visible:ring-2 focus-visible:ring-agent" onClick={() => select(item.id)}>
              <span className="block break-words font-medium">{item.text_preview ?? "Message unavailable"}</span>
              <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                {statuses[item.status]} · {item.mode === "question" ? "Ask" : "Change request"} · {timestamp(item.created_at)}
                {item.status === "answered" && "seen_at" in item && item.seen_at === null && (
                  <span className="rounded bg-agent-soft px-1.5 font-semibold text-agent">New answer</span>
                )}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {query.isFetchNextPageError && <ErrorText>{query.error.message}</ErrorText>}
      {query.hasNextPage && <Button variant="outline" size="sm" disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>
        {query.isFetchingNextPage ? "Loading…" : "Show older threads"}
      </Button>}
    </>
  );
}

function FollowUp({ thread, focus, trackChange }: { thread: Thread; focus: boolean; trackChange: TrackChange }) {
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<AgentMode | null>(null);
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const selectedMode = mode ?? latestEntry(thread, (entry) => entry.kind === "question" || entry.kind === "reply")?.mode ?? thread.mode;
  const submit = useMutation({
    mutationFn: () => reply(thread.id, { text, mode: selectedMode }),
    onSuccess: async (updated) => {
      setText("");
      setMode(null);
      await queryClient.invalidateQueries({ queryKey: ["agent-requests"] });
      if (selectedMode === "change") trackChange(thread.id, updated.entries.at(-1)?.seq);
    },
  });
  useEffect(() => { if (focus) input.current?.focus(); }, [focus]);

  const send = (event: FormEvent) => {
    event.preventDefault();
    if (text.trim() && !submit.isPending) submit.mutate();
  };
  return (
    <form onSubmit={send} className="shrink-0 space-y-2 border-t border-border bg-card p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <Segmented label="Follow-up mode" options={[...modes]} value={selectedMode} onChange={setMode} className="w-fit max-w-full" />
      <div className="flex items-end gap-2">
        <textarea
          ref={input}
          aria-label="Ask a follow-up"
          placeholder="Ask a follow-up…"
          value={text}
          maxLength={MAX_REQUEST_TEXT}
          rows={2}
          disabled={submit.isPending}
          onChange={(event) => setText(event.target.value)}
          className="min-w-0 flex-1 resize-y rounded-md border border-border bg-background p-2 text-sm focus-visible:ring-2 focus-visible:ring-agent"
        />
        <Button type="submit" disabled={!text.trim() || submit.isPending} size="sm">{submit.isPending ? "Sending…" : "Send"}</Button>
      </div>
      {submit.isError && <ErrorText>{submit.error.message}</ErrorText>}
    </form>
  );
}

function PersonMessage({ entry, anchors }: { entry: ThreadEntry; anchors: Thread["anchors"] }) {
  const timestamp = useFormatTimestamp();
  return (
    <article className="ml-4 space-y-2 rounded-xl rounded-br-sm bg-muted p-3 break-words" aria-label="Person message">
      <AnchorChips anchors={anchors} />
      <p className="whitespace-pre-wrap">{entry.text ?? "Message unavailable"}</p>
      <p className="text-xs text-muted-foreground">
        {entry.author_name ?? "Purser user"} · {entry.mode === "change" ? "Change request" : "Ask"} · {timestamp(entry.at)}
      </p>
    </article>
  );
}

function Answer({ entry, thread, agent, count }: { entry: ThreadEntry; thread: Thread; agent: AgentPresence; count: number | undefined }) {
  const ui = useAgentUi();
  const timestamp = useFormatTimestamp();
  return (
    <article className="space-y-2" aria-label="Agent answer">
      {entry.outcome === "could_not" && <p className="font-medium">{agent.name} could not finish this.</p>}
      {entry.text === null ? <p>Answer unavailable</p> : <AgentText text={entry.text} />}
      {!!entry.refs.length && <div className="flex flex-wrap gap-1.5">{entry.refs.map((ref, index) => (
        <AgentChip key={ref.kind + ref.id + index} target={ref} label={referenceLabel(ref)} />
      ))}</div>}
      <p className="text-xs text-muted-foreground">
        {agent.name} · {timestamp(entry.at)}
        {count === 0 ? " · made no changes" : count === undefined ? "" : " · changed " + count + (count === 1 ? " row" : " rows")}
      </p>
      {entry.suggested_change && !!thread.anchors.length && (
        <div className="mt-3 border-t border-dashed border-border pt-2">
          <button
            type="button"
            className="inline-flex max-w-full items-start gap-2 rounded-md border border-agent-border px-2.5 py-1.5 text-left font-medium break-words text-agent hover:bg-agent-soft focus-visible:ring-2 focus-visible:ring-agent"
            onClick={(event) => ui?.openPopover(thread.anchors.map(anchorItem), "change", entry.suggested_change!, event.currentTarget)}
          >
            <WandSparkles size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>Have {agent.name} {entry.suggested_change}</span>
          </button>
        </div>
      )}
    </article>
  );
}

function ThreadView({
  id, selection, agent, trackChange, open, body,
}: {
  id: string;
  selection: PanelSelection;
  agent: AgentPresence;
  trackChange: TrackChange;
  open: (id: string, view?: PanelView) => void;
  body: RefObject<HTMLDivElement | null>;
}) {
  const { view } = selection;
  const queryClient = useQueryClient();
  const timestamp = useFormatTimestamp();
  const query = useThread(id);
  const thread = query.data;
  const answer = latestAnswer(thread);
  const record = useThreadChanges(id, !!answer, answer?.id);
  const seenIds = useRef(new Set<string>());
  const [showChanges, setShowChanges] = useState(view === "changes");
  const changesRegion = useRef<HTMLDivElement>(null);
  useEffect(() => { if (selection.view === "changes") setShowChanges(true); }, [selection]);
  useEffect(() => {
    if (selection.view === "changes" && showChanges && record.data) changesRegion.current?.scrollIntoView?.({ block: "nearest" });
  }, [record.data, selection, showChanges]);
  useEffect(() => {
    if (view === "reply" && body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [body, view, thread?.id]);
  const seen = useMutation({
    mutationFn: (answerId: string) => markSeen(id, answerId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["agent-requests"] }),
  });
  const answerToSee = thread?.status === "answered" && thread.seen_at === null && answer?.id;
  const mark = seen.mutate;
  useEffect(() => {
    if (!answerToSee || seenIds.current.has(answerToSee)) return;
    seenIds.current.add(answerToSee);
    mark(answerToSee);
  }, [answerToSee, mark]);
  const resent = useMutation({
    mutationFn: () => resend(id),
    onSuccess: async (newThread) => {
      if (newThread.mode === "change") trackChange(newThread.id);
      open(newThread.id);
      await queryClient.invalidateQueries({ queryKey: ["agent-requests"] });
    },
  });

  if (query.isPending) return <p className="p-4" role="status">Loading thread…</p>;
  if (query.isError) return <div className="p-4"><ErrorText>{query.error.message}</ErrorText></div>;
  const current = query.data;
  const closed = current.status === "expired" || current.status === "cleared";
  const total = record.data && (record.data.reported.length || record.data.record.length);
  return (
    <>
      <div ref={body} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {current.entries.map((entry) => {
          if (entry.kind === "question" || entry.kind === "reply") {
            return <PersonMessage key={entry.id} entry={entry} anchors={current.anchors} />;
          }
          if (entry.kind === "answer") {
            const reported = record.data?.reported.filter((change) => change.answer_id === entry.id).length;
            const recorded = record.data && "answer_record_counts" in record.data
              ? record.data.answer_record_counts[entry.id] ?? 0
              : 0;
            const count = reported === undefined ? undefined : reported || recorded;
            return <Answer key={entry.id} entry={entry} thread={current} agent={agent} count={count} />;
          }
          return (
            <p key={entry.id} className="border-l-2 border-border pl-3 text-xs whitespace-pre-wrap break-words text-muted-foreground">
              {entry.text ?? "Activity unavailable"} · {timestamp(entry.at)}
            </p>
          );
        })}
        {current.status === "claimed" && current.claimed_at && !current.entries.some(
          (entry) => entry.kind === "activity" && Date.parse(entry.at) >= Date.parse(current.claimed_at!),
        ) && <p className="border-l-2 border-border pl-3 text-xs text-muted-foreground">Picked up · {timestamp(current.claimed_at)}</p>}
        {seen.isError && <div className="space-y-1"><ErrorText>{seen.error.message}</ErrorText>
          {answerToSee && <button type="button" className={actionStyle} onClick={() => mark(answerToSee)}>Mark answer seen</button>}
        </div>}
        {answer && (answer.mode === "change" || !!total || showChanges) && (
          <div ref={changesRegion} className="space-y-2">
            <button type="button" aria-expanded={showChanges} className={actionStyle} onClick={() => setShowChanges(!showChanges)}>
              {showChanges ? "Hide what changed" : "Show what changed"}
            </button>
            {showChanges && (record.isError ? <ErrorText>{record.error.message}</ErrorText>
              : record.data ? <ShowWhatChanged changes={record.data} name={agent.name} />
              : <p role="status">Loading changes…</p>)}
          </div>
        )}
        {closed && <div className="space-y-2 border-t border-border pt-3">
          <p className="text-muted-foreground">{current.status === "expired" ? "This request expired." : "This request was cleared."}</p>
          <Button size="sm" disabled={resent.isPending} onClick={() => resent.mutate()}>{resent.isPending ? "Resending…" : "Resend"}</Button>
          {resent.isError && <ErrorText>{resent.error.message}</ErrorText>}
        </div>}
      </div>
      {!closed && <FollowUp thread={current} focus={view === "reply"} trackChange={trackChange} />}
    </>
  );
}

export function AgentPanel({
  selection, agent, close, open, trackChange, phone, composerOpen,
}: {
  selection: PanelSelection;
  agent: AgentPresence;
  close: () => void;
  open: (id?: string, view?: PanelView) => void;
  trackChange: TrackChange;
  phone: boolean;
  composerOpen: boolean;
}) {
  const title = useId();
  const dialog = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selection.view !== "reply") closeButton.current?.focus();
  }, []);
  useEffect(() => {
    if (composerOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      } else if (phone && event.key === "Tab" && dialog.current) {
        const controls = [...dialog.current.querySelectorAll<HTMLElement>(
          "button:not(:disabled), textarea:not(:disabled), a[href]",
        )];
        const active = document.activeElement;
        const inside = dialog.current.contains(active);
        const edge = event.shiftKey ? controls[0] : controls.at(-1);
        if (!inside || active === edge) {
          event.preventDefault();
          (event.shiftKey ? controls.at(-1) : controls[0])?.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [close, composerOpen, phone]);

  const lastHeard = relativeTime(agent.lastHeardAt);
  return (
    <aside
      ref={dialog}
      role="dialog"
      aria-modal={phone || undefined}
      aria-labelledby={title}
      className="fixed inset-0 z-40 flex min-h-0 flex-col border-l border-border bg-card shadow-xl md:left-auto md:w-[25rem]"
    >
      <header className="flex items-center gap-2.5 border-b border-border p-3">
        {selection.threadId && (
          <button type="button" aria-label="Back to recent threads" onClick={() => open()} className="rounded p-1.5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
            <ArrowLeft size={18} aria-hidden="true" />
          </button>
        )}
        <AgentIcon iconUrl={agent.iconUrl} state={agent.state} />
        <div className="min-w-0 flex-1 break-words">
          <h2 id={title} className="font-semibold">{agent.name}</h2>
          <p className="text-xs text-muted-foreground">
            {agent.state === "connected" ? "Connected" : lastHeard ? "Last heard from " + lastHeard : "Not connected"}
            {agent.state === "connected" && agent.tokenName ? " · token “" + agent.tokenName + "”" : ""}
          </p>
        </div>
        <button ref={closeButton} type="button" aria-label="Close agent panel" onClick={close} className="rounded p-1.5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
          <X size={19} aria-hidden="true" />
        </button>
      </header>
      {selection.threadId
        ? <ThreadView key={selection.threadId} id={selection.threadId} selection={selection} agent={agent} trackChange={trackChange} open={open} body={body} />
        : <div className="min-h-0 flex-1 overflow-y-auto p-4"><ThreadList select={open} /></div>}
    </aside>
  );
}
