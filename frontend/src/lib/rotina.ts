// lib/rotina.ts
// Lógica pura de domínio. Idêntica ao original, exceto:
//  - `fmtHours` (novo): substitui toLocaleString("pt-BR"), que depende de Intl no Hermes.

export type Priority = "alta" | "media" | "baixa";
export type Day = { enabled: boolean; start: string; end: string };
export type Subject = { id: string; name: string; priority: Priority };
export type Status = "pending" | "done" | "missed";
export type Session = {
  id: string;
  day: number; // 0 = segunda
  start: string;
  end: string;
  subjectId: string;
  review: boolean;
  status: Status;
  completedAt?: string | undefined; // ISO
  rescheduledFrom?: string; // descrição
};
export type State = {
  step: "intro" | "availability" | "subjects" | "routine";
  days: Day[];
  subjects: Subject[];
  duration: number;
  sessions: Session[];
  weekStart: string; // ISO segunda
  dismissed: string[];
  weeks?: Record<string, Session[]>;
  upShownAt?: string; // ISO da última exibição da sugestão de aumentos
  subjectNames: Record<string, string>; // id -> nome, inclui disciplinas já excluídas
};

export const DAY_NAMES = ["Segunda-feira", "Terça-feira", "Quarta-feira", "Quinta-feira", "Sexta-feira", "Sábado", "Domingo"];
export const DAY_SHORT = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];
export const PRIORITY_WEIGHT: Record<Priority, number> = { alta: 3, media: 2, baixa: 1 };
export const PRIORITY_LABEL: Record<Priority, string> = { alta: "Alta", media: "Média", baixa: "Baixa" };

export const uid = () => Math.random().toString(36).slice(2, 10);
export const toMin = (t: string) => { const [h, m] = t.split(":").map(Number); return (h ?? 0) * 60 + (m ?? 0); };
export const toTime = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** Horas com até 1 casa decimal e vírgula (ex.: 2,5). */
export const fmtHours = (minutes: number) => String(Math.round((minutes / 60) * 10) / 10).replace(".", ",");

export function mondayOf(d: Date) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}
export function dateOfDay(weekStart: string, day: number) {
  const d = new Date(weekStart); d.setDate(d.getDate() + day); return d;
}
export function plannedAt(weekStart: string, s: { day: number; start: string }) {
  const d = dateOfDay(weekStart, s.day); d.setMinutes(toMin(s.start)); return d;
}
export function plannedEnd(weekStart: string, s: { day: number; end: string }) {
  const d = dateOfDay(weekStart, s.day); d.setMinutes(toMin(s.end)); return d;
}
export const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
/** Índice 0..6 com segunda = 0 (Date.getDay() usa domingo = 0). */
export const weekIndexOf = (d: Date) => (d.getDay() + 6) % 7;
export const fmtDate = (d: Date) => `${DAY_SHORT[weekIndexOf(d)]}, ${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
export const fmtDay = (d: Date) => `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
export const todayIdxOf = (now: Date) => weekIndexOf(now);
/** Data de um dia relativo a hoje (0 = hoje, -1 = ontem, 6 = daqui a 6 dias). */
export function dayOffsetDate(weekStart: string, now: Date, offset: number) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate()); d.setDate(d.getDate() + offset); return d;
}

export function stateForDate(state: State, date: Date): State {
  const weekStart = mondayOf(date).toISOString();
  return { ...state, weekStart, sessions: weekStart === state.weekStart ? state.sessions : state.weeks?.[weekStart] ?? [] };
}

export function sessionsForDate(state: State, date: Date): Session[] {
  return stateForDate(state, date).sessions.filter((session) => session.day === weekIndexOf(date));
}

/** Migra a semana salva, mantém histórico e prepara semanas futuras independentes. */
export function prepareWeeks(state: State, now: Date): State {
  const weeks = { ...state.weeks };
  if (state.sessions.length > 0 || !weeks[state.weekStart]) {
    weeks[state.weekStart] = withSessionGaps(state.sessions);
  }
  const current = mondayOf(now).toISOString();
  const hasPlan = Object.values(weeks).some((sessions) => sessions.length > 0);
  if (!weeks[current]) weeks[current] = hasPlan ? generate(state.days, state.subjects, state.duration) : [];
  const next = new Date(now); next.setDate(next.getDate() + 7);
  const nextWeek = mondayOf(next).toISOString();
  if (hasPlan && !weeks[nextWeek]) weeks[nextWeek] = generate(state.days, state.subjects, state.duration);

  const subjectNames = { ...(state.subjectNames ?? {}) };
  for (const s of state.subjects) subjectNames[s.id] = s.name;

  return { ...state, subjectNames, weekStart: current, sessions: weeks[current] ?? [], weeks,
    dismissed: current === state.weekStart ? state.dismissed : [] };
}

