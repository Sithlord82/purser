import { Bot, MessageSquare, WandSparkles } from "lucide-react";
import { useEffect, useId, useRef, useState, type FocusEvent, type MouseEvent } from "react";
import { Link } from "react-router-dom";
import { Hint } from "../components/Tooltip";
import { relativeTime } from "../lib/relativeTime";
import { cn } from "../lib/utils";
import { CopyButton } from "../pages/wizard/CopyButton";
import { AGENT_SKILL_DOCS, ASK_ADMIN_FOR_TOKEN, connectInstructions } from "./connectInstructions";
import type { AgentMode } from "./types";

export type AgentPresence = {
  state: "connected" | "disconnected" | "never";
  name: string;
  iconUrl?: string | null;
  lastHeardAt?: string | null;
  tokenName?: string | null;
};

export type AgentActivity = { claimed: number; answeredUnseen: number };
export const QUICK_CONNECT = "Give your agent a Purser token, then copy the instructions in Connect your AI agent.";

export function AgentIcon({
  iconUrl,
  state,
  badge = 0,
  working = false,
  small = false,
}: {
  iconUrl?: string | null;
  state?: AgentPresence["state"];
  badge?: number;
  working?: boolean;
  small?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative inline-grid shrink-0 place-items-center rounded-lg bg-agent-tile text-agent-glyph",
        small ? "size-6" : "size-8",
        state === "never" && "bg-muted text-muted-foreground",
        working && "agent-working",
      )}
    >
      {iconUrl ? (
        <span
          className={cn("bg-current [mask-position:center] [mask-repeat:no-repeat] [mask-size:contain]", small ? "size-4" : "size-5")}
          style={{ maskImage: `url("${iconUrl}")` }}
        />
      ) : <Bot size={small ? 16 : 19} />}
      {badge > 0 ? (
        <span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-agent px-0.5 text-center text-[10px] font-semibold leading-4 text-agent-foreground">
          {badge}
        </span>
      ) : state && state !== "never" && (
        <span className={cn(
          "absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full border-2 border-card",
          state === "connected" ? "bg-success" : "bg-muted-foreground",
        )} />
      )}
    </span>
  );
}

type AgentGroupProps = {
  agent: AgentPresence;
  activity: AgentActivity;
  expireDays: number;
  pickMode?: AgentMode | null;
  onAgent?: (event: MouseEvent<HTMLButtonElement>) => void;
  onPick?: (mode: AgentMode) => void;
  onPage?: (event: MouseEvent<HTMLButtonElement>) => void;
  connection?: { publicUrl: string; isAdmin: boolean };
};

const control = "inline-flex min-h-8 min-w-0 items-center gap-1.5 rounded-md px-2 text-left text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-agent sm:px-2.5 sm:text-[13px]";
const enabled = "hover:bg-agent-border/35";
const disabled = "cursor-not-allowed opacity-55";
const CARD_MIN_WIDTH = 240;
const CARD_MIN_HEIGHT = 160;

