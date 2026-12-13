import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useAgentUi } from "./AgentProvider";

const GLOW_MS = 4_000;
const STEADY_MS = 10_000;

export function useLiveHighlight<Values extends Record<string, string | null | undefined>>(
  type: string,
  id: string | undefined,
  values: Values,
  element: RefObject<HTMLElement | null>,
) {
  const register = useAgentUi()?.registerHighlightRow;
  const displayed = useRef({ values, key: JSON.stringify(values) });
  const [highlight, setHighlight] = useState<{
    previous: Values;
    refreshed: Values;
    refreshedKey: string;
    agent: boolean;
    steady: boolean;
    sequence: number;
  } | null>(null);

  useLayoutEffect(() => {
    displayed.current = { values, key: JSON.stringify(values) };
  }, [values]);

  useLayoutEffect(() => {
    setHighlight(null);
    if (!register || !id) return;
    return register({
      type,
      id,
      element: () => element.current,
      valueKey: () => displayed.current.key,
      clear: () => setHighlight(null),
      capture: () => {
        const before = displayed.current;
        return (named, agent, compare) => {
          const after = displayed.current;
          if (!named && (!compare || before.key === after.key)) return;
          const steady = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
          setHighlight((current) => !named && current?.refreshedKey === after.key ? current : {
            previous: compare ? before.values : after.values,
            refreshed: after.values,
            refreshedKey: after.key,
            agent,
            steady,
            sequence: (current?.sequence ?? 0) + 1,
          });
        };
      },
    });
  }, [element, id, register, type]);

  useLayoutEffect(() => {
    if (!highlight) return;
    const clear = () => setHighlight((current) => current === highlight ? null : current);
    const timeout = window.setTimeout(clear, highlight.steady ? STEADY_MS : GLOW_MS);
    if (highlight.steady) window.addEventListener("scroll", clear, { capture: true, passive: true });
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener("scroll", clear, true);
    };
  }, [highlight]);

  if (!highlight) return null;
  return {
    previous: (field: keyof Values) => highlight.refreshed[field] === values[field] &&
      highlight.previous[field] !== values[field] ? highlight.previous[field] : undefined,
    agent: highlight.agent,
    props: {
      "data-agent-live": highlight.steady ? "steady" : highlight.sequence % 2 ? "fade" : "fade-again",
    },
  };
}