export function isEarly(weekStart: string, s: Session, now = new Date()) {
  if (s.status !== "done" || !s.completedAt) return false;
  const planned = plannedAt(weekStart, s);
  const dayStart = plannedAt(weekStart, { ...s, start: "00:00" });
  return new Date(s.completedAt) < planned && dayStart > now;
}

export function isOverdue(weekStart: string, s: Session, now = new Date()) {
  return s.status === "missed" || (s.status === "pending" && plannedEnd(weekStart, s) < now);
}

export function defaultState(): State {
  const blank = { enabled: false, start: "18:00", end: "19:00" };
  const days: Day[] = DAY_NAMES.map(() => ({ ...blank }));
  days[0] = { enabled: true, start: "14:00", end: "16:00" };
  days[2] = { enabled: true, start: "18:00", end: "19:00" };
  days[5] = { enabled: true, start: "09:00", end: "11:00" };
  return {
    step: "intro",
    days,
    subjects: [
      { id: uid(), name: "Cálculo", priority: "alta" },
      { id: uid(), name: "Programação", priority: "media" },
      { id: uid(), name: "Redes", priority: "baixa" },
    ],
    duration: 30,
    sessions: [],
    weekStart: mondayOf(new Date()).toISOString(),
    dismissed: [],
    subjectNames: {}
  };
}

export type Slot = { day: number; start: number; end: number };
export type SlotWithWeek = Slot & { weekKey: string };

export const SESSION_GAP = 5;

/** Ajusta sessões já salvas, preservando duração e sem repetir o deslocamento. */
export function withSessionGaps(sessions: Session[]): Session[] {
  const adjusted = new Map<string, Session>();
  const sorted = [...sessions].sort((a, b) => a.day - b.day || toMin(a.start) - toMin(b.start));
  let previous: Session | undefined;
  for (const session of sorted) {
    const start = toMin(session.start);
    const shift = previous?.day === session.day
      ? Math.max(0, toMin(previous.end) + SESSION_GAP - start)
      : 0;
    const next = shift > 0
      ? { ...session, start: toTime(start + shift), end: toTime(toMin(session.end) + shift) }
      : session;
    adjusted.set(session.id, next);
    previous = next;
  }
  return sessions.map((session) => adjusted.get(session.id) ?? session);
}

const MIN_SLOT = 10 // minutos; ajuste (ou use Math.floor(duration / 2))

export function buildSlots(
  days: Day[],
  duration: number,
  existing: Array<{ day: number; start: string | number; end: string | number }> = [],
): Slot[] {
  const slots: Slot[] = [];

  days.forEach((d, day) => {
    if (!d.enabled) return;

    const dayStart = toMin(d.start);
    const dayEnd = toMin(d.end);

    const busy = existing
      .filter((e) => e.day === day)
      .map((e) => ({
        start: typeof e.start === "number" ? e.start : toMin(e.start),
        end: typeof e.end === "number" ? e.end : toMin(e.end),
      }))
      .sort((a, b) => a.start - b.start);

    // Preenche a janela [t, limit) com slots; o último pode ser encurtado
    const fill = (from: number, limit: number): number => {
      let t = from;
      while (t < limit) {
        const slotEnd = Math.min(t + duration, limit);
        if (slotEnd - t < MIN_SLOT) break;
        slots.push({ day, start: t, end: slotEnd });
        t = slotEnd + SESSION_GAP;
      }
      return t;
    };

    let t = dayStart;

    for (const b of busy) {
      // janela livre antes deste slot existente (respeitando o gap)
      fill(t, Math.min(dayEnd, b.start - SESSION_GAP));
      // continua depois dele
      t = Math.max(t, b.end + SESSION_GAP);
    }

    // janela final, até o fim do dia
    fill(t, dayEnd);
  });

  return slots;
}

