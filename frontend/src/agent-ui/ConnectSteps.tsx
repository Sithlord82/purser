import { useId, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Popover, PopoverAnchor, PopoverContent, PopoverClose } from "../components/Popover";
import { Segmented, type SegmentedOption } from "../components/Segmented";
import { Button, buttonVariants, ErrorText } from "../components/ui";
import { cn } from "../lib/utils";
import { CopyButton } from "../pages/wizard/CopyButton";
import { AGENT_SKILL_DOCS, ASK_ADMIN_FOR_TOKEN, connectInstructions } from "./connectInstructions";

type ConnectTab = "instructions" | "skill";
const tabs: SegmentedOption<ConnectTab>[] = [
  { value: "instructions", label: "Instructions" },
  { value: "skill", label: "Skill" },
];

const stepClass = "flex size-5 shrink-0 items-center justify-center rounded-full bg-agent-soft text-xs font-semibold text-agent";

export function ConnectSteps({
  anchor,
  connected,
  enabled,
  isAdmin,
  publicUrl,
  onClose,
  onDisable,
}: {
  anchor: HTMLElement;
  connected: boolean;
  enabled: boolean;
  isAdmin: boolean;
  publicUrl: string;
  onClose: () => void;
  onDisable: () => Promise<void>;
}) {
  const [tab, setTab] = useState<ConnectTab>("instructions");
  const [confirm, setConfirm] = useState(false);
  const [disabling, setDisabling] = useState(false);
  const [error, setError] = useState<string>();
  const heading = useId();
  const position = useMemo(() => ({ current: { contextElement: anchor, getBoundingClientRect: () => anchor.getBoundingClientRect() } }), [anchor]);
  const { instructions } = connectInstructions(publicUrl);

  const disable = async () => {
    setDisabling(true);
    setError(undefined);
    try {
      await onDisable();
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not hide the agent tools.");
    } finally {
      setDisabling(false);
    }
  };

  return (
    <Popover open onOpenChange={(open) => { if (!open) onClose(); }}>
      <PopoverAnchor virtualRef={position} />
      <PopoverContent
        aria-labelledby={heading}
        align="start"
        className="max-h-[var(--radix-popover-content-available-height)] w-[32rem] max-w-[calc(100vw-16px)] space-y-3 overflow-y-auto border-agent-border p-4 shadow-xl"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (document.activeElement === document.body) anchor.focus();
        }}
      >
        <div>
          <h2 id={heading} className="text-base font-semibold">Connect your AI agent</h2>
          <p className="mt-1 text-xs text-muted-foreground">Connect the agent you already use to answer your questions and requests here.</p>
        </div>
        <ol className="space-y-3 text-sm">
          <li className="flex gap-2">
            <span className={stepClass} aria-hidden="true">1</span>
            <div className="min-w-0 space-y-1">
              <h3 className="font-semibold">Give your agent access</h3>
              <p className="text-xs text-muted-foreground">A token decides what it can read and change.</p>
              {isAdmin ? (
                <Link
                  to="/settings/agents"
                  className={buttonVariants({ size: "sm", variant: "outline" })}
                  onClick={onClose}
                >
                  Create a token…
                </Link>
              ) : <p className="text-xs text-muted-foreground">{ASK_ADMIN_FOR_TOKEN}</p>}
            </div>
          </li>
          <li className="flex gap-2">
            <span className={stepClass} aria-hidden="true">2</span>
            <div className="min-w-0 flex-1 space-y-2">
              <h3 className="font-semibold">Tell your agent how to connect to the Purser UI</h3>
              <Segmented label="Connect instructions" options={tabs} value={tab} onChange={setTab} className="w-fit rounded-md" />
              {tab === "instructions" ? (
                <>
                  <pre className="whitespace-pre-wrap break-words rounded-md bg-muted px-3 py-2 text-xs leading-5">{instructions}</pre>
                  <CopyButton text={instructions} label="Copy instructions" />
                </>
              ) : (
                <p className="text-xs leading-5 text-muted-foreground">
                  Agents that read skills over MCP get <code>purser-ui</code> from Purser automatically. Others can{" "}
                  <a
                    className="font-medium text-primary underline"
                    href={AGENT_SKILL_DOCS}
                    target="_blank"
                    rel="noreferrer"
                  >
                    install it from the docs
                  </a>.
                </p>
              )}
            </div>
          </li>
          <li className="flex items-center gap-2">
            <span className={stepClass} aria-hidden="true">3</span>
            <p role="status" className={cn(
              "flex min-w-0 flex-1 items-center gap-2 rounded-md bg-muted px-3 py-2 text-xs",
              connected ? "text-success" : "text-muted-foreground",
            )}>
              <span aria-hidden="true" className={cn("size-2 rounded-full", connected ? "bg-success" : "bg-warning")} />
              {connected ? "Connected" : "Waiting for your agent…"}
            </p>
          </li>
        </ol>
        {error && <ErrorText>{error}</ErrorText>}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
          {confirm && (
            <p role="status" className="basis-full text-xs text-muted-foreground">
              Hide the agent tools for everyone? You can turn them back on in Settings.
            </p>
          )}
          {isAdmin && enabled && (confirm ? (
            <>
              <Button type="button" size="sm" variant="outline" onClick={() => setConfirm(false)} disabled={disabling}>Cancel</Button>
              <Button type="button" size="sm" variant="destructive" onClick={() => void disable()} disabled={disabling}>Hide agent tools</Button>
            </>
          ) : (
            <Button type="button" size="sm" variant="outline" onClick={() => setConfirm(true)}>Not now</Button>
          ))}
          {(!isAdmin || !enabled) && <PopoverClose asChild><Button type="button" size="sm" variant="outline">Close</Button></PopoverClose>}
        </div>
      </PopoverContent>
    </Popover>
  );
}
