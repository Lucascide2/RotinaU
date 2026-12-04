import { Router, type Request, type Response } from "express";
import { pool } from "./db"; // ajuste para o seu módulo do banco
import { requireAuth} from "./require-auth"; // ajuste o caminho
import { requireChatAccess } from "./require-chat-access";

export const chatHistoryRouter = Router();

const MAX_KEPT = 200;     // mensagens guardadas por usuário
const MAX_LOAD = 100;     // mensagens devolvidas ao abrir o chat
const MAX_CONTENT = 4000;
const MAX_PROPOSAL_BYTES = 20_000;
const STATUSES = new Set(["open", "applied", "dismissed"]);

type Incoming = {
  id: string;
  role: "user" | "assistant";
  content: string;
  proposal: unknown | null;
  proposalStatus: string | null;
};

function parseMessages(raw: unknown): Incoming[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 10) return null;
  const out: Incoming[] = [];
  for (const m of raw) {
    if (!m || typeof m !== "object") return null;
    const { id, role, content, proposal, proposalStatus } = m as Record<string, unknown>;
    if (typeof id !== "string" || !id || id.length > 64) return null;
    if (role !== "user" && role !== "assistant") return null;
    if (typeof content !== "string" || !content.trim()) return null;

    let prop: unknown | null = null;
    let status: string | null = null;
    if (proposal != null) {
      if (typeof proposal !== "object") return null;
      if (JSON.stringify(proposal).length > MAX_PROPOSAL_BYTES) return null;
      prop = proposal;
      status = typeof proposalStatus === "string" && STATUSES.has(proposalStatus) ? proposalStatus : "open";
    }
    out.push({ id, role, content: content.slice(0, MAX_CONTENT), proposal: prop, proposalStatus: status });
  }
  return out;
}

// GET /api/chat-history -> { messages: [...] } (as mais recentes, em ordem cronológica)
chatHistoryRouter.get("/", requireAuth, requireChatAccess, async (_req: Request, res: Response) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, role, content, proposal, proposal_status
         FROM chat_messages
        WHERE user_id = $1
        ORDER BY seq DESC
        LIMIT $2`,
      [res.locals.userId, MAX_LOAD],
    );
    const messages = rows.reverse().map((r) => ({
      id: r.id,
      role: r.role,
      content: r.content,
      proposal: r.proposal ?? null,
      proposalStatus: r.proposal_status ?? null,
    }));
    res.json({ messages });
  } catch (e) {
    console.error("[chat-history:get]", e);
    res.status(500).json({ error: "Erro interno." });
  }
});

// POST /api/chat-history  { messages: [{ id, role, content, proposal?, proposalStatus? }] }
chatHistoryRouter.post("/", requireAuth, requireChatAccess, async (req: Request, res: Response) => {
  const msgs = parseMessages(req.body?.messages);
  if (!msgs) return res.status(400).json({ error: "Corpo inválido." });

  const userId = res.locals.userId as string;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const m of msgs) {
      await client.query(
        `INSERT INTO chat_messages (id, user_id, role, content, proposal, proposal_status)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6)
         ON CONFLICT (user_id, id) DO NOTHING`,
        [m.id, userId, m.role, m.content, m.proposal ? JSON.stringify(m.proposal) : null, m.proposalStatus],
      );
    }
    // mantém só as últimas MAX_KEPT mensagens do usuário
    await client.query(
      `DELETE FROM chat_messages
        WHERE user_id = $1
          AND seq <= (SELECT seq FROM chat_messages WHERE user_id = $1
                       ORDER BY seq DESC OFFSET $2 LIMIT 1)`,
      [userId, MAX_KEPT],
    );
    await client.query("COMMIT");
    res.status(204).end();
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("[chat-history:post]", e);
    res.status(500).json({ error: "Erro interno." });
  } finally {
    client.release();
  }
});

// PATCH /api/chat-history/:id  { proposalStatus }  (aplicada ou recusada)
chatHistoryRouter.patch("/:id", requireAuth, requireChatAccess, async (req: Request, res: Response) => {
  const status = req.body?.proposalStatus;
  if (typeof status !== "string" || !STATUSES.has(status)) {
    return res.status(400).json({ error: "Status inválido." });
  }
  try {
    await pool.query(
      `UPDATE chat_messages SET proposal_status = $3
        WHERE user_id = $1 AND id = $2 AND proposal IS NOT NULL`,
      [res.locals.userId, req.params.id, status],
    );
    res.status(204).end();
  } catch (e) {
    console.error("[chat-history:patch]", e);
    res.status(500).json({ error: "Erro interno." });
  }
});

// DELETE /api/chat-history  (limpar conversa)
chatHistoryRouter.delete("/", requireAuth, requireChatAccess, async (_req: Request, res: Response) => {
  try {
    await pool.query("DELETE FROM chat_messages WHERE user_id = $1", [res.locals.userId]);
    res.status(204).end();
  } catch (e) {
    console.error("[chat-history:delete]", e);
    res.status(500).json({ error: "Erro interno." });
  }
});