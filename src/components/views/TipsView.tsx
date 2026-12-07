import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  DeepDiagnosticReport,
  DiagnosticActionId,
  DiagnosticFinding,
  DiagnosticProgressEvent,
  FindingSeverity,
  HardwareState,
  NavTab,
  SystemMetrics,
  SystemProfile,
} from "../../types/system";
import { formatInvokeError } from "../HardwarePanel";
import { PillCapsule, SurfaceCard } from "../ui/SurfaceCard";
import { MatteProgressBar } from "../ui/MatteProgressBar";
import { ScrollableView } from "../ui/ScrollableView";

interface TipsViewProps {
  metrics: SystemMetrics;
  profile: SystemProfile | null;
  autoRunDiagnosticSeq?: number;
  onNavigateTab: (tab: NavTab) => void;
  onHardwareNotice: (message: string | null) => void;
  onRefreshMetrics: () => Promise<void>;
}

interface GuideItem {
  id: string;
  tag: string;
  title: string;
  body: string;
  footnote: string;
}

type DiagnosticPhase = "idle" | "running" | "done";

const DIAGNOSTIC_PHASES = [
  { id: 0, short: "Térmica y CPU", label: "Midiendo térmica y CPU…" },
  { id: 1, short: "Ventilación y batería", label: "Evaluando ventilación y batería…" },
  { id: 2, short: "Memoria, disco y GPU", label: "Analizando memoria, disco y GPU…" },
];

const ESSENTIAL_GUIDES: GuideItem[] = [
  {
    id: "thermal-posture",
    tag: "Térmica",
    title: "Superficie y flujo de aire",
    body: "Usa una base rígida y eleva 2–3 cm la parte trasera para despejar las rejillas y bajar hasta 8 °C.",
    footnote: "Mejora · -5 °C a -8 °C",
  },
  {
    id: "dust-maintenance",
    tag: "Mantenimiento",
    title: "Limpieza de filtros y pasta",
    body: "Limpia las entradas con aire comprimido cada 6 meses y renueva pasta térmica si sube el reposo.",
    footnote: "Rutina · Cada 6 meses",
  },
  {
    id: "power-profiles",
    tag: "Perfiles",
    title: "Eco, Gaming 90% y Turbo 100%",
    body: "Eco para silencio y batería, Gaming 90% para jugar fresco y Turbo 100% solo para compilar o renderizar.",
    footnote: "Equilibrio · Gaming 90%",
  },
  {
    id: "smart-fans",
    tag: "Ventilación",
    title: "Auto frente a Manual",
    body: "Deja Auto a diario y usa Manual al 60%–80% en sesiones largas sin forzar las turbinas al 100%.",
    footnote: "Sesiones largas · 60%–80%",
  },
];

