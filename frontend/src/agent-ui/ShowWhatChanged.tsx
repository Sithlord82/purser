import type { components } from "../api/schema";
import { useFormatTimestamp } from "../lib/clock";
import { AgentChip } from "./AgentChip";
import type { ThreadChanges } from "./panelClient";

type AuditRecord = components["schemas"]["Record"];
type JsonValue = components["schemas"]["JsonValue"];

function fieldName(field: string) {
  const name = field.replaceAll("_", " ");
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function Value({ value }: { value: JsonValue | undefined }) {
  if (value == null || value === "") return <span className="text-muted-foreground">—</span>;
  if (Array.isArray(value)) {
    if (!value.length) return <span className="text-muted-foreground">None</span>;
    return <ul className="space-y-1">{value.map((item, index) => <li key={index}><Value value={item} /></li>)}</ul>;
  }
  if (typeof value === "object") {
    return <dl className="space-y-0.5">
      {Object.entries(value).map(([key, child]) => (
        <div key={key}>
          <dt className="inline font-medium">{fieldName(key)} </dt>
          <dd className="inline"><Value value={child} /></dd>
        </div>
      ))}
    </dl>;
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return <span className="whitespace-pre-wrap">{String(value)}</span>;
}

function Fields({ before, after }: Pick<AuditRecord, "before" | "after">) {
  const keys = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])].filter(
    (key) => JSON.stringify(before?.[key]) !== JSON.stringify(after?.[key]),
  );
  if (!keys.length) return null;
  return (
    <table className="w-full table-fixed text-left text-xs">
      <thead className="text-muted-foreground">
        <tr><th scope="col">Field</th><th scope="col">Before</th><th scope="col">After</th></tr>
      </thead>
      <tbody>{keys.map((key) => (
        <tr key={key} className="align-top">
          <th scope="row" className="py-1 pr-2 font-medium">{fieldName(key)}</th>
          <td className="py-1 pr-2"><Value value={before?.[key]} /></td>
          <td className="py-1"><Value value={after?.[key]} /></td>
        </tr>
      ))}</tbody>
    </table>
  );
}

const undoLabels: Record<string, string> = {
  update_transaction: "Edit the transaction back to its previous values.",
  void_transaction: "Void or restore the transaction from its row.",
  unsplit_transaction: "Open the split and unsplit the transaction.",
  reverse_value_change: "Reverse the value change from its row.",
  reverse_position_event: "Reverse the position event from the holding.",
  save_budget: "Restore the previous targets from the budget.",
};

export function ShowWhatChanged({ changes, name }: { changes: ThreadChanges; name: string }) {
  const timestamp = useFormatTimestamp();
  const unreported = new Set(changes.unreported.map((item) => item.kind + "/" + item.id));
  const total = changes.reported.length || changes.record.length;
  return (
    <section aria-label="Show what changed" className="space-y-4 rounded-lg border border-agent-border bg-background p-3 break-words">
      <p className="text-xs text-muted-foreground">{total ? "Thread total · changed " + total : "Thread total · made no changes"}</p>
      <div>
        <h3 className="font-semibold">What {name} reported</h3>
        {!changes.reported.length && <p className="text-muted-foreground">No changes reported.</p>}
        <ul className="space-y-2">
          {changes.reported.map((item, index) => (
            <li key={item.answer_id + item.kind + item.id + index} className="space-y-1">
              {item.not_found ? (
                <span className="text-xs font-medium text-muted-foreground">{fieldName(item.kind)} · {item.id} · not found</span>
              ) : (
                <AgentChip target={item} label={item.label ?? fieldName(item.kind)} />
              )}
              {item.note && <p className="whitespace-pre-wrap">{item.note}</p>}
            </li>
          ))}
        </ul>
      </div>
      <div>
        <h3 className="font-semibold">Purser’s record</h3>
        <p className="text-muted-foreground">Everything {name} changed while working on this</p>
        {changes.overlap && <p className="text-muted-foreground">{name} worked on other requests at the same time. Some changes here may belong to those requests.</p>}
        {!changes.record.length && <p className="text-muted-foreground">No changes recorded.</p>}
        <ul className="mt-2 divide-y divide-border">
          {changes.record.map((item) => {
            const entity = item.entity_type + "/" + item.entity_id;
            const label = changes.reported.find((entry) => entry.kind + "/" + entry.id === entity)?.label;
            return (
              <li key={item.audit_id} className="space-y-1.5 py-2">
                <p className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium">{label ?? fieldName(item.entity_type)} · {item.action.split(".").at(-1)?.replaceAll("_", " ")}</span>
                  {unreported.has(entity) && <span className="rounded bg-muted px-1.5 text-xs text-muted-foreground">not reported</span>}
                </p>
                {!label && item.entity_id && <p className="text-xs text-muted-foreground">{item.entity_id}</p>}
                <p className="text-xs text-muted-foreground">{timestamp(item.at)}</p>
                <Fields before={item.before} after={item.after} />
                {item.entity_type === "transaction" && item.entity_id && (
                  <AgentChip history target={{ kind: "transaction", id: item.entity_id }} label="Transaction history" />
                )}
                {item.undo && (
                  <p className="text-xs text-muted-foreground">
                    To undo, {undoLabels[item.undo.tool] ? (
                      undoLabels[item.undo.tool][0].toLowerCase() + undoLabels[item.undo.tool].slice(1)
                    ) : <>use <code>{item.undo.tool}</code>.</>}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
