import {
  PRIORITY_LABEL,
  PRIORITY_WEIGHT,
  Priority,
  SESSION_GAP,
  State,
  allWeeks,
  buildSlots,
  conflictsWithGap,
  generate,
  getKeptSessions,
  historyFor,
  mondayOf,
  plannedAt,
  shiftWeek,
  toMin,
  toTime,
  uid,
  withSessionGaps,
// fitLastSlotToDayBudget,
  type Day,
  type Session,
  type Slot,
  type Subject,
} from "./rotina";

  import { apiFetch } from "../lib/auth";
import { GENERATE_PROMPT } from "./llmPrompts";
  
  /* -------------------------------------------------------------------------- */
  /*                                Configuração                                */
  /* -------------------------------------------------------------------------- */
  
  // IMPORTANTE: nunca coloque a chave da API no app. Este endpoint deve ser um
  // proxy seu (Edge Function, Worker, backend...) que repassa o corpo para
  // https://api.anthropic.com/v1/messages adicionando a chave no servidor.
  const LLM_ENDPOINT = `${process.env.EXPO_PUBLIC_API_URL}/api/chat`;
  const LLM_MODEL = "gemini-3.1-flash-lite";
  const LLM_TIMEOUT_MS = 25_000;
  const HISTORY_WINDOW_DAYS = 7;
  const DAY_MS = 24 * 60 * 60 * 1000;
  
  export const WEEKDAYS = ["segunda", "terça", "quarta", "quinta", "sexta", "sábado", "domingo"];
  
  /* -------------------------------------------------------------------------- */
  /*                                    Tipos                                   */
  /* -------------------------------------------------------------------------- */
  
  /** Sessões de uma semana (identificada pelo mesmo `weekStart` usado em `plannedAt`). */
  export type HistoryWeek = { weekStart: string; sessions: Session[] };
  
  export type Situation = "done" | "missed" | "overdue" | "upcoming";
  
  type PlanItem = { slot: number; subjectId: string; review: boolean };
  
  export type GenerateOptions = {
    days: Day[];
    subjects: Subject[];
    duration: number;
    blocked?: Slot[];
    /** Só gera sessões depois deste instante (igual ao `after` original). */
    after?: Date;
    weekStart: string;
    /** Sessões da semana atual e das semanas vizinhas; a função filtra ±7 dias. */
    history?: HistoryWeek[];
    now?: Date;
    endpoint?: string;
    signal?: AbortSignal;
  };
  
  export type GenerateResult = { sessions: Session[]; source: "llm" | "fallback" };
  
  /* -------------------------------------------------------------------------- */
  /*                                   Helpers                                  */
  /* -------------------------------------------------------------------------- */
  
  const pad = (n: number) => String(n).padStart(2, "0");
  const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  
  type SubjectStats = {
    id: string;
    name: string;
    priority: Subject["priority"];
    weight: number;
    done: number;
    doneReviews: number;
    missed: number;
    overdue: number;
    upcoming: number;
    lastDoneDate: string | null;
  };
  
  type HistoryEntry = {
    date: string;
    start: string;
    end: string;
    subjectId: string;
    review: boolean;
    situation: Situation;
  };

  export type ConfigAction =
  | { type: "set_day"; day: number; enabled?: boolean; start?: string; end?: string }
  | { type: "add_subject"; name: string; priority: Priority }
  | { type: "remove_subject"; id: string }
  | { type: "update_subject"; id: string; name?: string; priority?: Priority };

  


  /** Precisa recalcular sessões? (renomear/prioridade não mudam horários) */
  const needsRedistribution = (actions: ConfigAction[]) => actions.some((a) => a.type !== "update_subject");  
  
  type SlotPayload = {
    slot: number;
    date: string;
    weekday: string;
    start: string;
    end: string;
    currentSubjectId?: string | null;
    currentSubjectName?: string | null;
    currentReview?: boolean;
  };

  /**
   * Classifica cada sessão da janela [agora-7d, agora+7d]:
   * - done: concluída
   * - missed: marcada como perdida
   * - overdue: ainda "pending", mas o horário já passou (não foi realizada)
   * - upcoming: pendente e ainda no futuro
   */
  function summarizeHistory(history: HistoryWeek[], subjects: Subject[], now: Date) {
    const from = now.getTime() - HISTORY_WINDOW_DAYS * DAY_MS;
    const to = now.getTime() + HISTORY_WINDOW_DAYS * DAY_MS;
  
    const stats: Record<string, SubjectStats> = {};
    for (const s of subjects) {
      stats[s.id] = {
        id: s.id,
        name: s.name,
        priority: s.priority,
        weight: PRIORITY_WEIGHT[s.priority],
        done: 0,
        doneReviews: 0,
        missed: 0,
        overdue: 0,
        upcoming: 0,
        lastDoneDate: null,
      };
    }
  
    const entries: HistoryEntry[] = [];
  
    for (const week of history) {
      for (const s of week.sessions) {
        const startAt = plannedAt(week.weekStart, { day: s.day, start: s.start });
        const endAt = plannedAt(week.weekStart, { day: s.day, start: s.end });
        if (endAt.getTime() < from || startAt.getTime() > to) continue;
  
        let situation: Situation;
        if (s.status === "done") situation = "done";
        else if (s.status === "missed") situation = "missed";
        else if (endAt.getTime() <= now.getTime()) situation = "overdue";
        else situation = "upcoming";
  
        const date = ymd(startAt);
        entries.push({ date, start: s.start, end: s.end, subjectId: s.subjectId, review: s.review, situation });
  
        const st = stats[s.subjectId];
        if (!st) continue; // matéria removida
        if (situation === "done") {
          st.done += 1;
          if (s.review) st.doneReviews += 1;
          if (!st.lastDoneDate || date > st.lastDoneDate) st.lastDoneDate = date;
        } else if (situation === "missed") st.missed += 1;
        else if (situation === "overdue") st.overdue += 1;
        else st.upcoming += 1;
      }
    }


  
    entries.sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
    return { stats: Object.values(stats), entries };
  }
  
  /* -------------------------------------------------------------------------- */
  /*                                   Prompt                                   */
  /* -------------------------------------------------------------------------- */
  
  const SYSTEM_PROMPT = GENERATE_PROMPT
  
  function buildUserPayload(
    now: Date,
    subjects: Subject[],
    stats: SubjectStats[],
    entries: (HistoryEntry & { subjectName?: string | null })[],
    slots: SlotPayload[],
  ) {
    return JSON.stringify({
      now: { date: ymd(now), time: `${pad(now.getHours())}:${pad(now.getMinutes())}` },
      subjects: subjects.map((s) => ({ id: s.id, name: s.name, priority: s.priority, weight: PRIORITY_WEIGHT[s.priority] })),
      stats,
      history: entries,
      slots,
    });
  }
  
  /* -------------------------------------------------------------------------- */
  /*                                Chamada à LLM                               */
  /* -------------------------------------------------------------------------- */
  
  async function  callLLM(endpoint: string, userContent: string, maxTokens: number, signal?: AbortSignal) {
    
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LLM_TIMEOUT_MS);
    const onAbort = () => {
      controller.abort();
    }

    signal?.addEventListener("abort", onAbort);
  
    try {
      const res = await apiFetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: LLM_MODEL,
          max_tokens: maxTokens,
          system: SYSTEM_PROMPT,
          messages: [{ role: "user", content: userContent }],
        }),
        signal: controller.signal,
      });  

      if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
      const data = (await res.json()) as { content?: { type: string; text?: string }[] };

      return (data.content ?? [])
        .filter((b) => b.type === "text")
        .map((b) => b.text ?? "")
        .join("");
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }
  
  /** Valida o array já parseado. Retorna null se faltar qualquer slot ou houver ids inválidos. */
  export function validatePlan(
    raw: unknown,
    slotCount: number,
    subjectIds: Set<string>,
  ): PlanItem[] | null {
    if (!Array.isArray(raw)) return null;
  
    const bySlot = new Map<number, PlanItem>();
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const { slot, subjectId, review } = item as Record<string, unknown>;
      if (typeof slot !== "number" || !Number.isInteger(slot) || slot < 0 || slot >= slotCount) continue;
      if (typeof subjectId !== "string" || !subjectIds.has(subjectId)) continue;
      if (!bySlot.has(slot)) bySlot.set(slot, { slot, subjectId, review: review === true });
    }
  
    // Apagar
    console.log("slotCount", slotCount)
    console.log("subjectsIds", subjectIds)
    console.log("bySlotcount", bySlot.size)

    if (bySlot.size !== slotCount) return null;
    return [...bySlot.values()].sort((a, b) => a.slot - b.slot);
  }
  
  /** Extrai e valida o array a partir do texto do modelo (geração normal). */
  export function parsePlan(
    text: string,
    slotCount: number,
    subjectIds: Set<string>,
  ): PlanItem[] | null {
    const start = text.indexOf("[");
    const end = text.lastIndexOf("]");
    if (start < 0 || end <= start) return null;
    try {
      return validatePlan(JSON.parse(text.slice(start, end + 1)), slotCount, subjectIds);
    } catch {
      return null;
    }
  }
  /* -------------------------------------------------------------------------- */
  /*                                 Função principal                           */
  /* -------------------------------------------------------------------------- */
  
  /**
   * Gera as sessões de estudo/revisão com apoio de uma LLM.
   * Se o endpoint não estiver configurado, a chamada falhar ou a resposta for inválida,
   * usa o algoritmo determinístico original (`generate`).
   */
  export async function generateWithLLM(opts: GenerateOptions): Promise<GenerateResult> {
    const { days, subjects, duration, blocked = [], after, weekStart, history = [], signal } = opts;
    const now = opts.now ?? new Date();
    const endpoint = opts.endpoint ?? LLM_ENDPOINT;
  
    const fallback = (): GenerateResult => ({
      sessions: generate(days, subjects, duration, blocked, after, weekStart),
      source: "fallback",
    });
  
    // 1) Slots livres: continua a partir do fim real do último slot existente no dia (t.end + SESSION_GAP)
    let slots = buildSlots(days, duration, blocked).filter(
      (s) => !blocked.some((b) => conflictsWithGap(b, s)),
    );
    if (after) slots = slots.filter((s) => plannedAt(weekStart, { day: s.day, start: toTime(s.start) }) > after);
    slots = [...slots].sort((a, b) => a.day - b.day || a.start - b.start);
  
    if (!subjects.length || !slots.length) return { sessions: [], source: "llm" };
    if (!endpoint) return fallback();
  
    try {
      // 2) Contexto: situação das sessões em ±7 dias
      const { stats, entries } = summarizeHistory(history, subjects, now);
  
      const slotPayload = slots.map((s, i) => {
        const start = toTime(s.start);
        return {
          slot: i,
          date: ymd(plannedAt(weekStart, { day: s.day, start })),
          weekday: WEEKDAYS[s.day] ?? String(s.day),
          start,
          end: toTime(s.end),
        };
      });
  
      const content = buildUserPayload(now, subjects, stats, entries, slotPayload);
      const text = await callLLM(endpoint, content, Math.min(8000, 400 + slots.length * 40), signal);
  
      // 3) Validação
      const subjectIds = new Set(subjects.map((s) => s.id));
      const plan = parsePlan(text, slots.length, subjectIds);
      if (!plan) return fallback();
  
      // Garantia extra: só é revisão se a matéria já foi estudada (histórico ou plano anterior)
      const studied = new Set(stats.filter((s) => s.done > 0).map((s) => s.id));
      const sessions: Session[] = plan.map((item) => {
        const slot = slots[item.slot]!;
        const review = item.review && studied.has(item.subjectId);
        if (!item.review) studied.add(item.subjectId);
        return {
          id: uid(),
          day: slot.day,
          start: toTime(slot.start),
          end: toTime(slot.end),
          subjectId: item.subjectId,
          review,
          status: "pending",
        };
      });

      return { sessions, source: "llm" };
    } catch (err) {
      if (signal?.aborted) throw err;
      console.warn("[rotina-ai] falha na LLM, usando algoritmo padrão:", err);
      return fallback();
    }
  }

  function withTimeout(parent: AbortSignal | undefined, ms: number) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    parent?.addEventListener("abort", () => ctrl.abort());
    return { signal: ctrl.signal, done: () => clearTimeout(timer) };
  }
  
  
  export async function prepareWeeksLLM(state: State, now: Date, parent?: AbortSignal): Promise<State> {

    const current = mondayOf(now).toISOString();
    const nextWeek = shiftWeek(current, 1);
    const weeks = { ...state.weeks };
    if (state.sessions.length > 0 || !weeks[state.weekStart]) {
      weeks[state.weekStart] = withSessionGaps(state.sessions);
    }
    const hasPlan = Object.values(weeks).some((s) => s.length > 0);
  
    const make = async (weekStart: string) =>
      (await generateSafe({
        days: state.days,
        subjects: state.subjects,
        duration: state.duration,
        weekStart,
        now,
        signal: parent,
        history: historyFor(weeks, weekStart),
      })).sessions;
  
    if (!weeks[current]) weeks[current] = hasPlan ? await make(current) : [];
    if (hasPlan && !weeks[nextWeek]) weeks[nextWeek] = await make(nextWeek);
  
    const result = {
      ...state, weekStart: current, sessions: weeks[current] ?? [], weeks,
      dismissed: current === state.weekStart ? state.dismissed : [],
    };
    
    return result;
  }

  /** generateWithLLM com timeout; em erro ou timeout cai no generate determinístico. */
  export async function generateSafe(opts: GenerateOptions): Promise<GenerateResult> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), LLM_TIMEOUT_MS);
    opts.signal?.addEventListener("abort", () => ctrl.abort());
    try {
      return await generateWithLLM({ ...opts, signal: ctrl.signal });
    } catch {
      return {
        sessions: generate(opts.days, opts.subjects, opts.duration, opts.blocked, opts.after, opts.weekStart),
        source: "fallback",
      };
    } finally {
      clearTimeout(timer);
    }
  }