async function copyReportText(text: string): Promise<boolean> {
  try {
    if (
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === "function"
    ) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback for WebKitGTK
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

function buildFallbackReport(metrics: SystemMetrics): DeepDiagnosticReport {
  const cpuTemp = Math.round(metrics.cpuTempC);
  const ramPct =
    metrics.ramTotalGb > 0
      ? Math.round((metrics.ramUsedGb / metrics.ramTotalGb) * 100)
      : 0;
  const dgpu = metrics.gpuDetail.dedicated;
  const dgpuSuspended =
    metrics.dgpuSuspended || dgpu?.powerState === "suspended";

  return {
    overallScore: 88,
    overallLabel: "Muy bueno",
    executiveSummary:
      "Diagnóstico ejecutado en modo vista previa del navegador. Ejecuta Klementine en escritorio para muestrear sensores nativos del kernel Linux.",
    areaScores: [
      { id: "thermal", label: "Térmica", score: 92, status: `${cpuTemp}°C · estable` },
      {
        id: "ventilation",
        label: "Ventilación",
        score: 94,
        status: `${metrics.fansRpm[0] ?? 0} RPM · ${metrics.hardware.fanMode}`,
      },
      {
        id: "battery",
        label: "Batería",
        score: metrics.hardware.batteryLimiter ? 95 : 80,
        status: `${metrics.batteryPercent}%`,
      },
      {
        id: "memory_disk",
        label: "Memoria y Disco",
        score: 86,
        status: `RAM ${ramPct}% · Disco ${metrics.ssdUsagePercent}%`,
      },
      {
        id: "gpu",
        label: "GPU",
        score: dgpuSuspended ? 100 : 80,
        status: dgpuSuspended ? "D3cold · 0 W" : "Activa",
      },
    ],
    findings: [
      {
        id: "thermal",
        area: "Térmica",
        title: "Térmica fresca y estable",
        severity: "optimal",
        metricBadge: `CPU ${cpuTemp}°C · estable`,
        explanation:
          "Temperaturas dentro del margen seguro para sesiones continuas.",
        detailNote: "Vista previa sin kernel local",
        actionId: null,
        actionLabel: null,
      },
    ],
    exportText: `Klementine — Diagnóstico profundo (${metrics.productName})\nPuntuación global: 88/100 (Muy bueno)`,
    sampleCount: 3,
    durationMs: 2500,
    timestampEpochSecs: Math.floor(Date.now() / 1000),
  };
}

function isMotionReduced(): boolean {
  if (typeof document === "undefined") return false;
  if (document.documentElement.classList.contains("reduce-motion")) return true;
  if (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  ) {
    return true;
  }
  return false;
}

function ScoreRing({
  score,
  scanning = false,
  scanProgress = 0,
  animateKey = 0,
}: {
  score: number;
  scanning?: boolean;
  scanProgress?: number;
  animateKey?: number;
}) {
  const target = Math.max(0, Math.min(100, Math.round(score)));
  const [animatedScore, setAnimatedScore] = useState<number>(() =>
    scanning || !isMotionReduced() ? 0 : target,
  );

  useEffect(() => {
    if (scanning) {
      setAnimatedScore(0);
      return;
    }

    if (isMotionReduced()) {
      setAnimatedScore(target);
      return;
    }

    let rafId = 0;
    const durationMs = 760;
    const start = performance.now();

    setAnimatedScore(0);

    const tick = (now: number) => {
      const elapsed = now - start;
      const t = Math.min(1, elapsed / durationMs);
      // Cubic ease-out suave
      const eased = 1 - Math.pow(1 - t, 3);
      setAnimatedScore(Math.round(target * eased));
      if (t < 1) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [target, scanning, animateKey]);

  const size = 108;
  const center = size / 2;
  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  const clampedDisplay = Math.max(0, Math.min(100, animatedScore));
  const dashOffset = circumference * (1 - clampedDisplay / 100);
  const strokeColor =
    !scanning && target < 55 ? "var(--km-thermal-warm)" : "var(--km-accent)";
  const scanArcLength = circumference * 0.28;

  return (
    <div className="relative flex h-[clamp(88px,7.5vw,108px)] w-[clamp(88px,7.5vw,108px)] shrink-0 items-center justify-center">
      {scanning ? (
        <span
          aria-hidden="true"
          style={{ borderColor: "var(--km-accent)" }}
          className="km-scan-wave pointer-events-none absolute inset-1.5 rounded-full border"
        />
      ) : null}

      <svg
        viewBox={`0 0 ${size} ${size}`}
        className={`h-full w-full ${scanning ? "" : "-rotate-90"}`}
        aria-hidden="true"
      >
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke="var(--km-track)"
          strokeWidth="5.5"
          style={{ transition: "stroke 350ms ease" }}
        />

        {scanning ? (
          <circle
            cx={center}
            cy={center}
            r={radius}
            fill="none"
            stroke="var(--km-accent)"
            strokeWidth="5.5"
            strokeLinecap="round"
            strokeDasharray={`${scanArcLength.toFixed(2)} ${(circumference - scanArcLength).toFixed(2)}`}
            className="km-scan-arc"
          />
        ) : (
          <circle
            cx={center}
            cy={center}
            r={radius}
            fill="none"
            stroke={strokeColor}
            strokeWidth="5.5"
            strokeLinecap="round"
            strokeDasharray={circumference.toFixed(2)}
            strokeDashoffset={dashOffset.toFixed(2)}
            style={{
              transition:
                "stroke-dashoffset 140ms linear, stroke 350ms ease",
            }}
          />
        )}
      </svg>

      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
        {scanning ? (
          <>
            <span className="font-mono-num text-[clamp(1.2rem,1.55vw,1.65rem)] leading-none font-light tracking-[-0.02em] text-[var(--km-text-heading)]">
              {Math.round(scanProgress)}%
            </span>
            <span className="mt-1 text-[clamp(8.5px,0.68vw,9.5px)] tracking-wider text-[var(--km-text-faint)] uppercase">
              Escaneo
            </span>
          </>
        ) : (
          <>
            <span className="font-mono-num text-[clamp(1.45rem,1.9vw,2rem)] leading-none font-light tracking-[-0.03em] text-[var(--km-text-heading)]">
              {clampedDisplay}
            </span>
            <span className="font-mono-num mt-0.5 text-[clamp(9.5px,0.72vw,10.5px)] text-[var(--km-text-faint)]">
              / 100
            </span>
          </>
        )}
      </div>
    </div>
  );
}

function SeverityDot({ severity }: { severity: FindingSeverity }) {
  return (
    <span
      style={
        severity === "critical"
          ? { backgroundColor: "var(--km-thermal-warm)" }
          : undefined
      }
      className={`h-2 w-2 shrink-0 rounded-full ${
        severity === "optimal"
          ? "bg-[var(--km-accent)] opacity-85"
          : severity === "improvable"
            ? "bg-[var(--km-text-strong)]"
            : "ring-2 ring-[var(--km-border-hover)]"
      }`}
    />
  );
}

function severityLabel(severity: FindingSeverity): string {
  if (severity === "critical") return "Crítico";
  if (severity === "improvable") return "Mejorable";
  return "Óptimo";
}

function isNavigationAction(actionId: DiagnosticActionId): boolean {
  return (
    actionId === "open_gpu_view" ||
    actionId === "open_cpu_view" ||
    actionId === "open_fans_view"
  );
}

export function TipsView({
  metrics,
  profile,
  autoRunDiagnosticSeq = 0,
  onNavigateTab,
  onHardwareNotice,
  onRefreshMetrics,
}: TipsViewProps) {
  const [phase, setPhase] = useState<DiagnosticPhase>("idle");
  const [progressPhase, setProgressPhase] = useState(0);
  const [progressPct, setProgressPct] = useState(0);
  const [progressLabel, setProgressLabel] = useState(DIAGNOSTIC_PHASES[0].label);
  const [report, setReport] = useState<DeepDiagnosticReport | null>(null);
  const [lastRunAt, setLastRunAt] = useState<Date | null>(null);
  const [busyActionKey, setBusyActionKey] = useState<string | null>(null);
  const [appliedFindingIds, setAppliedFindingIds] = useState<Record<string, boolean>>({});
  const [copied, setCopied] = useState(false);

  const runningRef = useRef(false);
  const lastAutoSeqRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const runDeepDiagnostic = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    setPhase("running");
    setProgressPhase(0);
    setProgressPct(12);
    setProgressLabel(DIAGNOSTIC_PHASES[0].label);
    setAppliedFindingIds({});

    let unlisten: UnlistenFn | null = null;
    const inTauri =
      typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

    try {
      if (inTauri) {
        unlisten = await listen<DiagnosticProgressEvent>(
          "diagnostic-progress",
          (event) => {
            const payload = event.payload;
            setProgressPhase(payload.phase);
            setProgressPct(payload.progress);
            if (payload.label) {
              setProgressLabel(payload.label);
            }
          },
        );

        const result = await invoke<DeepDiagnosticReport>("run_deep_diagnostic");
        setReport(result);
        setProgressPct(100);
        setLastRunAt(new Date());
        setPhase("done");
        void onRefreshMetrics();
      } else {
        // Fallback preview mode outside Tauri
        await new Promise((r) => window.setTimeout(r, 750));
        setProgressPhase(1);
        setProgressPct(55);
        setProgressLabel(DIAGNOSTIC_PHASES[1].label);
        await new Promise((r) => window.setTimeout(r, 750));
        setProgressPhase(2);
        setProgressPct(88);
        setProgressLabel(DIAGNOSTIC_PHASES[2].label);
        await new Promise((r) => window.setTimeout(r, 600));
        setReport(buildFallbackReport(metrics));
        setProgressPct(100);
        setLastRunAt(new Date());
        setPhase("done");
      }
    } catch (err) {
      setPhase(report ? "done" : "idle");
      onHardwareNotice(formatInvokeError(err));
    } finally {
      if (unlisten) {
        unlisten();
      }
      runningRef.current = false;
    }
  }, [metrics, onHardwareNotice, onRefreshMetrics, report]);

  useEffect(() => {
    if (
      autoRunDiagnosticSeq > 0 &&
      autoRunDiagnosticSeq !== lastAutoSeqRef.current
    ) {
      lastAutoSeqRef.current = autoRunDiagnosticSeq;
      void runDeepDiagnostic();
    }
  }, [autoRunDiagnosticSeq, runDeepDiagnostic]);

  const handleFindingAction = async (finding: DiagnosticFinding) => {
    const actionId = finding.actionId;
    if (!actionId) return;

    if (actionId === "open_gpu_view") {
      onNavigateTab("GPU");
      return;
    }
    if (actionId === "open_cpu_view") {
      onNavigateTab("CPU");
      return;
    }
    if (actionId === "open_fans_view") {
      onNavigateTab("Ventiladores");
      return;
    }

    setBusyActionKey(finding.id);
    try {
      if (actionId === "enable_battery_80") {
        await invoke<HardwareState>("set_battery_limiter", { enabled: true });
        onHardwareNotice("Limitador de batería al 80% activado.");
      } else if (actionId === "apply_gaming_90") {
        await invoke<HardwareState>("set_cpu_limit", { mode: "gaming" });
        onHardwareNotice("Perfil Gaming 90% aplicado en CPU.");
      } else if (actionId === "set_fans_auto") {
        await invoke<HardwareState>("set_fan_speeds", { cpuPct: 0, gpuPct: 0 });
        onHardwareNotice("Ventiladores restaurados a modo Auto.");
      }
      setAppliedFindingIds((prev) => ({ ...prev, [finding.id]: true }));
      await onRefreshMetrics();
    } catch (err) {
      onHardwareNotice(formatInvokeError(err));
    } finally {
      setBusyActionKey(null);
    }
  };

  const handleCopyReport = async () => {
    if (!report) return;
    const ok = await copyReportText(report.exportText);
    if (ok) {
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 2200);
    } else {
      onHardwareNotice("No se pudo copiar el informe al portapapeles.");
    }
  };

  const cpuTempC = Math.round(metrics.cpuTempC);
  const dgpu = metrics.gpuDetail.dedicated;
  const igpu = metrics.gpuDetail.integrated;
  const dgpuSuspended =
    metrics.dgpuSuspended || dgpu?.powerState === "suspended";
  const hasHybridGpu = Boolean(igpu) && Boolean(dgpu);

  const ramPct =
    metrics.ramTotalGb > 0
      ? Math.round((metrics.ramUsedGb / metrics.ramTotalGb) * 100)
      : 0;

  const cpuModeLabel =
    metrics.hardware.cpuLimitMode === "eco"
      ? "Eco 50%"
      : metrics.hardware.cpuLimitMode === "gaming"
        ? "Gaming 90%"
        : metrics.hardware.cpuLimitMode === "turbo"
          ? "Turbo 100%"
          : `Manual ${metrics.hardware.cpuMaxPerfPct}%`;

  const fanModeLabel =
    metrics.hardware.fanMode === "auto"
      ? "Auto"
      : metrics.hardware.fanMode === "breeze"
        ? "Brisa 50%"
        : metrics.hardware.fanMode === "turbo"
          ? "Max Fan"
          : `Manual ${metrics.hardware.fanSpeedPct[0]}%/${metrics.hardware.fanSpeedPct[1]}%`;

  const formattedLastRun = lastRunAt
    ? lastRunAt.toLocaleTimeString("es-ES", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    : null;

  const canRunAction = (actionId: DiagnosticActionId): boolean => {
    if (isNavigationAction(actionId)) return true;
    if (actionId === "enable_battery_80") {
      return (
        profile?.capabilities.batteryLimiter ??
        metrics.hardware.nitroSenseAvailable
      );
    }
    if (actionId === "set_fans_auto") {
      return (
        profile?.capabilities.fanControl ??
        metrics.hardware.nitroSenseAvailable
      );
    }
    return profile?.capabilities.cpuEpp ?? true;
  };

  const criticalCount =
    report?.findings.filter((f) => f.severity === "critical").length ?? 0;
  const improvableCount =
    report?.findings.filter((f) => f.severity === "improvable").length ?? 0;
  const optimalCount =
    report?.findings.filter((f) => f.severity === "optimal").length ?? 0;

  return (
    <ScrollableView className="flex flex-col gap-[clamp(1.25rem,2.3vh,2.2rem)] pb-2">
        {/* Cabecera */}
        <div className="flex shrink-0 items-center justify-between gap-4">
          <h1 className="text-[clamp(2rem,2.7vw,2.95rem)] leading-none font-light tracking-[-0.02em] text-[var(--km-text-heading)]">
            Consejos
          </h1>
        </div>

        {/* BLOQUE SUPERIOR: Diagnóstico inteligente del equipo */}
        <section className="flex shrink-0 flex-col gap-[clamp(0.9rem,1.55vh,1.35rem)]">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-[clamp(12.5px,0.92vw,14px)] font-normal tracking-wide text-[var(--km-text-strong)]">
              Diagnóstico inteligente
            </h2>
            <span className="font-mono-num text-[clamp(10.5px,0.78vw,12px)] text-[var(--km-text-faint)]">
              {formattedLastRun && report
                ? `Último análisis ${formattedLastRun} · ${report.sampleCount} muestras`
                : `${metrics.productName} · CPU ${cpuTempC}°C · RAM ${ramPct}%`}
            </span>
          </div>

          {phase === "idle" ? (
            <SurfaceCard
              interactive
              staggerIndex={0}
              className="flex flex-col justify-between gap-[clamp(1.2rem,2vh,1.8rem)] p-[clamp(1.35rem,2.15vw,2.2rem)]"
            >
              <div className="flex flex-wrap items-center justify-between gap-6">
                <div className="flex min-w-[260px] flex-1 flex-col gap-1.5">
                  <h3 className="text-[clamp(15.5px,1.2vw,19px)] font-light text-[var(--km-text-heading)]">
                    Auditoría local multi-muestra
                  </h3>
                  <p className="max-w-[66ch] text-[clamp(11.75px,0.86vw,13.5px)] leading-relaxed text-[var(--km-text-muted)]">
                    Analiza térmica, ventilación, batería, memoria y GPU dedicada en 3 lecturas locales.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => void runDeepDiagnostic()}
                  className="matte-surface matte-surface-interactive matte-press shrink-0 cursor-pointer rounded-full bg-[var(--km-accent)] px-5 py-2.5 text-[clamp(12px,0.88vw,13.5px)] font-medium text-[var(--km-accent-fg)] hover:bg-[var(--km-accent-hover)]"
                >
                  Ejecutar diagnóstico
                </button>
              </div>

              <div className="grid grid-cols-3 gap-[clamp(0.75rem,1.1vw,1.15rem)] xl:grid-cols-6">
                {[
                  { label: "CPU", value: `${cpuTempC}°C · ${cpuModeLabel}` },
                  { label: "Ventiladores", value: fanModeLabel },
                  {
                    label: "Batería",
                    value:
                      metrics.batteryHealthPct !== null
                        ? `${metrics.batteryPercent}% · Salud ${metrics.batteryHealthPct}%`
                        : `${metrics.batteryPercent}%`,
                  },
                  { label: "RAM", value: `${ramPct}% en uso` },
                  { label: "Disco raíz", value: `${metrics.ssdUsagePercent}% ocupado` },
                  {
                    label: "GPU",
                    value: hasHybridGpu
                      ? dgpuSuspended
                        ? "Reposo D3cold"
                        : "Activa"
                      : "Integrada",
                  },
                ].map((item) => (
                  <div
                    key={item.label}
                    className="flex flex-col gap-1.5 rounded-[18px] bg-[var(--km-surface-subtle)] px-4 py-3 transition-colors duration-300"
                  >
                    <span className="text-[clamp(10px,0.74vw,11.25px)] text-[var(--km-text-muted)]">
                      {item.label}
                    </span>
                    <span className="font-mono-num truncate text-[clamp(11.5px,0.86vw,13.25px)] text-[var(--km-text-primary)]">
                      {item.value}
                    </span>
                  </div>
                ))}
              </div>
            </SurfaceCard>
          ) : phase === "running" ? (
            <SurfaceCard className="flex flex-col gap-5 p-[clamp(1.45rem,2.2vw,2.2rem)]">
              <div className="flex items-center gap-[clamp(1.1rem,1.8vw,1.8rem)]">
                <ScoreRing score={0} scanning scanProgress={progressPct} />

                <div className="flex min-w-0 flex-1 flex-col gap-3">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[clamp(14.5px,1.1vw,17.5px)] font-normal text-[var(--km-text-heading)]">
                      Ejecutando diagnóstico profundo…
                    </span>
                    <span className="text-[clamp(11.75px,0.86vw,13.5px)] text-[var(--km-text-muted)]">
                      {progressLabel}
                    </span>
                  </div>

                  <MatteProgressBar value={progressPct} />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                {DIAGNOSTIC_PHASES.map((step) => {
                  const isDone = progressPhase > step.id;
                  const isCurrent = progressPhase === step.id;
                  return (
                    <div
                      key={step.id}
                      className={`flex items-center gap-2.5 rounded-[18px] px-3.5 py-2.5 transition-colors duration-300 ${
                        isCurrent || isDone
                          ? "bg-[var(--km-surface-elevated)] text-[var(--km-text-primary)]"
                          : "bg-[var(--km-surface-subtle)] text-[var(--km-text-faint)]"
                      }`}
                    >
                      <span className="relative flex h-2 w-2 shrink-0 items-center justify-center">
                        {isCurrent ? (
                          <span
                            aria-hidden="true"
                            className="km-status-pulse absolute inset-0 rounded-full bg-[var(--km-accent)]"
                          />
                        ) : null}
                        <span
                          className={`relative h-2 w-2 rounded-full ${
                            isDone || isCurrent
                              ? "bg-[var(--km-accent)]"
                              : "bg-[var(--km-dot-inactive)]"
                          }`}
                        />
                      </span>
                      <span className="truncate text-[clamp(11px,0.82vw,12.5px)]">
                        {step.id + 1}. {step.short}
                      </span>
                    </div>
                  );
                })}
              </div>
            </SurfaceCard>
          ) : report ? (
            <div className="flex flex-col gap-[clamp(0.95rem,1.5vh,1.3rem)]">
              {/* Tarjeta ejecutiva: Anillo 0-100 + resumen + botones + 5 barras por área */}
              <SurfaceCard
                interactive
                staggerIndex={0}
                className="flex flex-col gap-[clamp(1.15rem,1.8vh,1.65rem)] p-[clamp(1.3rem,2vw,2rem)]"
              >
                <div className="flex flex-wrap items-center justify-between gap-5">
                  <div className="flex min-w-[280px] flex-1 items-center gap-[clamp(1.1rem,1.7vw,1.75rem)]">
                    <ScoreRing
                      score={report.overallScore}
                      animateKey={report.timestampEpochSecs}
                    />

                    <div className="flex min-w-0 flex-1 flex-col gap-2">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <PillCapsule
                          elevated
                          className="flex shrink-0 items-center gap-2 px-3.5 py-1 text-[clamp(11.5px,0.86vw,13px)] font-medium text-[var(--km-text-heading)]"
                        >
                          <SeverityDot
                            severity={
                              criticalCount > 0
                                ? "critical"
                                : improvableCount > 0
                                  ? "improvable"
                                  : "optimal"
                            }
                          />
                          <span>{report.overallLabel}</span>
                        </PillCapsule>
                        <span className="font-mono-num text-[clamp(10.75px,0.78vw,12px)] text-[var(--km-text-muted)]">
                          {optimalCount} óptimos
                          {improvableCount > 0 ? ` · ${improvableCount} mejorables` : ""}
                          {criticalCount > 0 ? ` · ${criticalCount} críticos` : ""}
                        </span>
                      </div>

                      <p className="max-w-[74ch] text-[clamp(12px,0.88vw,13.75px)] leading-relaxed text-[var(--km-text-secondary)]">
                        {report.executiveSummary}
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => void handleCopyReport()}
                      className={`matte-surface matte-surface-interactive matte-press cursor-pointer rounded-full px-4 py-2 text-[clamp(11.5px,0.85vw,13px)] ${
                        copied
                          ? "bg-[var(--km-accent)] font-medium text-[var(--km-accent-fg)]"
                          : "bg-[var(--km-surface-elevated)] font-normal text-[var(--km-text-strong)] hover:bg-[var(--km-surface-hover)] hover:text-[var(--km-text-primary)]"
                      }`}
                    >
                      {copied ? "Informe copiado" : "Copiar informe"}
                    </button>

                    <button
                      type="button"
                      onClick={() => void runDeepDiagnostic()}
                      className="matte-surface matte-surface-interactive matte-press cursor-pointer rounded-full bg-[var(--km-accent)] px-4 py-2 text-[clamp(11.5px,0.85vw,13px)] font-medium text-[var(--km-accent-fg)] hover:bg-[var(--km-accent-hover)]"
                    >
                      Volver a analizar
                    </button>
                  </div>
                </div>

                {/* 5 barras compactas por área */}
                <div
                  style={{ borderTop: "1px solid var(--km-divider)" }}
                  className="grid grid-cols-2 gap-[clamp(0.7rem,1.05vw,1.1rem)] pt-4 md:grid-cols-3 lg:grid-cols-5"
                >
                  {report.areaScores.map((area) => (
                    <div
                      key={area.id}
                      className="flex flex-col gap-2 rounded-[18px] bg-[var(--km-surface-subtle)] px-3.5 py-3 transition-colors duration-300"
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="truncate text-[clamp(11px,0.8vw,12.5px)] font-normal text-[var(--km-text-strong)]">
                          {area.label}
                        </span>
                        <span className="font-mono-num shrink-0 text-[clamp(11.5px,0.84vw,13px)] font-medium text-[var(--km-text-primary)]">
                          {area.score}
                        </span>
                      </div>
                      <MatteProgressBar value={area.score} size="sm" />
                      <span
                        title={area.status}
                        className="font-mono-num truncate text-[clamp(10px,0.73vw,11px)] text-[var(--km-text-faint)]"
                      >
                        {area.status}
                      </span>
                    </div>
                  ))}
                </div>
              </SurfaceCard>

              {/* Tarjetas de hallazgos ordenados por prioridad */}
              <div className="grid grid-cols-2 gap-[clamp(1rem,1.5vw,1.5rem)] xl:grid-cols-3">
                {report.findings.map((finding, idx) => {
                  const actionId = finding.actionId;
                  const showAction =
                    actionId !== null &&
                    finding.actionLabel !== null &&
                    canRunAction(actionId);
                  const isApplied = Boolean(appliedFindingIds[finding.id]);
                  const isNav = actionId !== null && isNavigationAction(actionId);
                  const isBusy = busyActionKey === finding.id;

                  return (
                    <SurfaceCard
                      key={finding.id}
                      interactive
                      staggerIndex={idx + 1}
                      className="flex flex-col justify-between gap-3.5 p-[clamp(1.2rem,1.75vw,1.75rem)]"
                    >
                      <div className="flex flex-col gap-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <span className="text-[clamp(10px,0.72vw,11px)] tracking-wide text-[var(--km-text-faint)] uppercase">
                              {finding.area}
                            </span>
                            <span className="text-[clamp(13px,0.96vw,14.75px)] leading-snug font-normal text-[var(--km-text-primary)]">
                              {finding.title}
                            </span>
                          </div>
                          <PillCapsule
                            elevated
                            className="flex shrink-0 items-center gap-1.5 px-2.5 py-0.5 text-[clamp(10px,0.75vw,11.5px)] text-[var(--km-text-secondary)]"
                          >
                            <SeverityDot severity={finding.severity} />
                            <span>{severityLabel(finding.severity)}</span>
                          </PillCapsule>
                        </div>

                        <span className="font-mono-num text-[clamp(11px,0.8vw,12.25px)] text-[var(--km-text-strong)]">
                          {finding.metricBadge}
                        </span>

                        <p className="text-[clamp(11.25px,0.83vw,12.75px)] leading-[1.52] text-[var(--km-text-muted)]">
                          {finding.explanation}
                        </p>
                      </div>

                      <div
                        style={{ borderTop: "1px solid var(--km-divider)" }}
                        className="flex items-center justify-between gap-2 pt-2.5"
                      >
                        <span
                          title={finding.detailNote}
                          className="truncate text-[clamp(10.5px,0.76vw,11.75px)] text-[var(--km-text-faint)]"
                        >
                          {finding.detailNote}
                        </span>

                        {showAction && finding.actionLabel ? (
                          <button
                            type="button"
                            disabled={isBusy || (isApplied && !isNav)}
                            onClick={() => void handleFindingAction(finding)}
                            className={`matte-surface matte-surface-interactive matte-press shrink-0 cursor-pointer rounded-full px-3.5 py-1.5 text-[clamp(11px,0.82vw,12.5px)] disabled:cursor-not-allowed disabled:opacity-55 ${
                              isNav || isApplied
                                ? "bg-[var(--km-surface-elevated)] font-normal text-[var(--km-text-strong)] hover:bg-[var(--km-surface-hover)] hover:text-[var(--km-text-primary)]"
                                : "bg-[var(--km-accent)] font-medium text-[var(--km-accent-fg)] hover:bg-[var(--km-accent-hover)]"
                            }`}
                          >
                            {isBusy
                              ? "Aplicando…"
                              : isApplied && !isNav
                                ? "Aplicado"
                                : finding.actionLabel}
                          </button>
                        ) : null}
                      </div>
                    </SurfaceCard>
                  );
                })}
              </div>
            </div>
          ) : null}
        </section>

        {/* Separador visual entre el diagnóstico profundo y la guía fija */}
        <div
          style={{ borderTop: "1px solid var(--km-divider)" }}
          className="shrink-0"
        />

        {/* BLOQUE INFERIOR: Guía esencial con proporción equilibrada en 1080p */}
        <section className="flex flex-1 flex-col gap-[clamp(0.9rem,1.5vh,1.35rem)] pb-2">
          <h2 className="shrink-0 text-[clamp(13px,0.96vw,15px)] font-normal text-[var(--km-text-strong)]">
            Guía esencial
          </h2>

          <div className="grid flex-1 grid-cols-2 gap-[clamp(1rem,1.65vw,1.65rem)] xl:grid-cols-4">
            {ESSENTIAL_GUIDES.map((guide, idx) => (
              <SurfaceCard
                key={guide.id}
                interactive
                staggerIndex={idx + 1}
                className="flex flex-col justify-between gap-4 p-[clamp(1.25rem,1.85vw,1.85rem)]"
              >
                <div className="flex flex-col gap-2">
                  <span className="font-mono-num w-fit rounded-full bg-[var(--km-surface-subtle)] px-2.5 py-0.5 text-[clamp(9.5px,0.72vw,10.75px)] tracking-wide text-[var(--km-text-muted)] uppercase">
                    {guide.tag}
                  </span>
                  <h3 className="text-[clamp(13.5px,1vw,15.5px)] leading-snug font-normal text-[var(--km-text-primary)]">
                    {guide.title}
                  </h3>
                  <p className="text-[clamp(11.5px,0.84vw,13px)] leading-[1.52] text-[var(--km-text-muted)]">
                    {guide.body}
                  </p>
                </div>

                <div
                  style={{ borderTop: "1px solid var(--km-divider)" }}
                  className="pt-2.5"
                >
                  <span className="font-mono-num block truncate text-[clamp(10px,0.74vw,11.25px)] text-[var(--km-text-faint)]">
                    {guide.footnote}
                  </span>
                </div>
              </SurfaceCard>
            ))}
          </div>
        </section>
    </ScrollableView>
  );
}
