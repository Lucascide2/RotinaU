// useWebBackSync.ts
import { useEffect, useRef } from "react";
import { Platform } from "react-native";

export function useWebBackSync(depth: number, goBack: () => void) {
  const level = useRef(0);
  const backRef = useRef(goBack);
  backRef.current = goBack;

  // avançou: empilha uma entrada por nível novo
  useEffect(() => {
    if (Platform.OS !== "web") return;
    for (let i = level.current; i < depth; i++) {
      window.history.pushState({ depth: i + 1 }, "");
    }
    level.current = depth;
  }, [depth]);

  // botão voltar do navegador: mesma ação da seta
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const onPop = () => {
        if ((window as any).__chatOpen) return;
      
        if ((globalThis as any).__backLocked) {
          window.history.pushState({ depth: level.current }, ""); // desfaz o voltar
          return;
        }
      
        if (level.current > 0) backRef.current();
      };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
}