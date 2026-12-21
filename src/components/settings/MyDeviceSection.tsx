import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import type {
  ComponentActionResult,
  ComponentItem,
  ComponentsOverview,
  HardwareState,
  ResolvedLanguage,
  SystemMetrics,
  SystemProfile,
} from "../../types/system";
import { formatInvokeError } from "../../utils/errors";

interface MyDeviceSectionProps {
  metrics: SystemMetrics;
  profile: SystemProfile | null;
  onSyncHardwareState: (hw: HardwareState) => void;
  onSyncProfile: (profile: SystemProfile) => void;
  onOpenLaptopFeedback: (report: string) => void;
  onHardwareNotice: (message: string | null) => void;
}

const VISIBLE_CAPABILITY_IDS = new Set([
  "hardware_helper",
  "linuwu_sense",
  "screen_recorder",
]);

// Caché en memoria durante la sesión para evitar parpadeos al cambiar de pestaña
let cachedCapabilitiesOverview: ComponentsOverview | null = null;
let cachedCapabilitiesLoaded = false;

function isInTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function copyCmd(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

function formatUptime(secs: number | null): string {
  if (secs === null || !Number.isFinite(secs) || secs < 0) return "—";
  const totalMins = Math.floor(secs / 60);
  const days = Math.floor(totalMins / (60 * 24));
  const hours = Math.floor((totalMins % (60 * 24)) / 60);
  const mins = totalMins % 60;
  if (days > 0) return `${days} d ${hours} h`;
  if (hours > 0) return `${hours} h ${mins} min`;
  return `${Math.max(1, mins)} min`;
}

function formatGb(gb: number, lang: ResolvedLanguage): string {
  if (!Number.isFinite(gb) || gb <= 0) return lang === "en" ? "0.0" : "0,0";
  const formatted = gb.toFixed(1);
  return lang === "en" ? formatted : formatted.replace(".", ",");
}

function formatStorageGb(gb: number, lang: ResolvedLanguage): string {
  if (!Number.isFinite(gb) || gb <= 0) return "0 GB";
  if (gb >= 1000) {
    const tb = (gb / 1024).toFixed(2);
    return `${lang === "en" ? tb : tb.replace(".", ",")} TB`;
  }
  return `${Math.round(gb)} GB`;
}

function cleanCpuModel(raw: string): string {
  return raw
    .replace(/^\d+(?:st|nd|rd|th)\s+Gen\s+/i, "")
    .replace(/\s+CPU\s+@.*$/i, "")
    .trim();
}

function shortenHardwareName(raw: string): string {
  return raw
    .replace(/^NVIDIA\s+GeForce\s+/i, "GeForce ")
    .replace(/\s+Laptop\s+GPU$/i, "")
    .replace(/\s+Max-Q\s*\/\s*Mobile$/i, "")
    .replace(/\s+Graphics$/i, "")
    .trim();
}

type LevelBarTone =
  | "cool"
  | "warm"
  | "hot"
  | "battery-healthy"
  | "battery-warm"
  | "battery-hot";

function resolveLevelBarTone(
  value: number,
  variant: "usage" | "battery",
): LevelBarTone {
  if (variant === "battery") {
    if (value < 15) return "battery-hot";
    if (value <= 30) return "battery-warm";
    return "battery-healthy";
  }
  if (value > 85) return "hot";
  if (value >= 65) return "warm";
  return "cool";
}

function LevelGradientBar({
  value,
  variant = "usage",
}: {
  value: number;
  variant?: "usage" | "battery";
}) {
  const clamped = Math.max(0, Math.min(100, Math.round(value)));
  const tone = resolveLevelBarTone(clamped, variant);

  return (
    <div className="km-level-bar-track">
      <div
        data-tone={tone}
        className="km-level-bar-fill"
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}

function DeviceCardIcon({
  kind,
}: {
  kind: "cpu" | "gpu" | "memory" | "battery";
}) {
  switch (kind) {
    case "cpu":
      return (
        <span className="km-device-icon-badge" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
            <rect
              x="7"
              y="7"
              width="10"
              height="10"
              rx="2"
              stroke="currentColor"
              strokeWidth="1.75"
            />
            <path
              d="M10 3.5V7M14 3.5V7M10 17V20.5M14 17V20.5M3.5 10H7M3.5 14H7M17 10H20.5M17 14H20.5"
              stroke="currentColor"
              strokeWidth="1.65"
              strokeLinecap="round"
            />
          </svg>
        </span>
      );
    case "gpu":
      return (
        <span className="km-device-icon-badge" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
            <rect
              x="3.5"
              y="6"
              width="17"
              height="11"
              rx="2.3"
              stroke="currentColor"
              strokeWidth="1.75"
            />
            <circle
              cx="9.5"
              cy="11.5"
              r="2.4"
              stroke="currentColor"
              strokeWidth="1.6"
            />
            <path
              d="M14.5 9.8H17.5M14.5 13.2H17.5M7 17V19.5M13 17V19.5"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          </svg>
        </span>
      );
    case "memory":
      return (
        <span className="km-device-icon-badge" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
            <rect
              x="4"
              y="5"
              width="16"
              height="5.5"
              rx="1.8"
              stroke="currentColor"
              strokeWidth="1.7"
            />
            <rect
              x="4"
              y="13.5"
              width="16"
              height="5.5"
              rx="1.8"
              stroke="currentColor"
              strokeWidth="1.7"
            />
            <path
              d="M7.5 7.75H9.5M7.5 16.25H11"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
            />
          </svg>
        </span>
      );
    case "battery":
      return (
        <span className="km-device-icon-badge" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
            <rect
              x="3.5"
              y="7"
              width="15.5"
              height="10"
              rx="2.2"
              stroke="currentColor"
              strokeWidth="1.75"
            />
            <path
              d="M21 10.2V13.8"
              stroke="currentColor"
              strokeWidth="1.85"
              strokeLinecap="round"
            />
            <path
              d="M7 10.2V13.8M10.5 10.2V13.8M14 10.2V13.8"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
            />
          </svg>
        </span>
      );
  }
}

export function MyDeviceSection({
  metrics,
  profile,
  onSyncHardwareState,
  onSyncProfile,
  onOpenLaptopFeedback,
  onHardwareNotice,
}: MyDeviceSectionProps) {
  const { lang, t } = useI18n();
  const [overview, setOverview] = useState<ComponentsOverview | null>(
    () => cachedCapabilitiesOverview,
  );
  const [loading, setLoading] = useState(() => !cachedCapabilitiesLoaded);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [supportReportBusy, setSupportReportBusy] = useState(false);

  const formatCapabilityName = (item: ComponentItem): string => {
    if (item.id === "hardware_helper") return t("device.capHelperName");
    if (item.id === "linuwu_sense") return t("device.capFanName");
    if (item.id === "screen_recorder") return t("device.capRecName");
    return item.name;
  };

  const formatCapabilityHint = (item: ComponentItem): string => {
    if (item.id === "hardware_helper") return t("device.capHelperHint");
    if (item.id === "linuwu_sense") return t("device.capFanHint");
    if (item.id === "screen_recorder") return t("device.capRecHint");
    return item.summary;
  };

  const formatCapabilityStatus = (item: ComponentItem): string => {
    if (item.status === "installed") return t("common.ready");
    if (item.status === "action_required") return t("common.update");
    return t("common.available");
  };

  const formatBatteryStatus = (
    status: string | null,
    pct: number,
    batteryLimiter: boolean,
  ): string => {
    if (!status) return t("system.pluggedIn");
    const lower = status.trim().toLowerCase();
    if (lower.includes("discharging")) return t("device.usingBattery");
    if (lower.includes("not charging")) return t("system.pluggedIn");
    if (batteryLimiter && pct >= 79) return t("system.pluggedIn");
    if (lower.includes("charging")) return t("device.charging");
    if (lower.includes("full")) return t("device.fullCharge");
    return status;
  };

  const loadCapabilities = useCallback(async () => {
    setLoading(true);
    try {
      if (isInTauri()) {
        const data = await invoke<ComponentsOverview>("get_components_status");
        cachedCapabilitiesOverview = data;
        cachedCapabilitiesLoaded = true;
        setOverview(data);
      } else {
        cachedCapabilitiesOverview = null;
        cachedCapabilitiesLoaded = true;
        setOverview(null);
      }
    } catch (err) {
      onHardwareNotice(formatInvokeError(err, lang));
    } finally {
      setLoading(false);
    }
  }, [lang, onHardwareNotice]);

  useEffect(() => {
    if (!cachedCapabilitiesLoaded) {
      void loadCapabilities();
    }
  }, [loadCapabilities]);

  const handleRunAction = async (item: ComponentItem) => {
    if (!item.actionKind || busyId) return;

    if (item.actionKind === "open_url" && item.actionUrl) {
      try {
        if (isInTauri()) {
          await invoke("open_external_url", { url: item.actionUrl });
        } else {
          window.open(item.actionUrl, "_blank", "noopener,noreferrer");
        }
      } catch (err) {
        onHardwareNotice(formatInvokeError(err, lang));
      }
      return;
    }

    const commandMap: Record<string, string> = {
      install_helper: "install_hardware_helper",
      install_linuwu: "install_linuwu_sense",
      install_recorder: "install_screen_recorder_stack",
    };

    const cmd = commandMap[item.actionKind];
    if (!cmd) return;

    setBusyId(item.id);
    try {
      const result = await invoke<ComponentActionResult>(cmd);
      cachedCapabilitiesOverview = result.overview;
      cachedCapabilitiesLoaded = true;
      setOverview(result.overview);
      onSyncHardwareState(result.hardware);
      onSyncProfile(result.profile);
      onHardwareNotice(result.message);
    } catch (err) {
      onHardwareNotice(formatInvokeError(err, lang));
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenSupportReport = async () => {
    if (supportReportBusy) return;
    if (!isInTauri()) {
      onHardwareNotice(t("common.desktopOnly"));
      return;
    }
    setSupportReportBusy(true);
    try {
      const report = await invoke<string>("generate_hardware_support_report");
      onOpenLaptopFeedback(report);
    } catch (err) {
      onHardwareNotice(formatInvokeError(err, lang));
    } finally {
      setSupportReportBusy(false);
    }
  };

  const visibleItems = (overview?.components ?? []).filter((item) =>
    VISIBLE_CAPABILITY_IDS.has(item.id),
  );

  const deviceModel =
    profile?.modelName || metrics.productName || t("common.linuxDevice");
  const distroLabel = profile?.distroName || overview?.distroName || "Linux";
  const desktopLabel = profile?.desktopEnv ? ` · ${profile.desktopEnv}` : "";
  const uptimeText = formatUptime(metrics.uptimeSecs);

  const cpuModel = cleanCpuModel(
    metrics.cpuDetail.modelName || profile?.cpuModel || t("device.processor"),
  );
  const cpuCores = metrics.cpuDetail.physicalCores || profile?.cpuPhysicalCores || 0;
  const cpuThreads =
    metrics.cpuDetail.logicalThreads || profile?.cpuLogicalThreads || 0;
  const cpuMaxFreq =
    metrics.cpuDetail.maxFreqGhz > 0
      ? t("device.upToGhz", { ghz: metrics.cpuDetail.maxFreqGhz.toFixed(2) })
      : metrics.cpuFreqGhz > 0
        ? `${metrics.cpuFreqGhz.toFixed(2)} GHz`
        : "—";

  const dgpu = metrics.gpuDetail.dedicated;
  const igpu = metrics.gpuDetail.integrated;
  const dgpuSuspended =
    metrics.dgpuSuspended || dgpu?.powerState === "suspended";
  const hasVramMetrics = Boolean(dgpu && dgpu.vramTotalMb > 0);
  const vramPct =
    dgpu && dgpu.vramTotalMb > 0 && !dgpuSuspended
      ? Math.max(
          0,
          Math.min(100, Math.round((dgpu.vramUsedMb / dgpu.vramTotalMb) * 100)),
        )
      : 0;

  const ramTotal = metrics.ramTotalGb > 0 ? metrics.ramTotalGb : 0;
  const ramAvailable =
    typeof metrics.ramAvailableGb === "number" &&
    Number.isFinite(metrics.ramAvailableGb) &&
    metrics.ramAvailableGb > 0
      ? metrics.ramAvailableGb
      : Math.max(0, ramTotal - metrics.ramUsedGb);
  const ramPct =
    ramTotal > 0 ? Math.round((metrics.ramUsedGb / ramTotal) * 100) : 0;

  const diskTotalGb = metrics.diskTotalGb ?? metrics.ssdTotalGb ?? 0;
  const diskFreeGb =
    typeof metrics.diskFreeGb === "number" &&
    Number.isFinite(metrics.diskFreeGb) &&
    metrics.diskFreeGb >= 0 &&
    diskTotalGb > 0
      ? metrics.diskFreeGb
      : Math.max(0, diskTotalGb - (metrics.ssdUsedGb ?? 0));
  const diskUsedGb =
    typeof metrics.ssdUsedGb === "number" &&
    Number.isFinite(metrics.ssdUsedGb) &&
    metrics.ssdUsedGb > 0
      ? metrics.ssdUsedGb
      : Math.max(0, diskTotalGb - diskFreeGb);
  const diskPct = Math.round(metrics.ssdUsagePercent);

  const hasBattery =
    metrics.hasBattery ??
    metrics.hardware.hasBattery ??
    (metrics.batteryPercent > 0 || metrics.batteryStatus !== null);
  const healthPct = metrics.batteryHealthPct;
  const batteryLevelPct = hasBattery
    ? Math.max(0, Math.min(100, Math.round(metrics.batteryPercent)))
    : 0;

  return (
    <div className="flex flex-col gap-5">
      {/* Cabecera hero del equipo */}
      <div className="km-glass-card km-device-hero flex flex-wrap items-center justify-between gap-4 px-5.5 py-5">
        <div className="flex min-w-0 items-center gap-4">
          <div className="km-device-hero-icon flex h-12 w-12 shrink-0 items-center justify-center rounded-[15px] text-[var(--km-accent-text)]">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <rect x="3" y="4.5" width="18" height="12" rx="2.2" stroke="currentColor" strokeWidth="1.75" />
              <path d="M2 19.5H22" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
            </svg>
          </div>
          <div className="min-w-0">
            <h3 className="m-0 truncate text-[18.5px] leading-tight font-semibold tracking-[-0.02em] text-[var(--km-text-heading)]">
              {deviceModel}
            </h3>
            <p className="mt-0.5 mb-0 truncate text-[13.5px] text-[var(--km-text-secondary)]">
              {distroLabel}
              {desktopLabel}
            </p>
          </div>
        </div>

        <span className="km-subcard km-tabular shrink-0 rounded-full px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--km-text-primary)]">
          {t("device.uptime", { time: uptimeText })}
        </span>
      </div>

      {/* Ficha técnica clara (2×2 con iconos suaves y barras de gradiente reactivo) */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {/* Procesador */}
        <div className="km-glass-card flex flex-col justify-between gap-3.5 p-5">
          <div className="flex items-start gap-3">
            <DeviceCardIcon kind="cpu" />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-[12.5px] font-medium text-[var(--km-text-muted)]">
                {t("device.processor")}
              </span>
              <span
                title={cpuModel}
                className="truncate text-[15px] font-semibold text-[var(--km-text-heading)]"
              >
                {cpuModel}
              </span>
            </div>
          </div>

          <div className="km-tabular flex items-center justify-between gap-2 border-t border-[var(--km-divider)] pt-2.5 text-[13px] text-[var(--km-text-secondary)]">
            <span>
              {cpuCores > 0
                ? t("device.coresThreads", {
                    cores: cpuCores,
                    threads: cpuThreads,
                  })
                : t("device.systemProcessor")}
            </span>
            <span className="text-[var(--km-text-muted)]">{cpuMaxFreq}</span>
          </div>
        </div>

        {/* Gráficas (con barra VRAM reactiva y W) */}
        <div className="km-glass-card flex flex-col justify-between gap-3.5 p-5">
          <div className="flex items-start gap-3">
            <DeviceCardIcon kind="gpu" />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-[12.5px] font-medium text-[var(--km-text-muted)]">
                {t("device.graphics")}
              </span>
              <span className="truncate text-[15px] font-semibold text-[var(--km-text-heading)]">
                {dgpu
                  ? shortenHardwareName(dgpu.name)
                  : igpu
                    ? shortenHardwareName(igpu.name)
                    : t("device.systemGpu")}
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-2 border-t border-[var(--km-divider)] pt-2.5 text-[13px] text-[var(--km-text-secondary)]">
            {dgpu ? (
              <div className="flex flex-col gap-1.5">
                <div className="km-tabular flex items-center justify-between gap-2">
                  <span>
                    {dgpuSuspended
                      ? t("gpu.sleepZeroW")
                      : dgpu.vramTotalMb > 0
                        ? `VRAM ${(dgpu.vramUsedMb / 1024).toFixed(1)} / ${Math.round(dgpu.vramTotalMb / 1024)} GB`
                        : t("gpu.active")}
                  </span>
                  <span className="font-medium text-[var(--km-text-primary)]">
                    {dgpuSuspended
                      ? "0 W"
                      : dgpu.powerW > 0
                        ? `${Math.round(dgpu.powerW)} W`
                        : "—"}
                  </span>
                </div>
                {hasVramMetrics ? (
                  <LevelGradientBar value={vramPct} variant="usage" />
                ) : null}
              </div>
            ) : null}
            {igpu ? (
              <span className="truncate text-[12.5px] text-[var(--km-text-muted)]">
                {dgpu
                  ? t("device.integratedPrefix", {
                      name: shortenHardwareName(igpu.name),
                    })
                  : t("device.integratedGpu")}
              </span>
            ) : null}
          </div>
        </div>

        {/* Memoria y Almacenamiento */}
        <div className="km-glass-card flex flex-col gap-3.5 p-5">
          <div className="flex items-start gap-3">
            <DeviceCardIcon kind="memory" />
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-[13px]">
                <span className="font-semibold text-[var(--km-text-heading)]">
                  {t("device.ram")}
                </span>
                <span className="km-tabular text-[var(--km-text-secondary)]">
                  {ramTotal > 0
                    ? t("device.ramDetail", {
                        used: formatGb(metrics.ramUsedGb, lang),
                        total: Math.round(ramTotal),
                        free: formatGb(ramAvailable, lang),
                      })
                    : "—"}
                </span>
              </div>
              <LevelGradientBar value={ramPct} variant="usage" />
            </div>
          </div>

          <div className="flex flex-col gap-1.5 border-t border-[var(--km-divider)] pt-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-[13px]">
              <span className="font-semibold text-[var(--km-text-heading)]">
                {t("device.mainDisk")}
              </span>
              <span className="km-tabular text-[var(--km-text-secondary)]">
                {diskTotalGb > 0
                  ? t("device.diskDetail", {
                      used: formatStorageGb(diskUsedGb, lang),
                      total: formatStorageGb(diskTotalGb, lang),
                      free: formatStorageGb(diskFreeGb, lang),
                    })
                  : t("device.diskUsedPct", { pct: diskPct })}
              </span>
            </div>
            <LevelGradientBar value={diskPct} variant="usage" />
          </div>
        </div>

        {/* Batería (carga reactiva, salud % y ciclos) */}
        <div className="km-glass-card flex flex-col justify-between gap-3.5 p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-3">
              <DeviceCardIcon kind="battery" />
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[12.5px] font-medium text-[var(--km-text-muted)]">
                  {t("device.battery")}
                </span>
                <span className="truncate text-[15px] font-semibold text-[var(--km-text-heading)]">
                  {hasBattery
                    ? formatBatteryStatus(
                        metrics.batteryStatus,
                        batteryLevelPct,
                        metrics.hardware.batteryLimiter,
                      )
                    : t("device.directPower")}
                </span>
              </div>
            </div>
            <span className="km-tabular shrink-0 text-[19px] leading-tight font-bold text-[var(--km-text-heading)]">
              {hasBattery ? `${batteryLevelPct}%` : t("system.acShort")}
            </span>
          </div>

          <div className="flex flex-col gap-2">
            {hasBattery ? (
              <LevelGradientBar value={batteryLevelPct} variant="battery" />
            ) : null}
            <div className="km-tabular flex items-center justify-between gap-2 text-[12.5px] text-[var(--km-text-secondary)]">
              <span>
                {healthPct !== null
                  ? t("device.healthPct", { pct: healthPct })
                  : hasBattery
                    ? t("device.healthUnknown")
                    : t("device.noInternalBattery")}
              </span>
              {typeof metrics.batteryCycles === "number" &&
              metrics.batteryCycles > 0 ? (
                <span className="text-[var(--km-text-muted)]">
                  {t("device.cycles", { count: metrics.batteryCycles })}
                </span>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {/* Capacidades compactas cacheadas */}
      <div className="km-glass-card flex flex-col gap-3.5 p-5">
        <div className="flex items-center justify-between gap-3">
          <h3 className="m-0 text-[15.5px] font-semibold text-[var(--km-text-heading)]">
            {t("device.capabilities")}
          </h3>

          <button
            type="button"
            disabled={loading || Boolean(busyId)}
            onClick={() => void loadCapabilities()}
            className="km-chip matte-press-sm cursor-pointer rounded-full border border-[var(--km-border-soft)] px-3.5 py-1 text-[12.5px] font-medium text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)] disabled:opacity-50"
          >
            {loading ? t("device.checking") : t("device.refresh")}
          </button>
        </div>

        {loading && !overview ? (
          <div className="py-4 text-center text-[13px] text-[var(--km-text-secondary)]">
            {t("device.checkingCaps")}
          </div>
        ) : !overview ? (
          <div className="py-4 text-center text-[13px] text-[var(--km-text-secondary)]">
            {t("common.desktopOnly")}
          </div>
        ) : (
          <div className="flex flex-col divide-y divide-[var(--km-divider)] rounded-[15px] border border-[var(--km-border-soft)] bg-[var(--km-subcard-bg)] px-4">
            {visibleItems.map((item) => {
              const isBusy = busyId === item.id;
              const statusTone =
                item.status === "installed"
                  ? "text-[var(--km-accent-text)]"
                  : item.status === "action_required"
                    ? "text-[var(--km-thermal-warm)]"
                    : "text-[var(--km-text-muted)]";

              return (
                <div
                  key={item.id}
                  className="flex flex-col gap-2.5 py-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <span className="block text-[14px] font-semibold text-[var(--km-text-heading)]">
                        {formatCapabilityName(item)}
                      </span>
                      <span className="mt-0.5 block text-[12.5px] text-[var(--km-text-secondary)]">
                        {formatCapabilityHint(item)}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-3">
                      <span className={`text-[12.5px] font-semibold ${statusTone}`}>
                        {formatCapabilityStatus(item)}
                      </span>
                      {item.actionLabel && item.actionKind ? (
                        <button
                          type="button"
                          disabled={Boolean(busyId)}
                          onClick={() => void handleRunAction(item)}
                          className="km-active-pill matte-press-sm h-8 cursor-pointer rounded-full px-3.5 text-[12.5px] font-semibold whitespace-nowrap disabled:opacity-50"
                        >
                          {isBusy
                            ? t("common.applying")
                            : item.status === "action_required"
                              ? t("common.update")
                              : lang === "en"
                                ? t("general.install")
                                : item.actionLabel}
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {item.status !== "installed" && item.guidanceCommand ? (
                    <div className="flex items-center justify-between gap-2 rounded-[10px] border border-[var(--km-border-soft)] bg-black/15 px-3 py-1.5">
                      <code className="km-code-mono min-w-0 flex-1 truncate text-[11.5px] text-[var(--km-text-secondary)]">
                        {item.guidanceCommand}
                      </code>
                      <button
                        type="button"
                        onClick={async () => {
                          if (await copyCmd(item.guidanceCommand!)) {
                            setCopiedId(item.id);
                            window.setTimeout(() => setCopiedId(null), 2000);
                          }
                        }}
                        className="km-chip matte-press-sm shrink-0 cursor-pointer rounded-full px-2.5 py-0.5 text-[11.5px] text-[var(--km-text-primary)]"
                      >
                        {copiedId === item.id ? t("common.copied") : t("common.copy")}
                      </button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Informe técnico anónimo conectado al modal de correo */}
      <div className="km-glass-card flex flex-wrap items-center justify-between gap-4 p-5">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-[14.5px] font-semibold text-[var(--km-text-heading)]">
            {t("device.supportTitle")}
          </span>
          <span className="text-[13px] text-[var(--km-text-secondary)]">
            {t("device.supportDesc")}
          </span>
        </div>

        <button
          type="button"
          disabled={supportReportBusy}
          onClick={() => void handleOpenSupportReport()}
          className="km-active-pill matte-press-sm flex h-9 shrink-0 cursor-pointer items-center gap-2 rounded-full px-4 text-[13px] font-semibold whitespace-nowrap transition-colors disabled:opacity-55"
        >
          <span>
            {supportReportBusy
              ? t("device.supportGenerating")
              : t("device.supportBtn")}
          </span>
        </button>
      </div>
    </div>
  );
}
