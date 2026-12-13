import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AgentText } from "./AgentText";
import { useAgentUi } from "./AgentProvider";
import { latestAnswer, latestEntry, useThread, useThreadChanges, type ThreadEntry } from "./panelClient";

type Completion = { answer: ThreadEntry; count: number };

function isTrackedAnswer(entry: ThreadEntry, afterSeq: number) {
  return entry.kind === "answer" && entry.mode === "change" && entry.seq > afterSeq;
}

export function ChangeRequestStatus({ id, afterSeq, name, resultTarget, untrack }: {
  id: string;
  afterSeq: number;
  name: string;
  resultTarget: HTMLDivElement | null;
  untrack: (id: string) => void;
}) {
  const ui = useAgentUi();
  const thread = useThread(id).data;
  const answer = latestAnswer(thread);
  const person = latestEntry(thread, (entry) =>
    (entry.kind === "question" || entry.kind === "reply") &&
    (!thread?.claimed_at || Date.parse(entry.at) <= Date.parse(thread.claimed_at)),
  );
  const working = thread?.status === "claimed" && thread.mode === "change" && (person?.seq ?? 0) >= afterSeq;
  const changes = useThreadChanges(id, working || !!answer, answer?.id).data;
  const [completions, setCompletions] = useState<Completion[]>([]);
  const dismissed = useRef(new Set<string>());
  useEffect(() => {
    if (!changes || !thread) return;
    setCompletions((current) => {
      const known = new Set(current.map((completion) => completion.answer.id));
      const newAnswers = thread.entries.filter((entry) =>
        isTrackedAnswer(entry, afterSeq) &&
        !known.has(entry.id) && !dismissed.current.has(entry.id),
      );
      if (!newAnswers.length) return current;
      return [...current, ...newAnswers.map((entry) => ({
        answer: entry,
        count: changes.reported.filter((item) => item.answer_id === entry.id).length,
      }))];
    });
  }, [afterSeq, changes, thread]);

  const changed = changes && "active_record_count" in changes ? changes.active_record_count : undefined;
  const dismiss = (answerId: string) => {
    dismissed.current.add(answerId);
    setCompletions((current) => current.filter((completion) => completion.answer.id !== answerId));
    if (thread?.status === "answered" && !thread.entries.some(
      (entry) => isTrackedAnswer(entry, afterSeq) && !dismissed.current.has(entry.id),
    )) untrack(id);
  };
  return (
    <>
      {working && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-md border border-agent-border bg-agent-soft px-3 py-2 text-sm text-agent" role="status">
          <span className="min-w-0 break-words">Working on your request: <strong>{person?.text?.split("\n", 1)[0]}</strong></span>
          {changed !== undefined && <span>{changed} {changed === 1 ? "row" : "rows"} changed so far</span>}
          <button type="button" className="font-medium underline" onClick={() => ui?.openPanel(id)}>Show in panel</button>
        </div>
      )}
      {resultTarget && completions.map((completion) => createPortal(
        <section aria-label="Request done" className="pointer-events-auto rounded-xl border border-border bg-card p-4 text-sm shadow-lg">
          <div className="flex items-start justify-between gap-2">
            <h2 className="font-semibold">Request done · {completion.count} changed</h2>
            <button type="button" aria-label="Dismiss request result" onClick={() => dismiss(completion.answer.id)} className="rounded p-0.5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
              <X size={16} aria-hidden="true" />
            </button>
          </div>
          {completion.answer.outcome === "could_not" && <p className="mt-1 text-muted-foreground">{name} could not finish this.</p>}
          {completion.answer.text && <div className="mt-2"><AgentText text={completion.answer.text} /></div>}
          <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 font-medium text-agent">
            <button type="button" className="hover:underline" onClick={() => ui?.openPanel(id, "changes")}>Show what changed</button>
            <button type="button" className="hover:underline" onClick={() => ui?.openPanel(id)}>Open in panel</button>
            <button type="button" className="hover:underline" onClick={() => ui?.openPanel(id, "reply")}>Ask a follow-up</button>
          </div>
        </section>, resultTarget, completion.answer.id,
      ))}
    </>
  );
}