// ===============
// Funções para o chat da LLM
// ===============

export function freeSlots(state: State, now: Date) {
  const weekStart = mondayOf(now).toISOString();
  const kept = getKeptSessions(state, weekStart, now);
  const blocked = kept.map((s) => ({ day: s.day, start: toMin(s.start), end: toMin(s.end) }));

  const slots = buildSlots(state.days, state.duration, blocked)
    .filter((s) => !blocked.some((b) => conflictsWithGap(b, s)))
    .filter((s) => plannedAt(weekStart, { day: s.day, start: toTime(s.start) }) > now)
    .sort((a, b) => a.day - b.day || a.start - b.start);

  // sessões da semana atual (para saber o que está planejado hoje em cada slot)
  const current = state.weeks?.[weekStart] ?? (state.weekStart === weekStart ? state.sessions : []);

  return { weekStart, kept, slots, current };
}

export type ChatProposal = {
  summary: string;
  plan: PlanItem[] | null;
  actions: ConfigAction[];
  sig: string; // plano: assinatura dos slots; ações: assinatura de dias + matérias
  changes: { label: string; from: string; to: string }[];
};

const configSig = (state: State) => JSON.stringify([state.days, state.subjects]);
const slotSig = (slots: Slot[]) => slots.map((s) => `${s.day}:${s.start}-${s.end}`).join("|");

