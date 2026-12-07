export type HumanTempLevel = "Fresca" | "Normal" | "Tibia" | "Caliente";

export function getHumanTempLabel(tempC: number): HumanTempLevel {
  const rounded = Math.round(tempC);
  if (rounded < 60) return "Fresca";
  if (rounded <= 75) return "Normal";
  if (rounded <= 85) return "Tibia";
  return "Caliente";
}