export function AgentGroup({
  agent,
  activity,
  expireDays,
  pickMode,
  onAgent,
  onPick,
  onPage,
  connection,
}: AgentGroupProps) {
  const preview = !onAgent;
  const never = agent.state === "never";
  const offline = agent.state === "disconnected";
  const working = activity.claimed > 0;
  const badge = activity.answeredUnseen;
  const status = working
    ? "working"
    : badge > 0 ? `${badge} new answer${badge === 1 ? "" : "s"}` : offline ? "not connected" : "connected";
  const canShowCard = offline && !preview && !!connection;
  const [position, setPosition] = useState<{ left: number; top: number; triggerWidth: number } | null>(null);
  const group = useRef<HTMLDivElement>(null);
  const agentButton = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const pointerInside = useRef(false);
  const touchOpen = useRef(false);
  const touchPress = useRef(false);
  const cardId = useId();
  const cardOpen = canShowCard && position !== null;
  const hint = never && !preview && !cardOpen ? QUICK_CONNECT : null;

  function openCard() {
    if (!canShowCard || position || !group.current || !agentButton.current) return;
    const { left: groupLeft, bottom } = group.current.getBoundingClientRect();
    const left = Math.max(8, groupLeft);
    const triggerWidth = agentButton.current.getBoundingClientRect().right - left;
    // Take the anchor's position once so scrolling and wrapping the bar never move an open card.
    setPosition({ left, top: bottom, triggerWidth });
  }

  function closeCard() {
    touchOpen.current = false;
    setPosition(null);
  }

  function closeIfUnfocused() {
    const focused = document.activeElement;
    if (!pointerInside.current && !touchOpen.current && focused !== agentButton.current && !card.current?.contains(focused)) {
      closeCard();
    }
  }

  function leaveFocus(event: FocusEvent<HTMLElement>) {
    if (event.relatedTarget === agentButton.current || card.current?.contains(event.relatedTarget)) return;
    // The HTTP clipboard fallback briefly moves focus to a textarea and restores it synchronously.
    queueMicrotask(closeIfUnfocused);
  }

  useEffect(() => {
    if (!canShowCard) closeCard();
  }, [canShowCard]);

  useEffect(() => {
    if (!cardOpen || !position) return;
    const dismissAndRestoreFocus = () => {
      if (card.current?.contains(document.activeElement)) agentButton.current?.focus({ preventScroll: true });
      closeCard();
    };
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !group.current?.contains(event.target)) closeCard();
    };
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      dismissAndRestoreFocus();
    };
    const dismissIfClipped = () => {
      // Keep the open card pinned. If the window gets too small, the next open can use the new anchor.
      if (window.innerWidth - position.left - 8 < CARD_MIN_WIDTH ||
          window.innerHeight - position.top - 12 < CARD_MIN_HEIGHT) {
        dismissAndRestoreFocus();
      }
    };
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("keydown", dismissOnEscape);
    window.addEventListener("resize", dismissIfClipped);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("keydown", dismissOnEscape);
      window.removeEventListener("resize", dismissIfClipped);
    };
  }, [cardOpen, position]);

  function activateAgent(event: MouseEvent<HTMLButtonElement>) {
    const tappedAgent = event.detail > 0 && touchPress.current;
    touchPress.current = false;
    if (canShowCard && tappedAgent && !touchOpen.current) {
      touchOpen.current = true;
      openCard();
      return;
    }
    closeCard();
    onAgent?.(event);
  }

  const answerCount = `${badge} new answer${badge === 1 ? "" : "s"}`;
  const agentLabel = never ? "Connect your AI agent"
    : `${agent.name} ${status}${working && badge > 0 ? `, ${answerCount}` : ""}`;
  const tool = (mode: AgentMode, label: string, short: string, TopicIcon: typeof Bot) => (
    <Hint side="bottom" text={hint}>
      <button
        type="button"
        aria-label={label}
        aria-disabled={never || preview || undefined}
        aria-pressed={pickMode === mode}
        tabIndex={preview ? -1 : undefined}
        className={cn(
          control,
          pickMode === mode ? "bg-agent text-agent-foreground" : never ? disabled : !preview && enabled,
        )}
        onClick={() => { if (!never) { closeCard(); onPick?.(mode); } }}
      >
        <TopicIcon className="size-4 shrink-0" aria-hidden="true" />
        <span className="sm:hidden">{short}</span>
        <span className="hidden break-words sm:inline">{label}</span>
      </button>
    </Hint>
  );

  return (
    <div className="min-w-0">
      <div
        ref={group}
        role="group"
        aria-label={preview ? "Preview of the agent group" : `Your AI agent, ${agent.name}`}
        className="flex w-fit max-w-full flex-wrap items-center gap-0.5 rounded-[10px] border border-agent-border bg-agent-soft p-0.5 text-agent"
        onPointerEnter={(event) => {
          if (event.pointerType === "touch") return;
          pointerInside.current = true;
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === "touch") return;
          pointerInside.current = false;
          if (cardOpen) queueMicrotask(closeIfUnfocused);
        }}
      >
        <Hint text={hint} side="bottom">
          <button
            ref={agentButton}
            type="button"
            className={cn(control, "gap-2 py-0.5 pl-0.5", !preview && enabled)}
            aria-label={agentLabel}
            aria-describedby={cardOpen ? `${cardId}-presence` : undefined}
            tabIndex={preview ? -1 : undefined}
            onPointerEnter={(event) => { if (event.pointerType !== "touch") openCard(); }}
            onPointerDown={(event) => { touchPress.current = event.pointerType === "touch"; }}
            onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) openCard(); }}
            onBlur={leaveFocus}
            onClick={activateAgent}
          >
            <AgentIcon iconUrl={agent.iconUrl} state={agent.state} badge={badge} working={working} />
            <span className="break-all font-semibold">{never ? "Connect your AI agent" : agent.name}</span>
            {!never && (
              <span className="rounded-sm bg-agent-border/30 px-1 text-[11px] font-normal">
                {status}
              </span>
            )}
          </button>
        </Hint>
        {cardOpen && connection && (
          <div
            ref={card}
            role="region"
            aria-labelledby={`${cardId}-heading`}
            className="fixed z-40 pt-1"
            style={{
              left: position.left,
              top: position.top,
              width: `max(22rem, ${position.triggerWidth}px)`,
              maxWidth: `calc(100vw - ${position.left + 8}px)`,
            }}
            onBlur={leaveFocus}
          >
            <ConnectionDetails
              id={cardId}
              agent={agent}
              expireDays={expireDays}
              {...connection}
              onClose={closeCard}
              maxHeight={`calc(100dvh - ${position.top + 12}px)`}
            />
          </div>
        )}
        <span aria-hidden="true" className="mx-0.5 hidden h-5 w-px bg-agent-border sm:block" />
        <div className="flex min-w-0 flex-wrap items-center gap-0.5">
          {tool("question", `Ask ${agent.name}`, "Ask", MessageSquare)}
          {tool("change", `Have ${agent.name} change…`, "Change…", WandSparkles)}
          <Hint side="bottom" text={hint}>
            <button
              type="button"
              aria-disabled={never || preview || undefined}
              tabIndex={preview ? -1 : undefined}
              className={cn(control, "font-normal text-muted-foreground", never ? disabled : !preview && enabled)}
              onClick={(event) => { if (!never) { closeCard(); onPage?.(event); } }}
            >
              Ask about this page
            </button>
          </Hint>
        </div>
      </div>
    </div>
  );
}