const sameSlot = (s: Session, sl: Slot) =>
  s.day === sl.day && toMin(s.start) === sl.start && toMin(s.end) === sl.end;

/** Contexto enviado ao modelo: o mesmo payload da geração + o que está planejado em cada slot. */
export function buildChatContext(state: State, subjects: Subject[], now: Date) {
  const { weekStart, slots, current } = freeSlots(state, now);
  const { stats, entries } = summarizeHistory(historyFor(allWeeks(state), weekStart), subjects, now);
  const pending = current.filter((s) => s.status === "pending");
  const nameOf = (id?: string | null) =>
    (id && (subjects.find((s) => s.id === id)?.name ?? state.subjectNames?.[id])) || null;

  const slotPayload = slots.map((s, i) => {
    const start = toTime(s.start);
    const cur = pending.find((p) => sameSlot(p, s));
    return {
      slot: i,
      date: ymd(plannedAt(weekStart, { day: s.day, start })),
      weekday: WEEKDAYS[s.day] ?? String(s.day),
      start,
      end: toTime(s.end),
      currentSubjectId: cur?.subjectId ?? null,
      currentSubjectName: nameOf(cur?.subjectId),
      currentReview: cur?.review ?? false,
    };
  });

  const entriesNamed = entries.map((e: any) => ({ ...e, subjectName: nameOf(e.subjectId) }));

  const config = {
    sessionDurationMin: state.duration,
    days: state.days.map((d, i) => ({ day: i, weekday: WEEKDAYS[i], enabled: d.enabled, start: d.start, end: d.end })),
    subjects: subjects.map((s) => ({ id: s.id, name: s.name, priority: s.priority })),
  };

  const base = buildUserPayload(now, subjects, stats, entriesNamed, slotPayload);
  return `${typeof base === "string" ? base : JSON.stringify(base)}\n\nCONFIG:\n${JSON.stringify(config)}`;
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const PRIOS = new Set(["baixa", "media", "alta"]);

export function parseActions(raw: unknown): ConfigAction[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 20) return null;
  const out: ConfigAction[] = [];
  const daysSeen = new Set<number>();
  const subjectsSeen = new Set<string>();

  for (const a of raw) {
    if (!a || typeof a !== "object") return null;
    const x = a as Record<string, unknown>;

    if (x.type === "set_day") {
      if (typeof x.day !== "number" || !Number.isInteger(x.day) || x.day < 0 || x.day > 6) return null;
      if (daysSeen.has(x.day)) return null;
      daysSeen.add(x.day);
      const act: Extract<ConfigAction, { type: "set_day" }> = { type: "set_day", day: x.day };
      if (x.enabled !== undefined) {
        if (typeof x.enabled !== "boolean") return null;
        act.enabled = x.enabled;
      }
      for (const k of ["start", "end"] as const) {
        if (x[k] !== undefined) {
          if (typeof x[k] !== "string" || !HHMM.test(x[k] as string)) return null;
          act[k] = x[k] as string;
        }
      }
      if (act.enabled === undefined && !act.start && !act.end) return null;
      out.push(act);
    } else if (x.type === "add_subject") {
      const name = typeof x.name === "string" ? x.name.trim() : "";
      if (!name || name.length > 60 || !PRIOS.has(x.priority as string)) return null;
      out.push({ type: "add_subject", name, priority: x.priority as Priority });
    } else if (x.type === "remove_subject") {
      if (typeof x.id !== "string" || !x.id) return null;
      out.push({ type: "remove_subject", id: x.id });
    } else if (x.type === "update_subject") {
      if (typeof x.id !== "string" || !x.id || subjectsSeen.has(x.id)) return null;
      subjectsSeen.add(x.id);
      const act: Extract<ConfigAction, { type: "update_subject" }> = { type: "update_subject", id: x.id };
      if (x.name !== undefined) {
        const name = typeof x.name === "string" ? x.name.trim() : "";
        if (!name || name.length > 60) return null;
        act.name = name;
      }
      if (x.priority !== undefined) {
        if (!PRIOS.has(x.priority as string)) return null;
        act.priority = x.priority as Priority;
      }
      if (act.name === undefined && act.priority === undefined) return null;
      out.push(act);
    } else {
      return null;
    }
  }
  return out;
}

