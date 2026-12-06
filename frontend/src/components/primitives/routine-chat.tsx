import { useRef, useState, useEffect, useMemo } from "react";
import {
  ActivityIndicator, FlatList, KeyboardAvoidingView, Modal, Platform,
  Pressable, StyleSheet, Text, TextInput, View,
} from "react-native";
import { applyChatProposal, buildChatContext, freeSlotsTwoWeeks, toProposal, type ChatProposal } from "@/lib/rotina-ai";
import { State, Subject, uid } from "@/lib/rotina";
import { apiFetch } from "@/lib/auth";
import { colors } from "@/theme/colors";
import { askRoutineChat, ChatMsg } from "../../lib/chat-api";
import { ArrowLeft, Bot, Send, Trash2 } from "lucide-react-native";

import { clearChatHistory, loadChatHistory, saveChatMessages, updateProposalStatus } from "@/lib/chat-history";
import { freeSlots } from "@/lib/rotina-ai copy";

const HELLO: Msg = {
  id: "hello",
  role: "assistant",
  content: "Oi! Posso tirar dúvidas sobre sua rotina ou sugerir trocas de matérias nos horários. O que você quer ajustar?",
};

type Msg = {
    id: string;
    role: "user" | "assistant";
    content: string;
    proposal?: ChatProposal | null;
    proposalStatus?: "open" | "applied" | "dismissed" | "expired";
  };


  

