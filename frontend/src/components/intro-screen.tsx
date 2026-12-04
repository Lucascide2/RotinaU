// components/intro-screen.tsx
import { StyleSheet, Text, View } from "react-native";

import { Card, GradientBox, Page, PrimaryButton } from "./ui";
import { colors, fonts, radius } from "../theme/colors";

type Item = { title: string; desc: string; premium?: boolean };

const ITEMS: Item[] = [
  {
    title: "Disponibilidade e prioridades",
    desc: "Informe quando você pode estudar e marque a dificuldade de cada disciplina.",
  },
  {
    title: "Rotina sugerida",
    desc: "Receba uma divisão semanal editável, que se ajusta ao que você já estudou e ao que ficou pendente.",
  },
  {
    title: "Versão premium",
    desc: "Com o seu código único, uma IA gera as sessões de estudo e você conversa com ela sobre a rotina, pedindo ajustes direto no chat.",
    premium: true,
  },
];

export function IntroScreen({ onStart }: { onStart: () => void }) {
  return (
    <Page footer={<PrimaryButton onPress={onStart}>Começar planejamento</PrimaryButton>}>
      <GradientBox style={styles.hero}>
        <Text style={styles.heroTitle}>RotinaU</Text>
        <Text style={styles.heroSub}>Planejador de estudos</Text>
      </GradientBox>

      <Text style={styles.title}>Organize seu tempo de estudo</Text>
      <Text style={styles.description}>
        Monte uma rotina semanal de acordo com a sua disponibilidade real e com as disciplinas que exigem mais atenção.
      </Text>

      <View style={styles.list}>
        {ITEMS.map((item) => (
          <Card key={item.title} style={[styles.item, item.premium && styles.itemPremium]}>
            <View style={[styles.bullet, item.premium && styles.bulletPremium]}>
              <View style={[styles.bulletDot, item.premium && styles.bulletDotPremium]} />
            </View>
            <View style={styles.itemText}>
              <View style={styles.titleRow}>
                <Text style={styles.itemTitle}>{item.title}</Text>
                {item.premium ? (
                  <View style={styles.badge}>
                    <Text style={styles.badgeText}>Premium</Text>
                  </View>
                ) : null}
              </View>
              <Text style={styles.itemDesc}>{item.desc}</Text>
            </View>
          </Card>
        ))}
      </View>
    </Page>
  );
}

const styles = StyleSheet.create({
  hero: { paddingHorizontal: 20, paddingVertical: 16 },
  heroTitle: { fontFamily: fonts.extrabold, fontSize: 30, lineHeight: 36, color: colors.primaryForeground },
  heroSub: { fontFamily: fonts.regular, fontSize: 14, color: colors.primaryForeground, opacity: 0.85 },
  title: {
    marginTop: 32,
    fontFamily: fonts.bold,
    fontSize: 24,
    lineHeight: 32,
    letterSpacing: -0.6,
    color: colors.foreground,
  },
  description: {
    marginTop: 4,
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.mutedForeground,
  },
  list: { marginTop: 24, gap: 12 },
  item: { flexDirection: "row", gap: 12 },
  itemPremium: { borderWidth: 1, borderColor: colors.warning },
  bullet: {
    marginTop: 2,
    width: 24,
    height: 24,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.md,
    backgroundColor: colors.primarySoft,
  },
  bulletPremium: { backgroundColor: colors.warningSoft },
  bulletDot: { width: 10, height: 10, borderRadius: radius.full, backgroundColor: colors.primary },
  bulletDotPremium: { backgroundColor: colors.warning },
  itemText: { flex: 1 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
  itemTitle: { fontFamily: fonts.bold, fontSize: 16, color: colors.foreground },
  badge: {
    borderRadius: radius.full,
    backgroundColor: colors.warningSoft,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  badgeText: { fontFamily: fonts.bold, fontSize: 11, color: colors.warning },
  itemDesc: { fontFamily: fonts.regular, fontSize: 12, lineHeight: 16, color: colors.mutedForeground },
});