export function applyConfig(
  state: State,
  actions: ConfigAction[],
): { ok: true; days: Day[]; subjects: Subject[] } | { ok: false; error: string } {
  const days = state.days.map((d) => ({ ...d }));
  let subs = state.subjects.map((s) => ({ ...s }));

  for (const a of actions) {
    if (a.type === "set_day") {
      const d = days[a.day];
      if (!d) return { ok: false, error: "Dia inválido." };
      const nd = {
        ...d,
        ...(a.enabled !== undefined ? { enabled: a.enabled } : {}),
        ...(a.start ? { start: a.start } : {}),
        ...(a.end ? { end: a.end } : {}),
      };
      if (nd.enabled && toMin(nd.end) - toMin(nd.start) < 30) {
        return { ok: false, error: "Cada dia ativo precisa de pelo menos 30 minutos." };
      }
      days[a.day] = nd;
    } else if (a.type === "remove_subject") {
      if (!subs.some((s) => s.id === a.id)) return { ok: false, error: "Disciplina não encontrada." };
      subs = subs.filter((s) => s.id !== a.id);
    } else if (a.type === "update_subject") {
      const cur = subs.find((s) => s.id === a.id);
      if (!cur) return { ok: false, error: "Disciplina não encontrada." };
      if (
        a.name &&
        subs.some((s) => s.id !== a.id && s.name.trim().toLowerCase() === a.name!.toLowerCase())
      ) {
        return { ok: false, error: `A disciplina "${a.name}" já existe.` };
      }
      subs = subs.map((s) =>
        s.id === a.id
          ? { ...s, ...(a.name ? { name: a.name } : {}), ...(a.priority ? { priority: a.priority } : {}) }
          : s,
      );
    } else {
      if (subs.some((s) => s.name.trim().toLowerCase() === a.name.toLowerCase())) {
        return { ok: false, error: `A disciplina "${a.name}" já existe.` };
      }
      subs.push({ id: uid(), name: a.name, priority: a.priority });
    }
  }

  if (!days.some((d) => d.enabled && toMin(d.end) - toMin(d.start) >= 30)) {
    return { ok: false, error: "Sobraria nenhum dia com tempo de estudo." };
  }
  if (!subs.some((s) => s.name.trim())) return { ok: false, error: "Sobraria nenhuma disciplina." };

  return { ok: true, days, subjects: subs };
}