function fitLastSlotToDayBudget(slots: Slot[], days: Day[]): Slot[] {
  if (!slots.length) return slots;

  const result = slots.map((s) => ({ ...s }));
  const lastIndex = result.length - 1;
  const last = result[lastIndex]!;
  const dayCfg = days[last.day];

  if (!dayCfg?.enabled) return result;

  const dayStart = toMin(dayCfg.start);
  const dayEnd = toMin(dayCfg.end);
  const dayBudget = Math.max(0, dayEnd - dayStart);

  // Soma o tempo já usado pelos slots anteriores no mesmo dia + os gaps entre eles
  const sameDayPrev = result.slice(0, lastIndex).filter((item) => item.day === last.day);
  const usedMinutes = sameDayPrev.reduce(
    (acc, item) => acc + Math.max(0, item.end - item.start),
    0,
  );
  // Cada slot anterior no mesmo dia exige um SESSION_GAP antes do próximo
  const gapsMinutes = sameDayPrev.length * SESSION_GAP;

  const remainingMinutes = dayBudget - usedMinutes - gapsMinutes;
  const lastDuration = Math.max(0, last.end - last.start);

  if (remainingMinutes <= 0) {
    result.pop();
    return result;
  }

  if (lastDuration > remainingMinutes || last.start + lastDuration > dayEnd) {
    const cappedEnd = Math.min(last.start + remainingMinutes, dayEnd);
    if (cappedEnd <= last.start) {
      result.pop();
    } else {
      result[lastIndex] = { ...last, end: cappedEnd };
    }
  }

  return result;
}


/** Gera rotina: proporcional à prioridade, com revisões em dias diferentes do estudo inicial. */
export function generate(days: Day[], subjects: Subject[], duration: number, blocked: Slot[] = [], after?: Date, weekStart?: string): Session[] {
  let slots = buildSlots(days, duration, blocked).filter(
    (s) => !blocked.some((b) => conflictsWithGap(b, s)),
  );

  if (after && weekStart) slots = slots.filter((s) => plannedAt(weekStart, { day: s.day, start: toTime(s.start) }) > after);
  if (!subjects.length || !slots.length) return [];
  const reviewCount = slots.length >= 3 ? Math.max(1, Math.round(slots.length * 0.2)) : 0;
  const studySlots = slots.slice(0, slots.length - reviewCount);
  const reviewSlots = slots.slice(slots.length - reviewCount);
  const credit: Record<string, number> = {};
  subjects.forEach((s) => (credit[s.id] = 0));
  const total = subjects.reduce((a, s) => a + PRIORITY_WEIGHT[s.priority], 0);
  const out: Session[] = [];
  let last = "";
  const firstDay: Record<string, number> = {};
  for (const slot of studySlots) {
    subjects.forEach((s) => (credit[s.id]! += PRIORITY_WEIGHT[s.priority] / total));
    const ranked = [...subjects].sort((a, b) => credit[b.id]! - credit[a.id]!);
    const pick = ranked.find((s) => s.id !== last) ?? ranked[0]!;
    credit[pick.id]! -= 1;
    last = pick.id;
    firstDay[pick.id] ??= slot.day;
    out.push({ id: uid(), day: slot.day, start: toTime(slot.start), end: toTime(slot.end), subjectId: pick.id, review: false, status: "pending" });
  }
  const byPriority = [...subjects].sort((a, b) => PRIORITY_WEIGHT[b.priority] - PRIORITY_WEIGHT[a.priority]);
  reviewSlots.forEach((slot, i) => {
    const candidates = byPriority.filter((s) => firstDay[s.id] !== undefined && firstDay[s.id] !== slot.day);
    const pool = candidates.length ? candidates : byPriority;
    const pick = pool[i % pool.length]!;
    out.push({ id: uid(), day: slot.day, start: toTime(slot.start), end: toTime(slot.end), subjectId: pick.id, review: true, status: "pending" });
  });
  return out;
}

