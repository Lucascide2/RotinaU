import { apiFetch } from "@/lib/auth";
import type { ChatProposal } from "@/lib/rotina-ai";

export type StoredMsg = {
  id: string;
  role: "user" | "assistant";
  content: string;
  proposal: ChatProposal | null;
  proposalStatus: "open" | "applied" | "dismissed" | null;
};

const JSON_HEADERS = { "Content-Type": "application/json" };

export async function loadChatHistory(signal?: AbortSignal): Promise<StoredMsg[]> {
  const res = await apiFetch("/api/chat-history", { signal });
  const ct = res.headers.get("content-type") ?? "";
  if (!res.ok || !ct.includes("application/json")) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { messages?: StoredMsg[] };
  return data.messages ?? [];
}

export async function saveChatMessages(
  messages: {
    id: string;
    role: "user" | "assistant";
    content: string;
    proposal?: ChatProposal | null;
    proposalStatus?: string;
  }[],
): Promise<void> {
  const res = await apiFetch("/api/chat-history", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({ messages }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

export async function updateProposalStatus(id: string, proposalStatus: "applied" | "dismissed"): Promise<void> {
  const res = await apiFetch(`/api/chat-history/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: JSON_HEADERS,
    body: JSON.stringify({ proposalStatus }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

export async function clearChatHistory(): Promise<void> {
  const res = await apiFetch("/api/chat-history", { method: "DELETE" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}