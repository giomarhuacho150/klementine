import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useCallback, useState } from "react";
import { useI18n } from "../../i18n";
import type {
  DeepDiagnosticReport,
  DiagnosticActionId,
  DiagnosticFinding,
  DiagnosticProgressEvent,
  FanArbiterSnapshot,
  HardwareState,
  SystemMetrics,
  SystemProfile,
} from "../../types/system";
import { formatInvokeError } from "../../utils/errors";

interface DiagnosticsSectionProps {
  metrics: SystemMetrics;
  profile: SystemProfile | null;
  onSyncHardwareState: (hw: HardwareState) => void;
  onClearActivePreset: () => void;
  onReturnToPortada: () => void;
  onRefreshMetrics: () => Promise<void>;
  onHardwareNotice: (message: string | null) => void;
}

// Conserva el último informe manual ejecutado durante la sesión
let lastManualDiagnosticReport: DeepDiagnosticReport | null = null;

function isInTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function formatReportTime(epochSecs: number, locale: string): string {
  if (!Number.isFinite(epochSecs) || epochSecs <= 0) return "";
  try {
    return new Date(epochSecs * 1000).toLocaleTimeString(locale, {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export function DiagnosticsSection({
  metrics,
  profile,
  onSyncHardwareState,
  onClearActivePreset,
  onReturnToPortada,
  onRefreshMetrics,
  onHardwareNotice,
}: DiagnosticsSectionProps) {
  const { lang, locale, t } = useI18n();
  const [report, setReport] = useState<DeepDiagnosticReport | null>(
    () => lastManualDiagnosticReport,
  );
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState<DiagnosticProgressEvent | null>(null);
  const [actionBusy, setActionBusy] = useState<string | null>(null);

  const formatFindingAreaLabel = (finding: DiagnosticFinding): string => {
    if (finding.id === "memory") return t("diag.areaMemory");
    if (finding.id === "disk") return t("diag.areaDisk");
    return finding.area;
  };

  const formatIssueBadge = (finding: DiagnosticFinding): string => {
    const sev =
      finding.severity === "critical"
        ? t("diag.attention")
        : t("diag.suggestion");
    const shortMetric = finding.metricBadge.split("·")[0]?.trim();
    return shortMetric ? `${sev} · ${shortMetric}` : sev;
  };

  const runScan = useCallback(async () => {
    if (scanning) return;
    setScanning(true);
    setProgress({
      phase: 1,
      totalPhases: 3,
      label: t("diag.scanProgressInit"),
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
        lastManualDiagnosticReport = result;
        setReport(result);
      } else {
        const mockReport: DeepDiagnosticReport = {
          overallScore: 100,
          overallLabel: t("diag.mockOptimal"),
          executiveSummary: t("diag.mockSummary"),
          areaScores: [],
          findings: [],
          exportText: "",
          sampleCount: 3,
          durationMs: 600,
          timestampEpochSecs: Math.floor(Date.now() / 1000),
        };
        lastManualDiagnosticReport = mockReport;
        setReport(mockReport);
      }
    } catch (err) {
      onHardwareNotice(formatInvokeError(err, lang));
    } finally {
      unlisten?.();
      setScanning(false);
      setProgress(null);
    }
  }, [lang, onHardwareNotice, scanning, t]);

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
        onHardwareNotice(t("diag.battery80Applied"));
      } else if (actionId === "apply_gaming_90") {
        onClearActivePreset();
        const hw = await invoke<HardwareState>("set_cpu_limit", {
          mode: "gaming",
          customPct: null,
        });
        onSyncHardwareState(hw);
        onHardwareNotice(t("diag.balancedApplied"));
      } else if (actionId === "set_fans_auto") {
        onClearActivePreset();
        const snap = await invoke<FanArbiterSnapshot>("set_fan_arbiter_mode", {
          request: { mode: "auto", percent: null },
        });
        onSyncHardwareState(snap.hardware);
        onHardwareNotice(t("diag.fansAutoApplied"));
      }
      await onRefreshMetrics();
      void runScan();
    } catch (err) {
      onHardwareNotice(formatInvokeError(err, lang));
    } finally {
      setActionBusy(null);
    }
  };

  const hasBattery =
    metrics.hasBattery ??
    metrics.hardware.hasBattery ??
    (metrics.batteryPercent > 0 || metrics.batteryStatus !== null);

  const score = report?.overallScore ?? 0;
  const reportTime = report
    ? formatReportTime(report.timestampEpochSecs, locale)
    : "";
  const actionableFindings = (report?.findings ?? []).filter(
    (f) => f.severity !== "optimal",
  );
  const optimalFindings = (report?.findings ?? []).filter(
    (f) => f.severity === "optimal",
  );

  const checksOverview = [
    {
      id: "thermal",
      label: t("diag.checkThermal"),
      detail: t("diag.checkThermalDesc"),
    },
    {
      id: "battery",
      label: hasBattery ? t("diag.checkBattery") : t("diag.checkPower"),
      detail: hasBattery
        ? t("diag.checkBatteryDesc")
        : t("diag.checkPowerDesc"),
    },
    {
      id: "storage",
      label: t("diag.checkStorage"),
      detail: t("diag.checkStorageDesc"),
    },
    {
      id: "ready",
      label: t("diag.checkControls"),
      detail: profile?.capabilities.fanControl
        ? t("diag.checkControlsFanDesc")
        : t("diag.checkControlsNoFanDesc"),
    },
  ];

  // Anillo estático SVG (cero animaciones infinitas)
  const ringRadius = 31;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringPct = report ? Math.max(0, Math.min(100, score)) : 0;
  const ringOffset = ringCircumference * (1 - ringPct / 100);
  const ringStroke = !report
    ? "var(--km-track)"
    : score >= 85
      ? "var(--km-accent)"
      : score >= 60
        ? "var(--km-thermal-warm)"
        : "var(--km-thermal-hot)";

  return (
    <div className={`flex flex-col ${!report ? "gap-6 py-2" : "gap-5"}`}>
      {/* Cabecera de revisión manual (sin duplicar métricas en vivo de Portada) */}
      <div
        className={`km-glass-card flex flex-col gap-4 ${
          !report ? "px-6 py-7" : "p-6"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4.5">
            <div className="relative flex h-[74px] w-[74px] shrink-0 items-center justify-center">
              <svg
                width="74"
                height="74"
                viewBox="0 0 76 76"
                aria-hidden="true"
                className="-rotate-90"
              >
                <circle
                  cx="38"
                  cy="38"
                  r={ringRadius}
                  fill="none"
                  stroke="var(--km-track)"
                  strokeWidth="5.5"
                />
                {report ? (
                  <circle
                    cx="38"
                    cy="38"
                    r={ringRadius}
                    fill="none"
                    stroke={ringStroke}
                    strokeWidth="5.5"
                    strokeLinecap="round"
                    strokeDasharray={ringCircumference}
                    strokeDashoffset={ringOffset}
                  />
                ) : null}
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className="km-tabular text-[21px] leading-none font-bold text-[var(--km-text-heading)]">
                  {scanning ? "…" : report ? score : "—"}
                </span>
                <span className="mt-0.5 text-[11.5px] font-medium text-[var(--km-text-muted)]">
                  /100
                </span>
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <h3 className="m-0 text-[18px] font-semibold tracking-[-0.02em] text-[var(--km-text-heading)]">
                {scanning
                  ? t("diag.analyzing")
                  : report
                    ? t("diag.overallStatus", { label: report.overallLabel })
                    : t("diag.onDemandTitle")}
              </h3>
              <p className="m-0 max-w-[460px] text-[13.5px] leading-relaxed text-[var(--km-text-secondary)]">
                {scanning
                  ? progress?.label ?? t("diag.readingSensors")
                  : report
                    ? report.executiveSummary ||
                      (reportTime
                        ? t("diag.lastScanAt", { time: reportTime })
                        : t("diag.scanDone"))
                    : t("diag.onDemandDesc")}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={scanning}
            onClick={() => void runScan()}
            className="km-active-pill matte-press-sm h-10 shrink-0 cursor-pointer rounded-full px-6 text-[14px] font-semibold whitespace-nowrap disabled:opacity-55"
          >
            {scanning
              ? t("diag.scanningBtn")
              : report
                ? t("diag.rescanBtn")
                : t("diag.scanNowBtn")}
          </button>
        </div>

        {scanning ? (
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--km-track)]">
            <div
              className="h-full rounded-full bg-[var(--km-accent)] transition-[width] duration-200"
              style={{ width: `${Math.max(12, progress?.progress ?? 20)}%` }}
            />
          </div>
        ) : null}
      </div>

      {/* Resultados o resumen de comprobaciones */}
      <div
        className={`km-glass-card flex flex-col ${
          !report ? "gap-5 p-6" : "gap-4 p-5.5"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="m-0 text-[15.5px] font-semibold text-[var(--km-text-heading)]">
            {report ? t("diag.resultsTitle") : t("diag.whatItChecks")}
          </h4>
          {reportTime ? (
            <span className="km-tabular text-[12.5px] text-[var(--km-text-muted)]">
              {t("diag.checkedAt", { time: reportTime })}
            </span>
          ) : null}
        </div>

        {!report ? (
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            {checksOverview.map((item) => (
              <div
                key={item.id}
                className="km-subcard flex flex-col gap-1.5 rounded-[14px] px-4.5 py-4.5"
              >
                <span className="text-[14px] font-semibold text-[var(--km-text-heading)]">
                  {item.label}
                </span>
                <p className="m-0 text-[12.5px] leading-relaxed text-[var(--km-text-secondary)]">
                  {item.detail}
                </p>
              </div>
            ))}
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {actionableFindings.length > 0 ? (
              <div className="flex flex-col divide-y divide-[var(--km-divider)] rounded-[15px] border border-[var(--km-border-soft)] bg-[var(--km-subcard-bg)] px-4">
                {actionableFindings.map((finding) => {
                  const areaLabel = formatFindingAreaLabel(finding);
                  const statusTone =
                    finding.severity === "critical"
                      ? "text-[var(--km-danger)]"
                      : "text-[var(--km-thermal-warm)]";

                  return (
                    <div key={finding.id} className="flex flex-col gap-2 py-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <span className="block text-[14.5px] font-semibold text-[var(--km-text-heading)]">
                            {areaLabel}
                          </span>
                          <span className="block text-[13px] text-[var(--km-text-secondary)]">
                            {finding.title}
                          </span>
                        </div>

                        <div className="flex shrink-0 items-center gap-3">
                          <span
                            className={`km-tabular text-[12.5px] font-semibold ${statusTone}`}
                          >
                            {formatIssueBadge(finding)}
                          </span>
                          {finding.actionId && finding.actionLabel ? (
                            <button
                              type="button"
                              disabled={Boolean(actionBusy)}
                              onClick={() =>
                                void handleFindingAction(finding.actionId!)
                              }
                              className="km-active-pill matte-press-sm cursor-pointer rounded-full px-3.5 py-1.5 text-[12.5px] font-semibold whitespace-nowrap disabled:opacity-50"
                            >
                              {actionBusy === finding.actionId
                                ? t("common.applying")
                                : finding.actionLabel}
                            </button>
                          ) : null}
                        </div>
                      </div>

                      {finding.explanation ? (
                        <p className="m-0 text-[13px] leading-relaxed text-[var(--km-text-muted)]">
                          {finding.explanation}
                        </p>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="km-subcard rounded-[14px] px-4 py-3 text-[13.5px] text-[var(--km-text-secondary)]">
                {t("diag.noIssues")}
              </div>
            )}

            {optimalFindings.length > 0 ? (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {optimalFindings.map((finding) => {
                  const areaLabel = formatFindingAreaLabel(finding);
                  return (
                    <div
                      key={finding.id}
                      className="km-subcard flex items-start gap-3 rounded-[14px] px-3.5 py-3"
                    >
                      <span className="km-active-pill mt-0.5 flex h-5.5 w-5.5 shrink-0 items-center justify-center rounded-full">
                        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                          <path
                            d="M3.5 8.5L6.5 11.5L12.5 4.5"
                            stroke="currentColor"
                            strokeWidth="2.1"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="truncate text-[13.5px] font-semibold text-[var(--km-text-heading)]">
                            {areaLabel}
                          </span>
                          <span className="km-tabular shrink-0 text-[12px] font-medium text-[var(--km-accent-text)]">
                            {finding.metricBadge.split("·")[0]?.trim() ||
                              t("diag.good")}
                          </span>
                        </div>
                        <p className="mt-0.5 mb-0 text-[12.5px] leading-relaxed text-[var(--km-text-secondary)]">
                          {finding.title}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
