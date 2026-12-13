import { Slot } from "@radix-ui/react-slot";
import { useCallback, useRef, type ReactElement } from "react";
import type { PickableElement, PickedItem } from "./types";

const pickables = new WeakMap<PickableElement, PickedItem>();
export const PICKABLE = "[data-agent-pickable]";

export function pickedItem(element: PickableElement): PickedItem | undefined {
  return pickables.get(element);
}

/** Keeps the original DOM node (in particular a table row or an SVG bar). */
export function usePickable<Element extends PickableElement>(
  anchor: PickedItem["anchor"] | undefined,
  label: string,
  { resolve, identity }: Pick<PickedItem, "resolve" | "identity"> = {},
) {
  const element = useRef<Element | null>(null);
  const ref = useCallback((node: Element | null) => {
    if (element.current) pickables.delete(element.current);
    element.current = node;
    if (node && anchor) pickables.set(node, { anchor, label, element: node, resolve, identity });
  }, [anchor, label, resolve, identity]);

  return { element, props: { ref, "data-agent-pickable": anchor?.kind } };
}

export function Pickable({
  anchor,
  label,
  resolve,
  identity,
  children,
}: PickedItem & { children: ReactElement }) {
  const { props } = usePickable<HTMLElement>(anchor, label, { resolve, identity });
  return <Slot {...props}>{children}</Slot>;
}