function describeActions(state: State, actions: ConfigAction[]) {
  const subName = (id: string) => state.subjects.find((s) => s.id === id)?.name ?? "—";
  const win = (d?: { enabled: boolean; start: string; end: string }) =>
    d && d.enabled ? `${d.start}–${d.end}` : "desativado";
  const changes: ChatProposal["changes"] = [];

  for (const a of actions) {
    if (a.type === "set_day") {
      const cur = state.days[a.day];
      const next = {
        enabled: a.enabled ?? cur?.enabled ?? false,
        start: a.start ?? cur?.start ?? "",
        end: a.end ?? cur?.end ?? "",
      };
      changes.push({ label: WEEKDAYS[a.day] ?? String(a.day), from: win(cur), to: win(next) });
    } else if (a.type === "update_subject") {
      const cur = state.subjects.find((s) => s.id === a.id);
      const parts: string[] = [];
      if (a.name && a.name !== cur?.name) parts.push(`nome: ${cur?.name ?? "—"} → ${a.name}`);
      if (a.priority && a.priority !== cur?.priority) {
        parts.push(`dificuldade: ${cur ? PRIORITY_LABEL[cur.priority] : "—"} → ${PRIORITY_LABEL[a.priority]}`);
      }
      changes.push({
        label: "Disciplina",
        from: cur?.name ?? "—",
        to: parts.join("; ") || "sem alteração",
      });
    } else if (a.type === "add_subject") { 
      changes.push({ label: "Disciplina", from: "—", to: `${a.name} (${PRIORITY_LABEL[a.priority]})` });
    } else {
      changes.push({ label: "Disciplina", from: subName(a.id), to: "removida" });
    }
  }
  if (needsRedistribution(actions)) {
    changes.push({ label: "Sessões futuras", from: "atuais", to: "redistribuídas nos novos horários/matérias" });
  }
  return changes;
}

