import { useEffect, useState } from "react";
import { readCachedResolvedTheme, THEME_CHANGED_EVENT, type ResolvedTheme } from "../lib/theme";
import { DEFAULT_SHIKI_THEME } from "../lib/snippetHighlighter";
import { currentLook, LOOK_CHANGED_EVENT, lookSyntax } from "../lib/look";
import { listen } from "./domEvents";

export interface ShikiThemeState {
  theme: string;
  appearance: "dark" | "light";
}

function themeState(theme: ResolvedTheme | null): ShikiThemeState {
  const { look, tone } = currentLook();
  return (
    lookSyntax(look, tone) ?? {
      theme: theme?.syntax.shikiTheme ?? DEFAULT_SHIKI_THEME,
      appearance: theme?.appearance ?? "dark",
    }
  );
}

export function useShikiTheme(): ShikiThemeState {
  const [state, setState] = useState<ShikiThemeState>(() => {
    return themeState(readCachedResolvedTheme());
  });
  useEffect(() => {
    const onChange = (event: Event) => {
      const next = (event as CustomEvent<ResolvedTheme>).detail;
      if (!next) return;
      setState(themeState(next));
    };
    const onLook = () => setState(themeState(readCachedResolvedTheme()));
    const stopTheme = listen(onChange, [window, THEME_CHANGED_EVENT]);
    const stopLook = listen(onLook, [window, LOOK_CHANGED_EVENT]);
    return () => {
      stopTheme();
      stopLook();
    };
  }, []);
  return state;
}