export function RoutineChat({
  state, subjects, update,
}: { state: State; subjects: Subject[]; update: (p: Partial<State>) => void }) {
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([HELLO]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const listRef = useRef<FlatList<Msg>>(null);
  const loadedRef = useRef(false);

  const [applying, setApplying] = useState(false);

  const reversedMsgs = useMemo(() => [...msgs].reverse(), [msgs]);

  const push = (m: Omit<Msg, "id">): Msg => {
    const msg = { ...m, id: uid() };
    setMsgs((prev) => [...prev, msg]);
    return msg;
  };

  const pushedRef = useRef(false);

  useEffect(() => {
    if (Platform.OS !== "web" || !open) return;
  
    (window as any).__chatOpen = true;
    if (!pushedRef.current) {
      window.history.pushState({ chat: true }, "");
      pushedRef.current = true; // evita empilhar duas vezes no Strict Mode
    }
  
    const onPop = () => {
      pushedRef.current = false;
      setOpen(false);
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      (window as any).__chatOpen = false;
    };
  }, [open]);
  

  
  useEffect(() => {
    if (!open || loadedRef.current) return;
    loadedRef.current = true;
    loadChatHistory()
      .then((stored) => {
        if (!stored.length) return;
  
        const loaded = stored.map((m): Msg => ({
          id: m.id,
          role: m.role,
          content: m.content,
          proposal: m.proposal,
          // proposta que ficou aberta em outra sessão está velha: os slots já mudaram
          proposalStatus: m.proposal
            ? (m.proposalStatus === "open" ? "expired" : (m.proposalStatus ?? undefined))
            : undefined,
        }));
  
        setMsgs((prev) => {
          const ids = new Set(loaded.map((m) => m.id));
          // mensagens enviadas enquanto o histórico carregava continuam na tela
          const fresh = prev.filter((m) => m.id !== "hello" && !ids.has(m.id));
          return [HELLO, ...loaded, ...fresh];
        });
      })
      .catch((e) => {
        console.warn("[chat] falha ao carregar histórico:", e);
        loadedRef.current = false;
      });
  }, [open]);

  const closeChat = () => {
    if (Platform.OS === "web" && pushedRef.current) {
      pushedRef.current = false;
      window.history.back(); // remove a entrada criada ao abrir
    }
    setOpen(false);
  };

  async function send() {
    const content = text.trim();
    if (!content || busy) return;
    setText("");
    const history = [...msgs.filter((m) => m.id !== "hello"), { role: "user" as const, content }];
    const userMsg = push({ role: "user", content });
    setBusy(true);
    try {
      const now = new Date();
      const { slots } = freeSlotsTwoWeeks(state, now);

      const r = await askRoutineChat(
        history.map(({ role, content }) => ({ role, content })),
        buildChatContext(state, subjects, new Date()),
        slots.length
      );
  
      if (!r.ok) {
        const msg =
          r.reason === "forbidden" ? "O chat é um recurso premium."
          : r.reason === "limit" ? "Você atingiu o limite diário de uso. Tente novamente amanhã."
          : "Não consegui responder agora. Tente de novo em instantes.";
        push({ role: "assistant", content: msg });
        return;
      }

      if (r.proposal) console.log("[proposal raw]", JSON.stringify(r.proposal));
      const proposal = r.proposal ? toProposal(r.proposal, state, subjects, new Date()) : null;
      console.log("[Proposal]", proposal)

      const botMsg = push({
        role: "assistant",
        content:
          r.proposal && !proposal
            ? `${r.reply}\n\n(Não consegui montar uma sugestão aplicável com esse pedido. Tente reformular.)`
            : r.reply,
        proposal,
        proposalStatus: proposal ? "open" : undefined,
      });

      console.log("[Reply]", r.reply)
  
      // persiste a troca; falha de gravação não atrapalha a conversa
      saveChatMessages(
        [userMsg, botMsg].map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          proposal: m.proposal ?? null,
          proposalStatus: m.proposalStatus && m.proposalStatus !== "expired" ? m.proposalStatus : undefined,
        })),
      ).catch(() => {});
    } catch {
      push({ role: "assistant", content: "Não consegui responder agora. Tente de novo em instantes." });
    } finally {
      setBusy(false);
    }
  }

  function setStatus(id: string, proposalStatus: "applied" | "dismissed") {
    setMsgs((prev) => prev.map((m) => (m.id === id ? { ...m, proposalStatus } : m)));
    updateProposalStatus(id, proposalStatus).catch(() => {});
  }

  async function apply(m: Msg) {
    if (applying) return;
    setApplying(true);
    try {
      const r = await applyChatProposal(state, subjects, m.proposal!, new Date());
      if (!r.ok) {
        setStatus(m.id, "dismissed");
        push({ role: "assistant", content: `Não consegui aplicar: ${r.error} Quer que eu sugira outra opção?` });
        return;
      }
      update(r.patch);
      setStatus(m.id, "applied");
      push({ role: "assistant", content: "Pronto, rotina atualizada!" });
    } catch {
      push({ role: "assistant", content: "Não consegui aplicar agora. Tente de novo." });
    } finally {
      setApplying(false);
    }
  }

  async function clearChat() {
    setMsgs([HELLO]);
    try { await clearChatHistory(); } catch {}
  }   

  return (
    <>
      <Pressable style={styles.chatBtn} onPress={() => setOpen(true)} accessibilityLabel="Abrir chat da rotina">
        <Bot size={22} color="#fff" />
      </Pressable>

      <Modal visible={open} animationType="slide" onRequestClose={closeChat}>
        <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <View style={styles.header}>
            <Pressable
                onPress={closeChat}
                hitSlop={8}
                accessibilityLabel="Voltar"
                style={styles.headerSide}
            >
                <ArrowLeft size={22} color={colors.foreground} />
            </Pressable>
            <Text style={styles.title}>Assistente da rotina</Text>
            {/*<View style={styles.headerSide} />*/}
            <View style={[styles.headerSide, { alignItems: "flex-end" }]}>
                <Pressable onPress={clearChat} hitSlop={8} accessibilityLabel="Limpar conversa">
                    <Trash2 size={20} color={colors.mutedForeground} />
                </Pressable>
            </View>
        </View>

          <FlatList
            ref={listRef}
            inverted
            data={reversedMsgs}
            extraData={applying}
            keyExtractor={(m) => m.id}
            contentContainerStyle={{ padding: 12, gap: 8 }}
            // remova o onContentSizeChange
            ListHeaderComponent={busy ? <ActivityIndicator style={{ margin: 8 }} /> : undefined}
            renderItem={({ item: m }) => (
              <View style={[styles.bubble, m.role === "user" ? styles.user : styles.bot]}>
                <Text style={m.role === "user" ? styles.userText : styles.botText}>{m.content}</Text>

                {m.proposal && (
                  <View style={styles.proposal}>
                    <Text style={styles.proposalTitle}>Mudança sugerida</Text>
                    <Text style={styles.botText}>{m.proposal.summary}</Text>
                    {m.proposal.changes.map((c, i) => (
                      <Text key={i} style={styles.muted}>
                        {c.label}: {c.from} → {c.to}
                      </Text>
                    ))}
                        {m.proposalStatus === "open" ? (
                          <View style={styles.row}>
                            <Pressable
                              style={[styles.btn, styles.btnPrimary, applying && { opacity: 0.5 }]}
                              disabled={applying}
                              onPress={() => apply(m)}
                            >
                              <Text style={styles.userText}>{applying ? "Aplicando…" : "Aplicar"}</Text>
                            </Pressable>
                            <Pressable
                              style={[styles.btn, applying && { opacity: 0.5 }]}
                              disabled={applying}
                              onPress={() => setStatus(m.id, "dismissed")}
                            >
                              <Text style={styles.botText}>Recusar</Text>
                            </Pressable>
                          </View>
                        ) : (
                        <Text style={styles.muted}>
                        {m.proposalStatus === "applied" ? "Aplicada"
                            : m.proposalStatus === "expired" ? "Expirada"
                            : "Recusada"}
                        </Text>
                    )}
                  </View>
                )}
              </View>
            )}
          />

          <View style={styles.inputRow}>
            <TextInput
              style={styles.input}
              value={text}
              onChangeText={setText}
              placeholder="Ex.: quero mais matemática nesta semana"
              placeholderTextColor={colors.mutedForeground}
              multiline
            />
            <Pressable
              onPress={send}
              disabled={busy || !text.trim()}
              style={[styles.send, (busy || !text.trim()) && { opacity: 0.5 }]}
            >
              <Send size={18} color="#fff" />
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  chatBtn: {
    width: 48,
    height: 46,
    borderRadius: 14,
    backgroundColor: "#2e2670",
    alignItems: "center",
    justifyContent: "center",
  },  
  screen: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: "row",
    alignItems: "center",
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  headerSide: { width: 40, alignItems: "flex-start", justifyContent: "center" },
  title: { flex: 1, textAlign: "center", fontSize: 17, fontWeight: "600", color: colors.foreground },
  bubble: { maxWidth: "85%", padding: 10, borderRadius: 14, gap: 8 },
  user: { alignSelf: "flex-end", backgroundColor: colors.primary },
  bot: { alignSelf: "flex-start", backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  userText: { color: "#fff" },
  botText: { color: colors.foreground },
  muted: { color: colors.mutedForeground, fontSize: 12 },
  proposal: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 8, gap: 6 },
  proposalTitle: { fontWeight: "600", color: colors.foreground },
  row: { flexDirection: "row", gap: 8 },
  btn: { paddingVertical: 8, paddingHorizontal: 14, borderRadius: 10, borderWidth: 1, borderColor: colors.border },
  btnPrimary: { backgroundColor: colors.primary, borderColor: colors.primary },
  inputRow: { flexDirection: "row", alignItems: "flex-end", gap: 8, padding: 12, borderTopWidth: 1, borderTopColor: colors.border },
  input: { flex: 1, maxHeight: 120, borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, color: colors.foreground },
  send: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.primary, alignItems: "center", justifyContent: "center" },
});