import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  DeepDiagnosticReport,
  DiagnosticActionId,
  DiagnosticFinding,
  DiagnosticProgressEvent,
  HardwareState,
  SystemMetrics,
} from "../../types/system";
import { formatInvokeError } from "../../utils/errors";
import { getHumanTempLabel } from "../../utils/temperatures";

interface HealthSectionProps {
  metrics: SystemMetrics;
  autoRunSeq: number;
  onSyncHardwareState: (hw: HardwareState) => void;
  onClearActivePreset: () => void;
  onReturnToPortada: () => void;
  onRefreshMetrics: () => Promise<void>;
  onHardwareNotice: (message: string | null) => void;
}

function isInTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function formatFindingAreaLabel(finding: DiagnosticFinding): string {
  if (finding.id === "memory") return "Memoria";
  if (finding.id === "disk") return "Disco";
  return finding.area;
}

function AreaIcon({ label }: { label: string }) {
  const key = label.toLowerCase();
  if (key.includes("térmic") || key.includes("termic")) {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M14 14.76V5a2 2 0 1 0-4 0v9.76a4 4 0 1 0 4 0Z"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (key.includes("ventil")) {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="2.2" stroke="currentColor" strokeWidth="1.65" />
        <path
          d="M12 9.8C11.1 6.8 11.8 3.8 14 3.8C15.9 3.8 16.9 5.6 15.8 7.7M14.2 12C17.2 11.1 20.2 11.8 20.2 14C20.2 15.9 18.4 16.9 16.3 15.8M12 14.2C12.9 17.2 12.2 20.2 10 20.2C8.1 20.2 7.1 18.4 8.2 16.3M9.8 12C6.8 12.9 3.8 12.2 3.8 10C3.8 8.1 5.6 7.1 7.7 8.2"
          stroke="currentColor"
          strokeWidth="1.55"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (key.includes("bater")) {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="3" y="7" width="16" height="10" rx="2" stroke="currentColor" strokeWidth="1.7" />
        <path d="M21 10.5V13.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }
  if (key.includes("gpu") || key.includes("gráfic")) {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="3.5" y="6.5" width="17" height="11" rx="2.2" stroke="currentColor" strokeWidth="1.7" />
        <circle cx="9.5" cy="12" r="2.2" stroke="currentColor" strokeWidth="1.6" />
        <path d="M15 10H17.5M15 14H17.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }
  if (key.includes("disco")) {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="4" y="5" width="16" height="14" rx="2.5" stroke="currentColor" strokeWidth="1.7" />
        <path d="M4 15H20" stroke="currentColor" strokeWidth="1.5" />
        <circle cx="16.5" cy="17" r="0.9" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="4" y="6" width="16" height="12" rx="2.5" stroke="currentColor" strokeWidth="1.7" />
      <path d="M8 10V14M12 10V14M16 10V14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function formatCompactStatus(finding: DiagnosticFinding): string {
  const sev =
    finding.severity === "critical"
      ? "Crítico"
      : finding.severity === "improvable"
        ? "Mejorable"
        : "Óptimo";
  // Toma la parte más limpia y directa del badge sin saturar la fila
  const shortMetric = finding.metricBadge
    .split("·")[0]
    ?.trim();
  return shortMetric ? `${sev} · ${shortMetric}` : sev;
}

export function HealthSection({
  metrics,
  autoRunSeq,
  onSyncHardwareState,
  onClearActivePreset,
  onReturnToPortada,
  onRefreshMetrics,
  onHardwareNotice,
}: HealthSectionProps) {
  const [report, setReport] = useState<DeepDiagnosticReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState<DiagnosticProgressEvent | null>(null);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const hasScannedOnceRef = useRef(false);

  const runScan = useCallback(async () => {
    if (scanning) return;
    setScanning(true);
    setProgress({
      phase: 1,
      totalPhases: 3,
      label: "Comprobando sensores y batería",
      progress: 18,
    });

    let unlisten: UnlistenFn | null = null;
    try {
      if (isInTauri()) {
        unlisten = await listen<DiagnosticProgressEvent>(
          "klementine://diagnostic-progress",
          (e) => setProgress(e.payload),
        );
        const result = await invoke<DeepDiagnosticReport>("run_deep_diagnostic");
        setReport(result);
      } else {
        setReport({
          overallScore: 100,
          overallLabel: "Óptimo",
          executiveSummary:
            "Todos los sensores principales del equipo están en rangos saludables.",
          areaScores: [],
          findings: [
            {
              id: "thermal",
              area: "Térmica",
              title: "Térmica estable",
              severity: "optimal",
              metricBadge: `${Math.round(metrics.cpuTempC)}°C`,
              explanation: "",
              detailNote: "",
              actionId: null,
              actionLabel: null,
            },
          ],
          exportText: "",
          sampleCount: 3,
          durationMs: 600,
          timestampEpochSecs: Math.floor(Date.now() / 1000),
        });
      }
    } catch (err) {
      onHardwareNotice(formatInvokeError(err));
    } finally {
      unlisten?.();
      setScanning(false);
      setProgress(null);
    }
  }, [metrics.cpuTempC, onHardwareNotice, scanning]);

  useEffect(() => {
    if (!hasScannedOnceRef.current) {
      hasScannedOnceRef.current = true;
      void runScan();
    }
  }, [runScan]);

  useEffect(() => {
    if (autoRunSeq > 0) {
      void runScan();
    }
  }, [autoRunSeq, runScan]);

  const handleFindingAction = async (actionId: DiagnosticActionId) => {
    if (
      actionId === "open_fans_view" ||
      actionId === "open_cpu_view" ||
      actionId === "open_gpu_view"
    ) {
      onReturnToPortada();
      return;
    }

    setActionBusy(actionId);
    try {
      if (actionId === "enable_battery_80") {
        const hw = await invoke<HardwareState>("set_battery_limiter", {
          enabled: true,
        });
        onSyncHardwareState(hw);
        onHardwareNotice("Límite de batería al 80% activado.");
      } else if (actionId === "apply_gaming_90") {
        onClearActivePreset();
        const hw = await invoke<HardwareState>("set_cpu_limit", {
          mode: "gaming",
          customPct: null,
        });
        onSyncHardwareState(hw);
        onHardwareNotice("Perfil Equilibrado (90%) aplicado.");
      } else if (actionId === "set_fans_auto") {
        onClearActivePreset();
        const hw = await invoke<HardwareState>("set_fan_speeds", {
          cpuPct: 0,
          gpuPct: 0,
        });
        onSyncHardwareState(hw);
        onHardwareNotice("Ventiladores ajustados a Auto.");
      }
      await onRefreshMetrics();
      void runScan();
    } catch (err) {
      onHardwareNotice(formatInvokeError(err));
    } finally {
      setActionBusy(null);
    }
  };

  const hasBattery =
    metrics.batteryPercent > 0 || metrics.batteryStatus !== null;
  const batteryHealthLabel =
    metrics.batteryHealthPct !== null
      ? `${metrics.batteryHealthPct}%`
      : hasBattery
        ? `${Math.round(metrics.batteryPercent)}%`
        : "Sin batería";
  const dgpu = metrics.gpuDetail.dedicated;
  const dgpuSuspended =
    metrics.dgpuSuspended || dgpu?.powerState === "suspended";
  const gpuProcessLabel = !dgpu
    ? "Integrada"
    : dgpuSuspended
      ? "Reposo D3cold"
      : `${dgpu.activeApps.length} proceso${dgpu.activeApps.length === 1 ? "" : "s"}`;

  const score = report?.overallScore ?? 0;

  return (
    <div className="flex flex-col gap-4">
      {/* Tarjeta superior de resumen */}
      <div className="km-glass-card flex flex-col gap-4 p-5">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="flex h-15 w-15 shrink-0 flex-col items-center justify-center rounded-full border border-[var(--km-accent-border)] bg-[var(--km-accent-soft)]">
              <span className="font-mono-num text-[19px] leading-none font-bold text-[var(--km-accent-text)]">
                {scanning ? "…" : report ? score : "—"}
              </span>
              <span className="text-[10px] font-medium text-[var(--km-text-muted)]">
                /100
              </span>
            </div>

            <div className="flex flex-col gap-0.5">
              <h3 className="m-0 text-[15.5px] font-semibold text-[var(--km-text-heading)]">
                {scanning
                  ? "Analizando equipo…"
                  : report
                    ? `Estado general: ${report.overallLabel}`
                    : "Diagnóstico en vivo"}
              </h3>
              <p className="m-0 text-[12.5px] text-[var(--km-text-secondary)]">
                {scanning
                  ? "Comprobando sensores y batería"
                  : "Batería, disco, temperatura y gráfica."}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={scanning}
            onClick={() => void runScan()}
            className="km-active-pill matte-press-sm shrink-0 cursor-pointer rounded-full px-3.5 py-1.5 text-[12px] font-medium disabled:opacity-55"
          >
            {scanning ? "Escaneando…" : "Volver a escanear"}
          </button>
        </div>

        {scanning ? (
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--km-track)]">
            <div
              className="h-full rounded-full bg-[var(--km-accent)] transition-[width] duration-300"
              style={{ width: `${Math.max(12, progress?.progress ?? 20)}%` }}
            />
          </div>
        ) : null}

        {/* 4 cajas limpias de métricas */}
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <div className="rounded-[14px] border border-[var(--km-border-soft)] bg-black/15 px-3.5 py-2.5">
            <span className="block text-[11px] text-[var(--km-text-muted)]">
              Batería
            </span>
            <span className="font-mono-num text-[14px] font-semibold text-[var(--km-text-heading)]">
              {batteryHealthLabel}
            </span>
          </div>
          <div className="rounded-[14px] border border-[var(--km-border-soft)] bg-black/15 px-3.5 py-2.5">
            <span className="block text-[11px] text-[var(--km-text-muted)]">
              Disco SSD/NVMe
            </span>
            <span className="font-mono-num text-[14px] font-semibold text-[var(--km-text-heading)]">
              {Math.round(metrics.ssdUsagePercent)}% usado
            </span>
          </div>
          <div className="rounded-[14px] border border-[var(--km-border-soft)] bg-black/15 px-3.5 py-2.5">
            <span className="block text-[11px] text-[var(--km-text-muted)]">
              Térmica CPU
            </span>
            <span className="font-mono-num block text-[14px] leading-tight font-semibold text-[var(--km-text-heading)]">
              {Math.round(metrics.cpuTempC)}°C
            </span>
            <span className="block text-[11px] text-[var(--km-text-muted)]">
              {getHumanTempLabel(metrics.cpuTempC)}
            </span>
          </div>
          <div className="rounded-[14px] border border-[var(--km-border-soft)] bg-black/15 px-3.5 py-2.5">
            <span className="block text-[11px] text-[var(--km-text-muted)]">
              Procesos GPU
            </span>
            <span className="block truncate text-[13.5px] font-semibold text-[var(--km-text-heading)]">
              {gpuProcessLabel}
            </span>
          </div>
        </div>
      </div>

      {/* Una sola tarjeta compacta con filas de 1 línea por área (detalle solo si hay aviso real) */}
      {report && report.findings.length > 0 ? (
        <div className="km-glass-card flex flex-col divide-y divide-[var(--km-divider)] px-5 py-1.5">
          {report.findings.map((finding) => {
            const areaLabel = formatFindingAreaLabel(finding);
            const hasWarning = finding.severity !== "optimal";
            const statusTone =
              finding.severity === "critical"
                ? "text-[var(--km-danger)]"
                : finding.severity === "improvable"
                  ? "text-[var(--km-thermal-warm)]"
                  : "text-[var(--km-text-secondary)]";

            return (
              <div key={finding.id} className="flex flex-col gap-2 py-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/[0.06] text-[var(--km-text-secondary)]">
                      <AreaIcon label={areaLabel} />
                    </span>
                    <span className="truncate text-[13.5px] font-medium text-[var(--km-text-heading)]">
                      {areaLabel}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-2.5">
                    <span
                      className={`font-mono-num text-[12.5px] font-medium ${statusTone}`}
                    >
                      {formatCompactStatus(finding)}
                    </span>
                    {hasWarning && finding.actionId && finding.actionLabel ? (
                      <button
                        type="button"
                        disabled={Boolean(actionBusy)}
                        onClick={() => void handleFindingAction(finding.actionId!)}
                        className="km-active-pill matte-press-sm cursor-pointer rounded-full px-3 py-1 text-[11.5px] font-medium disabled:opacity-50"
                      >
                        {actionBusy === finding.actionId
                          ? "Aplicando…"
                          : finding.actionLabel}
                      </button>
                    ) : null}
                  </div>
                </div>

                {hasWarning && finding.explanation ? (
                  <p className="m-0 pl-9.5 text-[12px] leading-relaxed text-[var(--km-text-secondary)]">
                    {finding.explanation}
                  </p>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
