import type { ResolvedLanguage } from "../types/system";

export function formatInvokeError(
  err: unknown,
  lang: ResolvedLanguage = "es",
): string {
  if (typeof err === "string" && err.trim().length > 0) {
    return err.trim();
  }
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message.trim();
  }
  return lang === "en"
    ? "Could not apply the hardware setting."
    : "No se pudo aplicar el ajuste de hardware.";
}
