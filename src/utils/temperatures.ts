import type { ResolvedLanguage } from "../types/system";

export type HumanTempLevel = "cool" | "normal" | "warm" | "hot";

export function getHumanTempLevel(tempC: number): HumanTempLevel {
  const rounded = Math.round(tempC);
  if (rounded < 58) return "cool";
  if (rounded <= 74) return "normal";
  if (rounded <= 84) return "warm";
  return "hot";
}

export function getHumanTempLabel(
  tempC: number,
  lang: ResolvedLanguage = "es",
): string {
  const level = getHumanTempLevel(tempC);
  if (lang === "en") {
    if (level === "cool") return "Cool";
    if (level === "normal") return "Normal";
    if (level === "warm") return "Warm";
    return "Hot";
  }
  if (level === "cool") return "Fresca";
  if (level === "normal") return "Normal";
  if (level === "warm") return "Tibia";
  return "Alta";
}