const cardLink = "rounded underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-background";

function ConnectionDetails({ id, agent, expireDays, publicUrl, isAdmin, onClose, maxHeight }: {
  id: string;
  agent: AgentPresence;
  expireDays: number;
  publicUrl: string;
  isAdmin: boolean;
  onClose: () => void;
  maxHeight: string;
}) {
  const lastHeard = relativeTime(agent.lastHeardAt);
  const { socket, instructions } = connectInstructions(publicUrl);
  return (
    <div className="space-y-2 overflow-y-auto rounded-lg bg-foreground p-3 text-xs leading-5 text-background shadow-lg" style={{ maxHeight }}>
      <p id={`${id}-heading`} className="wrap-anywhere font-semibold">{agent.name} isn’t connected right now.</p>
      <p id={`${id}-presence`} className="wrap-anywhere">
        {lastHeard && <>Last heard from {lastHeard}{agent.tokenName && <>, with the token <strong>{agent.tokenName}</strong></>}. </>}
        What you ask now waits in the queue and goes to your agent when it next connects.
        {" "}Unanswered items expire after {expireDays} {expireDays === 1 ? "day" : "days"}.
      </p>
      <div className="space-y-2 border-t border-background/25 pt-2">
        <p>Socket address <code className="block wrap-anywhere">{socket}</code></p>
        <CopyButton
          text={instructions}
          label="Copy instructions"
          className="h-7 border-background/35 bg-transparent text-xs text-background hover:bg-background/15 hover:text-background focus-visible:ring-background"
          showTextOnFailure
        />
        {isAdmin ? <p><Link className={cardLink} to="/settings/agents" onClick={onClose}>Create a token…</Link></p>
          : <p>{ASK_ADMIN_FOR_TOKEN}</p>}
        <p>Have your agent follow the <a className={cardLink} href={AGENT_SKILL_DOCS} target="_blank" rel="noreferrer"><code>purser-ui</code> skill</a>.</p>
      </div>
    </div>
  );
}
