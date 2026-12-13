import { useQuery } from "@tanstack/react-query";
import type { components } from "../api/schema";
import { api, errorDetail } from "../lib/api";

type Schemas = components["schemas"];
export type Thread = Schemas["RequestOut"];
export type ThreadEntry = Schemas["Entry"];
export type ThreadItem = Schemas["CompactItem"] | Schemas["PanelItem"];
export type ThreadChanges = Schemas["ChangesOut"] | Schemas["PanelChangesOut"];

export const threadListKey = ["agent-requests", "threads"] as const;
export const transactionPinsKey = ["agent-requests", "pins"] as const;
export const threadKey = (id: string) => ["agent-requests", "thread", id] as const;
export const changesKey = (id: string, answerId?: string) => ["agent-requests", "changes", id, answerId ?? null] as const;

export const THREAD_PAGE_SIZE = 30;

export async function getThreads(before: ThreadItem | null, signal?: AbortSignal) {
  const cursor = before ? {
    before: before.created_at,
    before_id: before.id,
    before_open: before.status === "queued" || before.status === "claimed",
  } : {};
  const { data, error } = await api.GET("/agent-requests", {
    params: { query: { limit: THREAD_PAGE_SIZE, ...cursor } },
    signal,
  });
  if (!data) throw new Error(errorDetail(error));
  return data;
}

export async function getTransactionPins(signal?: AbortSignal) {
  const limit = 100;
  const pins = new Map<string, { id: string; expiresAt: number | null }>();
  let before: string | undefined;
  let beforeId: string | undefined;
  while (!signal?.aborted) {
    const { data, error } = await api.GET("/agent-requests", {
      params: { query: { for_pins: true, limit, before, before_id: beforeId } }, signal,
    });
    if (!data) throw new Error(errorDetail(error));
    for (const item of data) {
      if (!("transaction_ids" in item)) continue;
      const expiresAt = item.status === "answered" && item.answered_at
        ? Date.parse(item.answered_at) + 7 * 24 * 60 * 60 * 1_000
        : null;
      for (const id of item.transaction_ids) {
        if (!pins.has(id)) pins.set(id, { id: item.id, expiresAt });
      }
    }
    const last = data.at(-1);
    if (data.length < limit || !last) return pins;
    before = last.created_at;
    beforeId = last.id;
  }
  return pins;
}

export async function getThread(id: string, signal?: AbortSignal) {
  const { data, error } = await api.GET("/agent-requests/{id}", { params: { path: { id } }, signal });
  if (!data) throw new Error(errorDetail(error));
  return data;
}

export async function getChanges(id: string, signal?: AbortSignal) {
  const { data, error } = await api.GET("/agent-requests/{id}/changes", { params: { path: { id } }, signal });
  if (!data) throw new Error(errorDetail(error));
  return data;
}

export async function markSeen(id: string, answerId: string) {
  const { data, error } = await api.POST("/agent-requests/{id}/seen", {
    params: { path: { id } },
    body: { answer_id: answerId },
  });
  if (!data) throw new Error(errorDetail(error));
  return data;
}

export async function reply(id: string, body: Schemas["ReplyIn"]) {
  const { data, error } = await api.POST("/agent-requests/{id}/reply", {
    params: { path: { id } }, body,
  });
  if (!data) throw new Error(errorDetail(error));
  return data;
}

export async function resend(id: string) {
  const { data, error } = await api.POST("/agent-requests/{id}/resend", { params: { path: { id } } });
  if (!data) throw new Error(errorDetail(error));
  return data;
}

export function useThread(id: string) {
  return useQuery({ queryKey: threadKey(id), queryFn: ({ signal }) => getThread(id, signal) });
}

export function useThreadChanges(id: string, enabled: boolean, answerId?: string) {
  return useQuery({
    queryKey: changesKey(id, answerId),
    queryFn: ({ signal }) => getChanges(id, signal),
    enabled,
  });
}

export function latestEntry(thread: Thread | undefined, matches: (entry: ThreadEntry) => boolean) {
  if (!thread) return;
  for (let index = thread.entries.length - 1; index >= 0; index -= 1) {
    const entry = thread.entries[index];
    if (matches(entry)) return entry;
  }
}

export const latestAnswer = (thread: Thread | undefined) => latestEntry(thread, (entry) => entry.kind === "answer");