/** Procura horário futuro livre, preferindo o dia menos carregado. */
export function findFreeSlot(state: State, s: Session, now = new Date()) {
  const len = toMin(s.end) - toMin(s.start);
  const otherSessions = state.sessions.filter((o) => o.id !== s.id);
  const slots = buildSlots(state.days, len, otherSessions).filter((sl) => {
    if (plannedAt(state.weekStart, { day: sl.day, start: toTime(sl.start) }) <= now) return false;
    return !otherSessions.some((o) => conflictsWithGap(o, sl));
  });
  if (!slots.length) return null;
  const load = (d: number) => state.sessions.filter((o) => o.day === d).length;
  slots.sort((a, b) => load(a.day) - load(b.day) || a.day - b.day || a.start - b.start);
  const sl = slots[0]!;
  return { day: sl.day, start: toTime(sl.start), end: toTime(sl.end) };
}

/**
 * Dia cumprido: todas as sessões planejadas daquele dia concluídas
 * no próprio dia OU antecipadas. Conclusão depois do dia (atraso) não conta.
 Usado só pelo streak: no próprio dia ou antecipado. Atraso não conta. */
function dayFulfilled(state: State, date: Date): boolean | null {
  const list = sessionsForDate(state, date);
  if (!list.length) return null; // dia sem sessões não conta nem quebra
  const dayEnd = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
  return list.every(
    (s) => s.status === "done" && !!s.completedAt && new Date(s.completedAt) < dayEnd,
  );
}

/** Dias seguidos: incrementa a cada dia cumprido; zera se o dia anterior não foi cumprido. */
export function streakOf(state: State, now = new Date()) {
  let streak = 0;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (dayFulfilled(state, today) === true) streak++;
  const cur = new Date(today);
  for (let i = 0; i < 366; i++) {
    cur.setDate(cur.getDate() - 1);
    const ok = dayFulfilled(state, cur);
    if (ok === false) break;
    if (ok === true) streak++;
    if (ok === null && !Object.values(state.weeks ?? {}).some((w) => w.length) && !state.sessions.length) break;
    if (cur < new Date(today.getTime() - 60 * 86400000) && ok === null) break;
  }
  return streak;
}

export function stats(state: State, now = new Date()) {
  const done = state.sessions.filter((s) => s.status === "done");
  const early = done.filter((s) => isEarly(state.weekStart, s));
  const missed = state.sessions.filter((s) => isOverdue(state.weekStart, s, now));

  const weeks: Record<string, Session[]> = { ...(state.weeks ?? {}) };
  if (state.weekStart && !weeks[state.weekStart]) weeks[state.weekStart] = state.sessions;

  const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const studied = new Set<string>();

  for (const [weekKey, sessions] of Object.entries(weeks)) {
    const byDay = new Map<number, Session[]>();
    for (const s of sessions) byDay.set(s.day, [...(byDay.get(s.day) ?? []), s]);

    for (const [day, list] of byDay) {
      const dayStart = plannedAt(weekKey, { day, start: "00:00" });
      if (dayStart >= todayEnd) continue; // dia futuro ainda não conta
      if (list.every((s) => s.status === "done")) studied.add(dayKey(dayStart));
    }
  }

  return {
    total: state.sessions.length,
    done: done.length,
    early: early.length,
    missed: missed.length,
    days: studied.size,
    streak: streakOf(state, now),
  };
}

const DAY_MS = 86400000;

/** Sugestão de aumento: semana anterior 100% cumprida e não mostrada nas últimas duas semanas. */
export function canSuggestIncrease(state: State, now = new Date()) {
  const prev = new Date(mondayOf(now)); prev.setDate(prev.getDate() - 7);
  const last = state.weeks?.[prev.toISOString()] ?? [];
  if (!last.length || !last.every((s) => s.status === "done")) return false;
  if (!state.upShownAt) return true;
  const shown = new Date(state.upShownAt);
  if (mondayOf(shown).getTime() === mondayOf(now).getTime()) return true; // ainda é a mesma exibição
  return now.getTime() - shown.getTime() >= 14 * DAY_MS;
}

/** Ao ajustar a rotina, só hoje (se nada foi estudado hoje) e os dias seguintes mudam. */
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const PROTECTED_DAYS_AHEAD = 7;

const overlaps = (a: Session, b: Session) =>
  a.day === b.day &&
  toMin(a.start) < toMin(b.end) + SESSION_GAP &&
  toMin(b.start) < toMin(a.end) + SESSION_GAP;

export type Replan = {
  sessions: Session[];
  weeks: Record<string, Session[]>;
  weekStart: string;
};

export function conflictsWithGap(
  a: { day: number; start: string | number; end: string | number },
  b: { day: number; start: string | number; end: string | number },
): boolean {
  if (a.day !== b.day) return false;
  const aStart = typeof a.start === "number" ? a.start : toMin(a.start);
  const aEnd = typeof a.end === "number" ? a.end : toMin(a.end);
  const bStart = typeof b.start === "number" ? b.start : toMin(b.start);
  const bEnd = typeof b.end === "number" ? b.end : toMin(b.end);
  return bStart < aEnd + SESSION_GAP && aStart < bEnd + SESSION_GAP;
}

export function getKeptFuture(weeks: Record<string, Session[]> | undefined, key: string): Session[] {
  return (weeks?.[key] ?? []).filter((s) => s.status === "done");
}

export function getKeptSessions(state: State, current: string, now: Date): Session[] {
  const today = weekIndexOf(now);
  const old = state.weeks?.[current] ?? (state.weekStart === current ? state.sessions : []);

  // Apagar
  console.log(old.filter(
    (s) =>
      s.day < today ||
      s.status === "done" ||
      (s.day === today && plannedAt(current, s) <= now),
  ))

  return old.filter(
    (s) =>
      s.day < today ||
      s.status === "done" ||
      (s.day === today && plannedAt(current, s) <= now),
  );
}

export function replanFromToday(
  state: State,
  fresh: Session[],
  now = new Date(),
): Replan {
  const current = mondayOf(now).toISOString();
  const today = weekIndexOf(now);
  const lastProtectedOffset = today + PROTECTED_DAYS_AHEAD;

  const kept = getKeptSessions(state, current, now);

  const freshCurrent = fresh.filter(
    (s) =>
      (s.day > today || (s.day === today && plannedAt(current, s) > now)) &&
      !kept.some((k) => conflictsWithGap(k, s)),
  );

  const sessions = [...kept, ...freshCurrent];
  const weeks: Record<string, Session[]> = { ...state.weeks, [current]: sessions };

  for (const key of Object.keys(weeks)) {
    if (new Date(key) <= new Date(current)) continue;

    const weekOffset = Math.round((new Date(key).getTime() - new Date(current).getTime()) / WEEK_MS);
    const done = (weeks[key] ?? []).filter(
      (s) => s.status === "done" && weekOffset * 7 + s.day <= lastProtectedOffset,
    );
    const replanned = fresh
      .map((s) => ({ ...s, id: uid() }))
      .filter((s) => !done.some((d) => conflictsWithGap(d, s)));

    weeks[key] = [...done, ...replanned];
  }

  return { sessions, weeks, weekStart: current };
}

/** ISO da segunda-feira `n` semanas depois (ou antes, se negativo) de `weekStart`. */
export function shiftWeek(weekStart: string, n: number) {
  const d = new Date(weekStart);
  d.setDate(d.getDate() + 7 * n); // setDate mantém a meia-noite local, mesmo com horário de verão
  return d.toISOString();
}

/** Todas as semanas conhecidas, incluindo a que está em `state.sessions`. */
export const allWeeks = (state: State): Record<string, Session[]> => ({
  ...state.weeks,
  [state.weekStart]: state.sessions,
});

/** Monta o `history` (anterior, alvo, seguinte). `override` substitui a semana alvo. */
export function historyFor(
  weeks: Record<string, Session[]>,
  weekStart: string,
  override?: Session[],
) {
  return [-1, 0, 1].map((n) => {
    const key = shiftWeek(weekStart, n);
    return { weekStart: key, sessions: n === 0 && override ? override : weeks[key] ?? [] };
  });
}

/** True se existe plano, mas falta a semana atual ou a seguinte. */
export function needsWeeks(state: State, now: Date): boolean {
  const weeks = allWeeks(state);
  if (!Object.values(weeks).some((s) => s.length > 0)) return false;
  const current = mondayOf(now).toISOString();
  return !weeks[current] || !weeks[shiftWeek(current, 1)];
}

export const hasRoutine = (s: State) =>
  s.sessions.length > 0 || Object.values(s.weeks ?? {}).some((w) => w.length > 0);

