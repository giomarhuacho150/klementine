import {
  createContext,
  createElement,
  useContext,
  useMemo,
  type ReactNode,
} from "react";
import type { LanguagePreference, ResolvedLanguage } from "../types/system";
import { en } from "./en";
import { es, type TranslationKey } from "./es";

export type { TranslationKey };

const DICTIONARIES: Record<ResolvedLanguage, Record<TranslationKey, string>> = {
  es,
  en,
};

export function resolveLanguage(
  preference: LanguagePreference,
  systemLocale?: string | null,
): ResolvedLanguage {
  if (preference === "es") return "es";
  if (preference === "en") return "en";

  const candidate =
    (systemLocale && systemLocale.trim()) ||
    (typeof navigator !== "undefined" ? navigator.language : "") ||
    "en";
  return candidate.toLowerCase().startsWith("es") ? "es" : "en";
}

export function formatReplayDurationLabel(secs: number): string {
  if (secs === 300) return "5 min";
  if (secs === 180) return "3 min";
  return "30 s";
}

export function translate(
  lang: ResolvedLanguage,
  key: TranslationKey,
  vars?: Record<string, string | number>,
): string {
  const dict = DICTIONARIES[lang] ?? es;
  let text = dict[key] ?? es[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
  }
  return text;
}

interface I18nContextValue {
  lang: ResolvedLanguage;
  preference: LanguagePreference;
  locale: "es-ES" | "en-US";
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
  setLanguage: (pref: LanguagePreference) => void;
}

const I18nContext = createContext<I18nContextValue>({
  lang: "es",
  preference: "auto",
  locale: "es-ES",
  t: (key, vars) => translate("es", key, vars),
  setLanguage: () => {},
});

export function I18nProvider({
  preference,
  systemLocale,
  onChangePreference,
  children,
}: {
  preference: LanguagePreference;
  systemLocale?: string | null;
  onChangePreference: (pref: LanguagePreference) => void;
  children: ReactNode;
}) {
  const lang = resolveLanguage(preference, systemLocale);
  const value = useMemo<I18nContextValue>(
    () => ({
      lang,
      preference,
      locale: lang === "en" ? "en-US" : "es-ES",
      t: (key, vars) => translate(lang, key, vars),
      setLanguage: onChangePreference,
    }),
    [lang, onChangePreference, preference],
  );

  return createElement(I18nContext.Provider, { value }, children);
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
