import { apiFetch } from "./auth";
import { CHAT_PROMPT } from "./llmPrompts";

export type ChatMsg = { role: "user" | "assistant"; content: string };

export type RawProposal = { summary: string; plan?: unknown; actions?: unknown };

/** Tira o JSON da resposta do modelo; se não vier JSON, trata como conversa normal. */
export function parseChatReply(text: string): { reply: string; proposal: RawProposal | null } {
  try {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start < 0 || end <= start) throw new Error("sem JSON");
    const j = JSON.parse(text.slice(start, end + 1));
    const reply = typeof j.reply === "string" && j.reply ? j.reply : "Ok.";
    // dentro de parseChatReply, no lugar da validação da proposta:
    const p = j.proposal; 

    const proposal =
      p && typeof p.summary === "string" && (Array.isArray(p.plan) || Array.isArray(p.actions))
        ? { summary: p.summary, plan: p.plan, actions: p.actions }
        : null;

    // Apagar
    console.log("[Reply]", reply)
    console.log("[Proposal]", proposal)
    
    return { reply, proposal };
  } catch {
    return { reply: text.slice(0, 3000) || "Ok.", proposal: null };
  }
}


function normalize(msgs: ChatMsg[]): ChatMsg[] {
    const out: ChatMsg[] = [];
    for (const m of msgs) {
      const last = out[out.length - 1];
      if (last && last.role === m.role) last.content += "\n" + m.content;
      else out.push({ ...m });
    }
    while (out.length && out[0]!.role !== "user") out.shift();
    return out;
  }

/**
 * Chama o mesmo proxy /api/chat usado pela geração.
 * Resposta esperada: { content: [{ type: "text", text }] }.
 */

const LLM_TIMEOUT_MS = 25_000
const LLM_ENDPOINT = `${process.env.EXPO_PUBLIC_API_URL}/api/chat`;

export type ChatResult =
  | { ok: true; reply: string; proposal: RawProposal | null }
  | { ok: false; reason: "forbidden" | "limit" | "error" };


export async function askRoutineChat(messages: ChatMsg[], context: unknown, slotCount: number, signal?: AbortSignal): Promise<
| { ok: true; reply: string; proposal: RawProposal | null }
| { ok: false; reason: "forbidden" | "limit" | "error" }
> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LLM_TIMEOUT_MS);
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort);
  
    const endpoint =  LLM_ENDPOINT;

    try {
        const ctx = typeof context === "string" ? context : JSON.stringify(context);

        const res = await apiFetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            system: `${CHAT_PROMPT}\n\nCONTEXTO:\n${ctx}`,
            messages: normalize(messages.slice(-12)).map((m) => ({ role: m.role, content: m.content.slice(0, 2000) })),
            max_tokens: Math.min(8000, 800 + slotCount * 40),
          }),
        });
      
        if (res.status === 403) return { ok: false, reason: "forbidden" };
        if (res.status === 429) return { ok: false, reason: "limit" };
        const ct = res.headers.get("content-type") ?? "";
        if (!res.ok || !ct.includes("application/json")) return { ok: false, reason: "error" };
      
        const data = (await res.json()) as { content?: { type: string; text?: string }[] };
        const text = (data.content ?? []).map((c) => (c.type === "text" ? c.text ?? "" : "")).join("");
        if (!text) return { ok: false, reason: "error" };
      
        return { ok: true, ...parseChatReply(text) };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }