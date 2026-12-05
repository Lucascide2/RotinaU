// components/subjects-screen.tsx
import { useState, useEffect } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { Card, PrimaryButton, Screen } from "./ui";
import { PRIORITY_LABEL, allWeeks, buildSlots, generate, getKeptFuture, getKeptSessions, historyFor, mondayOf, replanFromToday, shiftWeek, toMin, uid, type Priority, type State } from "../lib/rotina";
import { colors, fonts, radius } from "../theme/colors";
import { generateSafe, generateWithLLM } from "@/lib/rotina-ai";

type Props = { state: State; update: (p: Partial<State>) => void };

const PRIO_COLOR: Record<Priority, string> = { alta: colors.high, media: colors.medium, baixa: colors.low };
const PRIORITIES: Priority[] = ["baixa", "media", "alta"];

export function SubjectsScreen({ state, update }: Props) {
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = busy;

    // dentro de SubjectsScreen, depois do useState do busy
    useEffect(() => {
      (globalThis as any).__backLocked = busy;
      return () => {
        (globalThis as any).__backLocked = false; // garante limpeza ao sair da tela
      };
    }, [busy]);

  const setSub = (id: string, p: Partial<State["subjects"][number]>) => {
    if (locked) return;
    update({ subjects: state.subjects.map((s) => (s.id === id ? { ...s, ...p } : s)) });
  };

  const add = () => {
    if (locked) return;
    const id = uid();
    update({ subjects: [...state.subjects, { id, name: "Nova disciplina", priority: "media" }] });
    setEditing(id);
  };

  const valid = state.subjects.filter((s) => s.name.trim());
  const canGenerate = valid.length > 0 && buildSlots(state.days, state.duration).length > 0;
  
  const gen = async () => {
    if (!canGenerate || busy) return;
    setBusy(true);
    try {
      const now = new Date();
      const weekStart = mondayOf(now).toISOString();
      const nextKey = shiftWeek(weekStart, 1);
  
      const hasExisting = state.sessions.length > 0 || Boolean(state.weeks);
      const keptBlocked = hasExisting
        ? getKeptSessions(state, weekStart, now).map((s) => ({
            day: s.day,
            start: toMin(s.start),
            end: toMin(s.end),
          }))
        : [];
  
      const { sessions: fresh } = await generateSafe({
        days: state.days,
        subjects: valid,
        duration: state.duration,
        blocked: keptBlocked,
        weekStart,
        now,
        history: historyFor(allWeeks(state), weekStart),
      });
      if (!fresh.length && !keptBlocked.length) return;
  
      const patch = hasExisting
        ? replanFromToday(state, fresh, now)
        : { sessions: fresh, weeks: { [weekStart]: fresh }, weekStart };
  
      let weeks = patch.weeks;

      // Sessões da próxima semana que o usuário já concluiu (adiantou): são preservadas.
      const keptNext = getKeptFuture(weeks, nextKey);
      const blockedNext = keptNext.map((s) => ({
        day: s.day,
        start: toMin(s.start),
        end: toMin(s.end),
      }));

      const { sessions: next } = await generateSafe({
        days: state.days,
        subjects: valid,
        duration: state.duration,
        blocked: blockedNext,
        weekStart: nextKey,
        now,
        history: historyFor(weeks, nextKey),
      });

      // Sempre regenera; as concluídas continuam e as novas preenchem os horários livres.

      const merged = [...keptNext, ...next].sort(
        (a, b) => a.day - b.day || toMin(a.start) - toMin(b.start),
      );
      weeks = { ...weeks, [nextKey]: merged };
  
      update({ step: "routine", dismissed: [], ...patch, weeks });

      // Apagar

      console.log("[gen] semanas", {
        weekStart,
        nextKey,
        contagem: Object.fromEntries(Object.entries(weeks).map(([k, v]) => [k, v.length])),
        diasAtual: [...new Set((weeks[weekStart] ?? []).map((s) => s.day))].sort(),
        diasProxima: [...new Set((weeks[nextKey] ?? []).map((s) => s.day))].sort(),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen
      title="Disciplinas e prioridades"
      subtitle="Adicione as disciplinas e indique onde precisa dedicar mais esforço."
      onBack={() => { if (!locked) update({ step: "availability" }); }}
      footer={
        <>
          {!canGenerate ? (
            <Text style={styles.footerError}>
              Nenhuma sessão cabe na semana. Adicione uma disciplina ou aumente algum horário disponível.
            </Text>
          ) : null}
          <PrimaryButton disabled={!canGenerate || busy} onPress={gen}>
            {busy
              ? "Gerando…"
              : state.sessions.length
                ? "Gerar novo planejamento"
                : "Gerar planejamento"}
          </PrimaryButton>
        </>
      }
    >
      <View style={locked && styles.locked} pointerEvents={locked ? "none" : "auto"}>
        {state.subjects.map((s) => (
          <Card key={s.id} style={[styles.cardSubject, locked && styles.noShadow]}>
            <View style={styles.topRow}>
              {editing === s.id ? (
                <TextInput
                  autoFocus
                  value={s.name}
                  editable={!locked}
                  onChangeText={(name) => setSub(s.id, { name })}
                  onBlur={() => setEditing(null)}
                  onSubmitEditing={() => setEditing(null)}
                  returnKeyType="done"
                  selectionColor={colors.primary}
                  style={styles.input}
                />
              ) : (
                <Pressable disabled={locked} onPress={() => setEditing(s.id)} style={styles.nameWrap}>
                  <Text style={styles.name}>{s.name}</Text>
                </Pressable>
              )}
              <View style={styles.links}>
                <Pressable disabled={locked} onPress={() => setEditing(s.id)} hitSlop={8}>
                  <Text style={[styles.link, { color: colors.primary }]}>Editar</Text>
                </Pressable>
                <Pressable
                  disabled={locked}
                  onPress={() => update({ subjects: state.subjects.filter((x) => x.id !== s.id) })}
                  hitSlop={8}
                >
                  <Text style={[styles.link, { color: colors.destructive }]}>Excluir</Text>
                </Pressable>
              </View>
            </View>

            <View style={styles.prioRow}>
              <Text style={styles.prioLabel}>Dificuldade</Text>
              <View style={styles.pills}>
                {PRIORITIES.map((p) => {
                  const active = s.priority === p;
                  return (
                    <Pressable
                      key={p}
                      disabled={locked}
                      onPress={() => setSub(s.id, { priority: p })}
                      style={[styles.pill, { backgroundColor: active ? PRIO_COLOR[p] : colors.muted }]}
                    >
                      <Text
                        style={[
                          styles.pillText,
                          { color: active ? colors.primaryForeground : colors.mutedForeground },
                        ]}
                      >
                        {PRIORITY_LABEL[p]}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          </Card>))}


        <Pressable disabled={locked} onPress={add} style={styles.addBtn}>
          <Text style={styles.addText}>+ Adicionar disciplina</Text>
        </Pressable>

        <Text style={styles.sectionTitle}>Duração das sessões</Text>
        <View style={styles.durations}>
          {[30, 45, 60].map((d) => {
            const active = state.duration === d;
            return (
              <Pressable
                key={d}
                disabled={locked}
                onPress={() => update({ duration: d })}
                style={[
                  styles.durBtn,
                  active
                    ? { borderColor: colors.primary, backgroundColor: colors.primary }
                    : { borderColor: colors.border, backgroundColor: colors.card },
                ]}
              >
                <Text style={[styles.durText, { color: active ? colors.primaryForeground : colors.foreground }]}>
                  {d === 60 ? "1 hora" : `${d} min`}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  footerError: {
    marginBottom: 8,
    textAlign: "center",
    fontFamily: fonts.regular,
    fontSize: 12,
    color: colors.destructive,
  },
  topRow: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 8 },
  nameWrap: { flex: 1 },
  name: { fontFamily: fonts.bold, fontSize: 16, color: colors.foreground },
  input: {
    flex: 1,
    minWidth: 0,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.primary,
    paddingHorizontal: 8,
    paddingVertical: 4,
    fontFamily: fonts.bold,
    fontSize: 16,
    color: colors.foreground,
  },
  links: { flexDirection: "row", gap: 12 },
  link: { fontFamily: fonts.semibold, fontSize: 12 },
  prioRow: { marginTop: 8, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  prioLabel: { fontFamily: fonts.regular, fontSize: 12, color: colors.mutedForeground },
  cardSubject:{marginTop:4},
  noShadow: { elevation: 0, shadowOpacity: 0, shadowRadius: 0 },
  pills: { flexDirection: "row", gap: 4 },
  pill: { borderRadius: radius.full, paddingHorizontal: 12, paddingVertical: 4 },
  pillText: { fontFamily: fonts.bold, fontSize: 12 },
  addBtn: { borderRadius: radius.xl, backgroundColor: colors.primarySoft, padding: 16, marginTop: 4 },
  addText: { fontFamily: fonts.bold, fontSize: 14, color: colors.secondaryForeground },
  sectionTitle: { marginTop: 8, fontFamily: fonts.bold, fontSize: 14, color: colors.foreground },
  durations: { flexDirection: "row", gap: 8 },
  durBtn: { flex: 1, alignItems: "center", borderRadius: radius.lg, borderWidth: 1, paddingVertical: 8 },
  durText: { fontFamily: fonts.bold, fontSize: 12 },
  content: { gap: 12 },
  locked: { opacity: 0.5 }
});