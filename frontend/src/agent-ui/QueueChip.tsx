import { useRef, useState, type ReactNode } from "react";
import { Inbox } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "../components/Popover";
import { Button, ErrorText } from "../components/ui";

export function QueueChip({
  count,
  name,
  expireDays,
  onClear,
  onConnect,
}: {
  count: number;
  name: string;
  expireDays: number;
  onClear: () => Promise<void>;
  onConnect: (anchor: HTMLElement | null) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState<string>();
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setConfirm(false);
      setError(undefined);
    }
  };
  const clear = async () => {
    setClearing(true);
    setError(undefined);
    try {
      await onClear();
      changeOpen(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not clear the queue.");
    } finally {
      setClearing(false);
    }
  };

  if (count === 0) return null;
  const items = `${count} item${count === 1 ? "" : "s"}`;
  let actions: ReactNode;
  if (confirm) {
    actions = (
      <>
        <Button type="button" size="sm" variant="outline" onClick={() => setConfirm(false)} disabled={clearing}>Cancel</Button>
        <Button type="button" size="sm" variant="destructive" onClick={() => void clear()} disabled={clearing}>
          {clearing ? "Clearing…" : `Clear ${items}`}
        </Button>
      </>
    );
  } else {
    actions = (
      <>
        <Button type="button" size="sm" variant="outline" onClick={() => { changeOpen(false); onConnect(trigger.current); }}>
          Show the connect steps
        </Button>
        <Button type="button" size="sm" variant="ghost" className="text-destructive" onClick={() => setConfirm(true)}>
          Clear queue
        </Button>
      </>
    );
  }

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <button
          ref={trigger}
          type="button"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-warning/25 bg-warning-soft px-2.5 py-1 text-xs font-semibold text-warning focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warning"
        >
          <Inbox size={14} aria-hidden="true" /> {count} queued
        </button>
      </PopoverTrigger>
      <PopoverContent aria-label="Queue" className="w-80 max-w-[calc(100vw-16px)] space-y-2 p-3">
        <p className="font-semibold">{count} waiting for {name}</p>
        <p className="text-xs leading-5 text-muted-foreground">
          Handed to it the next time it connects. Unanswered items expire after {expireDays} {expireDays === 1 ? "day" : "days"}.
        </p>
        {confirm && <p role="status">Clear {items}? They are not sent to your agent.</p>}
        {error && <ErrorText>{error}</ErrorText>}
        <div className="flex flex-wrap justify-end gap-1.5">{actions}</div>
      </PopoverContent>
    </Popover>
  );
}