/** Valida o plano do modelo contra os slots reais e calcula o que muda. */
export function toProposal(
  raw: { summary: string; plan?: unknown; actions?: unknown },
  state: State,
  subjects: Subject[],
  now: Date,
): ChatProposal | null {
  // 1) Ações de configuração (dias e disciplinas)
  if (Array.isArray(raw.actions) && raw.actions.length > 0) {
    const actions = parseActions(raw.actions);
    if (!actions) { console.warn("[toProposal] parseActions rejeitou", raw.actions); return null; }
    const cfg = applyConfig(state, actions);
    if (!cfg.ok) { console.warn("[toProposal] applyConfig:", cfg.error); return null; }
    if (JSON.stringify([cfg.days, cfg.subjects]) === configSig(state)) {
      console.warn("[toProposal] nada mudaria"); return null;
    }
    return {
      summary: raw.summary,
      plan: null,
      actions,
      sig: configSig(state),
      changes: describeActions(state, actions),
    };
  }

  // 2) Plano de slots (o caminho que você já tinha)
  const { slots, current } = freeSlots(state, now);



  // Apagar

  console.log("Quantidade de slots livres", slots.length)
  console.log("O raw plan durante o erro", raw.plan)


  const plan = validatePlan(raw.plan, slots.length, new Set(subjects.map((s) => s.id)));
  if (!plan) { console.warn("[toProposal] validatePlan rejeitou", raw.plan, "slots:", slots.length); return null; }


  const name = (id?: string) => subjects.find((s) => s.id === id)?.name ?? state.subjectNames?.[id ?? ""] ?? "—";
  const pending = current.filter((s) => s.status === "pending");
  const changes: ChatProposal["changes"] = [];

  // Apagar
  console.log("O plan durante o erro", plan)

  for (const item of plan) {
    const sl = slots[item.slot]!;
    const cur = pending.find((p) => sameSlot(p, sl));
    if (cur && cur.subjectId === item.subjectId && cur.review === item.review) continue;
    changes.push({
      label: `${WEEKDAYS[sl.day]} ${toTime(sl.start)}–${toTime(sl.end)}`,
      from: cur ? name(cur.subjectId) + (cur.review ? " (revisão)" : "") : "(vazio)",
      to: name(item.subjectId) + (item.review ? " (revisão)" : ""),
    });
  }
  if (!changes.length) { console.warn("[toProposal] plano igual ao atual"); return null; }


  return { summary: raw.summary, plan, actions: [], sig: slotSig(slots), changes };
}

