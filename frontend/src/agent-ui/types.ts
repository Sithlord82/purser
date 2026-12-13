import type { components } from "../api/schema";

export type AgentMode = components["schemas"]["Mode"];
export type Anchor = components["schemas"]["Anchor"];
export type Filters = Record<string, string | boolean | number | string[]>;

export type PickableElement = HTMLElement | SVGElement;

export type PickedItem = {
  anchor: Anchor;
  label: string;
  element?: PickableElement | null;
  /** A pick can show a due date before its immutable schedule slot is read. */
  resolve?: () => Promise<Anchor>;
  identity?: string;
};

export function pickKey(item: PickedItem): string {
  return item.identity ?? JSON.stringify(item.anchor);
}

export type AgentCompose = {
  mode: AgentMode;
  items: PickedItem[];
};

export type OpenPopover = (items: PickedItem[], mode?: AgentMode, text?: string, returnTo?: HTMLElement | null) => void;

export const MAX_ANCHORS = 20;
export const MAX_REQUEST_TEXT = 4000;

export type AgentSettings = {
  enabled: boolean;
  customName: string;
  icon: string | null;
  expireDays: number;
};

export type PageView = { route: string; title: string; filters: Filters };

export type SendRequest = {
  mode: AgentMode;
  text: string;
  anchors: Anchor[];
  view: Omit<PageView, "title">;
};
