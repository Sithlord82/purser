import { useEffect, useState } from "react";
import type { components } from "../api/schema";

type Entity = { type: string; id: string };
export type Changed = { type: "changed"; entities: Entity[]; token_id?: string; request_ids?: string[]; bulk?: true };
type RequestStatus = components["schemas"]["RequestStatus"];
export type LiveMessage =
  | ({ type: "summary" } & components["schemas"]["Summary"])
  | { type: "request"; id: string; status: RequestStatus }
  | Changed;

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const optionalString = (value: unknown) => value == null || typeof value === "string";
const stringList = (value: unknown) => Array.isArray(value) && value.every((item) => typeof item === "string");
const count = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 0;
const statuses = new Set(["queued", "claimed", "answered", "expired", "cleared"]);

function decode(data: unknown): LiveMessage | null {
  if (typeof data !== "string") return null;
  let message: unknown;
  try {
    message = JSON.parse(data);
  } catch {
    return null;
  }
  if (!object(message)) return null;
  if (message.type === "summary") {
    const agent = message.agent;
    if (count(message.queued) && count(message.claimed) && count(message.answered_unseen) &&
        object(agent) && typeof agent.name === "string" &&
        (agent.state === "connected" || agent.state === "disconnected" || agent.state === "never") &&
        optionalString(agent.icon_url) && optionalString(agent.last_heard_at) && optionalString(agent.token_name)) {
      return message as LiveMessage;
    }
  } else if (message.type === "request" && typeof message.id === "string" &&
             typeof message.status === "string" && statuses.has(message.status)) {
    return { type: "request", id: message.id, status: message.status as RequestStatus };
  } else if (message.type === "changed") {
    if (message.bulk === true) return { type: "changed", bulk: true, entities: [] };
    if (Array.isArray(message.entities) && message.entities.every(
      (entity) => object(entity) && typeof entity.type === "string" && typeof entity.id === "string",
    )) {
      return {
        type: "changed",
        entities: message.entities,
        token_id: typeof message.token_id === "string" ? message.token_id : undefined,
        request_ids: stringList(message.request_ids) ? message.request_ids as string[] : undefined,
      };
    }
  }
  return null;
}

export function useAgentLive(
  enabled: boolean,
  onMessage: (message: LiveMessage) => void,
  onOpen: () => void,
) {
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    if (!enabled || typeof WebSocket === "undefined") return;
    const url = new URL("/ui/live", window.location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    let socket: WebSocket | undefined;
    let timer: number | undefined;
    let retryMs = 1_000;
    let stopped = false;
    const retry = () => {
      if (stopped) return;
      setConnected(false);
      timer = window.setTimeout(connect, retryMs);
      retryMs = Math.min(retryMs * 2, 30_000);
    };
    function connect() {
      try {
        const current = new WebSocket(url);
        socket = current;
        current.onopen = () => {
          if (stopped || socket !== current) return;
          retryMs = 1_000;
          setConnected(true);
          onOpen();
        };
        current.onmessage = ({ data }) => {
          if (stopped || socket !== current) return;
          const message = decode(data);
          if (message) onMessage(message);
        };
        current.onclose = () => {
          if (stopped || socket !== current) return;
          socket = undefined;
          retry();
        };
      } catch {
        retry();
      }
    }
    connect();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      if (socket) {
        socket.onopen = socket.onclose = socket.onmessage = null;
        socket.close();
      }
    };
  }, [enabled, onMessage, onOpen]);
  return enabled && connected;
}