export async function applyChatProposal(
  state: State,
  subjects: Subject[],
  p: ChatProposal,
  now = new Date(),
): Promise<{ ok: true; patch: Partial<State> } | { ok: false; error: string }> {
  const actions = p.actions ?? []; // propostas antigas não têm o campo
  if (actions.length === 0) return applyChatPlan(state, subjects, p, now); // caminho já existente

  if (configSig(state) !== p.sig) return { ok: false, error: "Suas disciplinas ou horários mudaram desde a sugestão." };

  const cfg = applyConfig(state, actions);
  if (!cfg.ok) return cfg;

  // <-- AQUI: a chamada de needsRedistribution
  if (!needsRedistribution(actions)) {
    return { ok: true, patch: { subjects: cfg.subjects } };
  }


  const { weekStart, kept, current } = freeSlots(state, now);
  const newValid = cfg.subjects.filter((s) => s.name.trim());
  const subjectIds = new Set(newValid.map((s) => s.id));

  // sessões pendentes futuras que continuam válidas no novo cenário ficam como estão
  const retained = current.filter((s) => {
    if (kept.some((k) => k.id === s.id)) return false;
    const d = cfg.days[s.day];
    return (
      !!d?.enabled &&
      toMin(s.start) >= toMin(d.start) &&
      toMin(s.end) <= toMin(d.end) &&
      subjectIds.has(s.subjectId)
    );
  });

  const blocked = [...kept, ...retained].map((s) => ({ day: s.day, start: toMin(s.start), end: toMin(s.end) }));

  // os slots novos/liberados são preenchidos com as regras de sempre (LLM, com fallback)
  const { sessions: fresh } = await generateSafe({
    days: cfg.days,
    subjects: newValid,
    duration: state.duration,
    blocked,
    weekStart,
    now,
    after: now,
    history: historyFor(allWeeks(state), weekStart),
  });

  const sessions = [...kept, ...retained, ...fresh].sort(
    (a, b) => a.day - b.day || toMin(a.start) - toMin(b.start),
  );

  // semanas futuras sem nada concluído são descartadas: o prepareWeeks as recria com a nova config
  const weeks = { ...(state.weeks ?? {}) };
  for (const key of Object.keys(weeks)) {
    if (new Date(key) <= new Date(weekStart)) continue;
    if (!weeks[key]!.some((s) => s.status === "done")) delete weeks[key];
  }
  weeks[weekStart] = sessions;

  return { ok: true, patch: { days: cfg.days, subjects: cfg.subjects, sessions, weeks, weekStart } };
}

