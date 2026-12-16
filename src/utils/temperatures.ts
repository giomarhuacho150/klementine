export type HumanTempLevel = "Fresca" | "Normal" | "Tibia" | "Alta";

export function getHumanTempLabel(tempC: number): HumanTempLevel {
  const rounded = Math.round(tempC);
  if (rounded < 58) return "Fresca";
  if (rounded <= 74) return "Normal";
  if (rounded <= 84) return "Tibia";
  return "Alta";
}