/** Aplica a proposta, revalidando tudo contra o estado atual. */
export function applyChatPlan(
  state: State,
  subjects: Subject[],
  p: ChatProposal,
  now = new Date(),
): { ok: true; patch: Partial<State> } | { ok: false; error: string } {
  const { weekStart, kept, slots, current } = freeSlots(state, now);

  // a rotina mudou desde a proposta (sessão concluída, horário passou, etc.)
  if (slotSig(slots) !== p.sig) return { ok: false, error: "A rotina mudou desde a sugestão." };

  const ids = new Set(subjects.map((s) => s.id));
  if (!p.plan) return { ok: false, error: "A sugestão ficou inválida." };
  const plan = validatePlan(p.plan, slots.length, ids);
  if (!plan) return { ok: false, error: "A sugestão ficou inválida." };

  // revisão só vale para matéria já estudada (mesma garantia do generateWithLLM)
  const { stats } = summarizeHistory(historyFor(allWeeks(state), weekStart), subjects, now);
  const studied = new Set(stats.filter((s) => s.done > 0).map((s) => s.id));
  for (const s of kept) if (s.status === "done") studied.add(s.subjectId);

  const pending = current.filter((s) => s.status === "pending");

  const fresh: Session[] = plan.map((item) => {
    const sl = slots[item.slot]!;
    const review = item.review && studied.has(item.subjectId);
    if (!item.review) studied.add(item.subjectId);

    // mantém o id quando nada mudou naquele slot (preserva rescheduledFrom etc.)
    const cur = pending.find((x) => sameSlot(x, sl));
    if (cur && cur.subjectId === item.subjectId && cur.review === review) return cur;

    return {
      id: uid(),
      day: sl.day,
      start: toTime(sl.start),
      end: toTime(sl.end),
      subjectId: item.subjectId,
      review,
      status: "pending",
    };
  });

  const sessions = [...kept, ...fresh].sort(
    (a, b) => a.day - b.day || toMin(a.start) - toMin(b.start),
  );

  return {
    ok: true,
    patch: { sessions, weeks: { ...(state.weeks ?? {}), [weekStart]: sessions }, weekStart },
  };
}