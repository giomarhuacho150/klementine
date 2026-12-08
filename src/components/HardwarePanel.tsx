import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { formatPresetSummary, isPresetActive, MAX_USER_PRESETS } from "../hooks/useUserPresets";
import type {
    CpuLimitMode,
    FanModeId,
    HardwareState,
    PowerModeId,
    PowerProfile,
    RecorderStatus,
    RecordingMode,
    SystemMetrics,
    UserPreset,
} from "../types/system";
import { getHumanTempLabel } from "../utils/temperatures";
import { MatteProgressBar } from "./ui/MatteProgressBar";
import { MatteSwitch } from "./ui/MatteSwitch";
import { SegmentedControl, type SegmentedOption } from "./ui/SegmentedControl";
import { PillCapsule, SurfaceCard } from "./ui/SurfaceCard";

interface HardwarePanelProps {
    metrics: SystemMetrics;
    presets: UserPreset[];
    canAddPreset: boolean;
    recorderStatus: RecorderStatus;
    liveElapsedSecs: number;
    onApplyUserPreset: (preset: UserPreset) => Promise<HardwareState | null>;
    onCreatePreset: (input: {
        name: string;
        cpuMode: CpuLimitMode;
        cpuCustomPct?: number;
        fanMode: FanModeId;
        fanSpeedPct: [number, number];
    }) => UserPreset | null;
    onDeletePreset: (id: string) => void;
    onResetPresets: () => void;
    onStartRecording: (mode: RecordingMode) => Promise<void>;
    onTogglePauseRecording: () => Promise<void>;
    onStopRecording: () => Promise<void>;
    onLaunchSpectacle: () => Promise<void>;
    onOpenRecordingsFolder: () => Promise<void>;
    onEnterMiniPill: () => void;
    onOpenTips: () => void;
    onHardwareNotice: (message: string | null) => void;
}

type PresetCpuChoice = "eco" | "gaming" | "turbo";
type PresetFanChoice = "auto" | "breeze" | "cool75" | "turbo";

const RECORDING_MENU_ITEMS: {
    mode: RecordingMode;
    label: string;
    hint: string;
}[] = [
    { mode: "video", label: "Grabar", hint: "Solo pantalla" },
    { mode: "sound", label: "Grabar con sonido", hint: "Audio del equipo" },
    { mode: "mic", label: "Grabar con micrófono", hint: "Tu voz" },
    { mode: "sound_mic", label: "Sonido y micrófono", hint: "Equipo y voz" },
    { mode: "gif", label: "Grabar GIF", hint: "Clip ligero" },
];

const PRESET_CPU_OPTIONS: SegmentedOption<PresetCpuChoice>[] = [
    {
        id: "eco",
        label: "Eco",
        title: "Silencioso y fresco (50%)",
    },
    {
        id: "gaming",
        label: "Gaming 90%",
        title: "Fluidez equilibrada con menos calor (90%)",
    },
    {
        id: "turbo",
        label: "Turbo 100%",
        title: "Máxima potencia disponible (100%)",
    },
];

const PRESET_FAN_OPTIONS: SegmentedOption<PresetFanChoice>[] = [
    {
        id: "auto",
        label: "Auto",
        title: "Velocidad automática según temperatura",
    },
    {
        id: "breeze",
        label: "Brisa 50%",
        title: "Flujo suave y constante al 50%",
    },
    {
        id: "cool75",
        label: "75%",
        title: "Refrigeración reforzada al 75%",
    },
    {
        id: "turbo",
        label: "Turbo 100%",
        title: "Ventiladores al máximo (100%)",
    },
];

function fanChoiceToConfig(choice: PresetFanChoice): {
    fanMode: FanModeId;
    fanSpeedPct: [number, number];
} {
    if (choice === "auto") return { fanMode: "auto", fanSpeedPct: [0, 0] };
    if (choice === "breeze") return { fanMode: "breeze", fanSpeedPct: [50, 50] };
    if (choice === "cool75") return { fanMode: "manual", fanSpeedPct: [75, 75] };
    return { fanMode: "turbo", fanSpeedPct: [100, 100] };
}

const PROFILES: SegmentedOption<PowerModeId>[] = [
    {
        id: "quiet",
        label: "Silencio" satisfies PowerProfile,
        title: "Modo Eco (50%): baja el consumo y el calor para trabajar en silencio y alargar la batería.",
    },
    {
        id: "balanced",
        label: "Equilibrado" satisfies PowerProfile,
        title: "Modo Gaming 90%: ofrece gran fluidez a diario y en juegos con varios grados menos de temperatura.",
    },
    {
        id: "turbo",
        label: "Turbo" satisfies PowerProfile,
        title: "Modo Turbo 100%: entrega toda la potencia y refuerza la ventilación para tareas muy exigentes.",
    },
];

export function computeFanSpinDuration(rpm: number): string | undefined {
    if (!Number.isFinite(rpm) || rpm <= 0) return undefined;
    const stepped = Math.max(480, Math.min(7200, Math.round(rpm / 120) * 120));
    const seconds = Math.max(0.34, Math.min(2.6, 2650 / stepped));
    return `${seconds.toFixed(2)}s`;
}

export function FanBladeIcon({ rpm = 0, className = "" }: { rpm?: number; className?: string }) {
    const spinDuration = computeFanSpinDuration(rpm);

    return (
        <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
            style={spinDuration ? { animationDuration: spinDuration } : undefined}
            className={`shrink-0 text-[var(--km-text-primary)] ${spinDuration ? "fan-spin" : ""} ${className}`}
        >
            <path
                d="M12 10.2C10.9 6.6 11.7 3 14.3 3C16.5 3 17.8 5.2 16.4 7.7C15.5 9.3 14.1 10.1 12 10.2Z"
                fill="currentColor"
            />
            <path
                d="M13.8 12C17.4 10.9 21 11.7 21 14.3C21 16.5 18.8 17.8 16.3 16.4C14.7 15.5 13.9 14.1 13.8 12Z"
                fill="currentColor"
            />
            <path
                d="M12 13.8C13.1 17.4 12.3 21 9.7 21C7.5 21 6.2 18.8 7.6 16.3C8.5 14.7 9.9 13.9 12 13.8Z"
                fill="currentColor"
            />
            <path
                d="M10.2 12C6.6 13.1 3 12.3 3 9.7C3 7.5 5.2 6.2 7.7 7.6C9.3 8.5 10.1 9.9 10.2 12Z"
                fill="currentColor"
            />
            <circle cx="12" cy="12" r="1.9" fill="var(--km-surface)" />
        </svg>
    );
}

interface MetricCardProps {
    label: string;
    usage: number;
    tempC: number;
    suspended?: boolean;
    staggerIndex?: number;
}

function MetricCard({ label, usage, tempC, suspended = false, staggerIndex }: MetricCardProps) {
    const clampedUsage = Math.max(0, Math.min(100, Math.round(usage)));
    const roundedTemp = Math.round(tempC);
    const humanTemp = suspended && roundedTemp <= 0 ? "En reposo" : getHumanTempLabel(roundedTemp);
    const isHot = !suspended && humanTemp === "Caliente";

    return (
        <SurfaceCard
            interactive
            staggerIndex={staggerIndex}
            className="flex flex-col gap-[clamp(10px,1.25vh,15px)] px-[clamp(18px,1.65vw,24px)] py-[clamp(13px,1.5vh,20px)]"
        >
            <div className="flex items-center justify-between gap-2">
                <span className="text-[clamp(13.5px,0.98vw,15px)] font-normal text-[var(--km-text-secondary)]">
                    {label} (<span className="font-mono-num text-[var(--km-text-strong)]">{clampedUsage}%</span>)
                </span>
                <div className="flex items-baseline gap-1.5">
                    <span
                        style={isHot ? { color: "var(--km-thermal-warm)" } : undefined}
                        className="text-[13px] font-normal text-[var(--km-text-muted)]"
                    >
                        {humanTemp}
                    </span>
                    <span className="text-[12px] text-[var(--km-text-faint)]">·</span>
                    <span className="font-mono-num text-[clamp(15px,1.12vw,17.5px)] font-medium text-[var(--km-text-heading)]">
                        {suspended && roundedTemp <= 0 ? "0°C" : `${roundedTemp}°C`}
                    </span>
                </div>
            </div>
            <MatteProgressBar value={clampedUsage} />
        </SurfaceCard>
    );
}

export function formatBatterySubLabel(status: string | null, powerW: number | null): string {
    const norm = (status ?? "").trim().toLowerCase();
    const hasPower = powerW !== null && Number.isFinite(powerW) && powerW >= 0.5;
    if (norm === "charging") {
        return hasPower ? `+${powerW.toFixed(0)} W` : "Cargando";
    }
    if (norm === "discharging") {
        return hasPower ? `-${powerW.toFixed(0)} W` : "En batería";
    }
    if (norm === "full" || norm === "not charging") {
        return "Enchufado";
    }
    return hasPower ? `${powerW.toFixed(0)} W` : "Enchufado";
}

export function formatInvokeError(err: unknown): string {
    if (typeof err === "string" && err.trim().length > 0) {
        return err.trim();
    }
    if (err instanceof Error && err.message.trim().length > 0) {
        return err.message.trim();
    }
    return "No se pudo aplicar el ajuste de hardware.";
}

function formatSessionUptime(secs: number | null): string {
    if (secs === null || !Number.isFinite(secs) || secs < 0) return "Sesión activa";
    const totalMins = Math.floor(secs / 60);
    if (totalMins < 1) return "< 1 min";
    const days = Math.floor(totalMins / 1440);
    const hours = Math.floor((totalMins % 1440) / 60);
    const mins = totalMins % 60;
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${mins}m`;
    return `${mins} min`;
}

export function HardwarePanel({
    metrics,
    presets,
    canAddPreset,
    recorderStatus,
    liveElapsedSecs,
    onApplyUserPreset,
    onCreatePreset,
    onDeletePreset,
    onResetPresets,
    onStartRecording,
    onTogglePauseRecording,
    onStopRecording,
    onLaunchSpectacle,
    onOpenRecordingsFolder,
    onEnterMiniPill,
    onOpenTips,
    onHardwareNotice,
}: HardwarePanelProps) {
    const [hwState, setHwState] = useState<HardwareState>(metrics.hardware);
    const [presetModalOpen, setPresetModalOpen] = useState(false);
    const [newPresetName, setNewPresetName] = useState("");
    const [newPresetCpu, setNewPresetCpu] = useState<PresetCpuChoice>("gaming");
    const [newPresetFan, setNewPresetFan] = useState<PresetFanChoice>("breeze");
    const [applyingPresetId, setApplyingPresetId] = useState<string | null>(null);
    const pendingOps = useRef(0);
    const presetNameInputRef = useRef<HTMLInputElement | null>(null);
    const recordBtnRef = useRef<HTMLButtonElement | null>(null);
    const recordMenuRef = useRef<HTMLDivElement | null>(null);
    const [recordMenuOpen, setRecordMenuOpen] = useState(false);
    const [recordMenuPos, setRecordMenuPos] = useState({ top: 0, right: 12 });
    const isRecording = recorderStatus.phase === "recording" || recorderStatus.phase === "paused";

    useEffect(() => {
        if (pendingOps.current === 0) {
            setHwState(metrics.hardware);
        }
    }, [metrics.hardware]);

    useEffect(() => {
        if (!presetModalOpen) return;
        const handleKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                e.preventDefault();
                setPresetModalOpen(false);
            }
        };
        window.addEventListener("keydown", handleKey);
        const raf = window.requestAnimationFrame(() => {
            presetNameInputRef.current?.focus();
        });
        return () => {
            window.removeEventListener("keydown", handleKey);
            window.cancelAnimationFrame(raf);
        };
    }, [presetModalOpen]);

    const updateRecordMenuPosition = useCallback(() => {
        const button = recordBtnRef.current;
        if (!button) return;
        const rect = button.getBoundingClientRect();
        setRecordMenuPos({
            top: Math.max(12, Math.min(rect.bottom + 10, window.innerHeight - 320)),
            right: Math.max(12, window.innerWidth - rect.right),
        });
    }, []);

    useLayoutEffect(() => {
        if (recordMenuOpen) updateRecordMenuPosition();
    }, [recordMenuOpen, updateRecordMenuPosition]);

    useEffect(() => {
        if (!recordMenuOpen) return;
        const handleOutside = (event: globalThis.MouseEvent) => {
            const target = event.target as Node;
            if (recordBtnRef.current?.contains(target) || recordMenuRef.current?.contains(target)) {
                return;
            }
            setRecordMenuOpen(false);
        };
        const handleEscape = (event: KeyboardEvent) => {
            if (event.key === "Escape") setRecordMenuOpen(false);
        };
        window.addEventListener("mousedown", handleOutside);
        window.addEventListener("keydown", handleEscape);
        window.addEventListener("resize", updateRecordMenuPosition);
        return () => {
            window.removeEventListener("mousedown", handleOutside);
            window.removeEventListener("keydown", handleEscape);
            window.removeEventListener("resize", updateRecordMenuPosition);
        };
    }, [recordMenuOpen, updateRecordMenuPosition]);

    useEffect(() => {
        if (recorderStatus.phase !== "idle") setRecordMenuOpen(false);
    }, [recorderStatus.phase]);

    const handleOpenPresetModal = () => {
        const initialCpu: PresetCpuChoice =
            hwState.cpuLimitMode === "eco" ? "eco" : hwState.cpuLimitMode === "turbo" ? "turbo" : "gaming";
        const initialFan: PresetFanChoice =
            hwState.fanMode === "auto"
                ? "auto"
                : hwState.fanMode === "turbo"
                  ? "turbo"
                  : hwState.fanMode === "manual" && hwState.fanSpeedPct[0] >= 65
                    ? "cool75"
                    : "breeze";
        setNewPresetCpu(initialCpu);
        setNewPresetFan(initialFan);
        setPresetModalOpen(true);
    };

    const handleApplyPreset = async (preset: UserPreset) => {
        if (applyingPresetId) return;
        const snapshot = hwState;
        setApplyingPresetId(preset.id);
        pendingOps.current += 1;
        try {
            const updated = await onApplyUserPreset(preset);
            if (updated) {
                setHwState(updated);
            }
        } catch {
            setHwState(snapshot);
        } finally {
            pendingOps.current = Math.max(0, pendingOps.current - 1);
            setApplyingPresetId(null);
        }
    };

    const handleCreatePreset = (e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const { fanMode, fanSpeedPct } = fanChoiceToConfig(newPresetFan);
        const created = onCreatePreset({
            name: newPresetName,
            cpuMode: newPresetCpu,
            fanMode,
            fanSpeedPct,
        });
        if (created) {
            setNewPresetName("");
            onHardwareNotice(`Combinación «${created.name}» guardada (${formatPresetSummary(created)}).`);
        }
    };

    const handleSelectPowerMode = async (mode: PowerModeId) => {
        if (mode === hwState.powerMode && pendingOps.current === 0) return;

        const snapshot = hwState;
        setHwState(prev => ({
            ...prev,
            powerMode: mode,
            cpuLimitMode: mode === "quiet" ? "eco" : mode === "balanced" ? "gaming" : "turbo",
            cpuMaxPerfPct: mode === "quiet" ? 50 : mode === "balanced" ? 90 : 100,
            maxFan: false,
        }));
        pendingOps.current += 1;

        try {
            const updated = await invoke<HardwareState>("set_power_mode", { mode });
            setHwState(updated);
            onHardwareNotice(null);
        } catch (err) {
            setHwState(snapshot);
            onHardwareNotice(formatInvokeError(err));
        } finally {
            pendingOps.current = Math.max(0, pendingOps.current - 1);
        }
    };

    const handleToggleBatteryLimiter = async () => {
        const nextEnabled = !hwState.batteryLimiter;
        const snapshot = hwState;
        setHwState(prev => ({ ...prev, batteryLimiter: nextEnabled }));
        pendingOps.current += 1;

        try {
            const updated = await invoke<HardwareState>("set_battery_limiter", {
                enabled: nextEnabled,
            });
            setHwState(updated);
            onHardwareNotice(null);
        } catch (err) {
            setHwState(snapshot);
            onHardwareNotice(formatInvokeError(err));
        } finally {
            pendingOps.current = Math.max(0, pendingOps.current - 1);
        }
    };

    const handleToggleMaxFan = async () => {
        const nextEnabled = !hwState.maxFan;
        const snapshot = hwState;
        setHwState(prev => ({ ...prev, maxFan: nextEnabled }));
        pendingOps.current += 1;

        try {
            const updated = await invoke<HardwareState>("set_max_fan", {
                enabled: nextEnabled,
            });
            setHwState(updated);
            onHardwareNotice(null);
        } catch (err) {
            setHwState(snapshot);
            onHardwareNotice(formatInvokeError(err));
        } finally {
            pendingOps.current = Math.max(0, pendingOps.current - 1);
        }
    };

    const fan1Rpm = metrics.fansRpm[0] ?? 0;
    const fan2Rpm = metrics.fansRpm[1] ?? 0;
    const cpuHot = metrics.cpuTempC >= 82;
    const quickStatusLabel = cpuHot
        ? "Temperatura elevada"
        : hwState.nitroSenseAvailable
          ? "Equipo fresco · Control activo"
          : "Equipo fresco · Sensores activos";
    const sessionUptime = formatSessionUptime(metrics.uptimeSecs);

    return (
        <section className="matte-scroll flex h-full min-h-0 w-[clamp(370px,33vw,580px)] shrink-0 flex-col justify-between gap-[clamp(8px,1.05vh,12px)] self-stretch overflow-x-hidden overflow-y-auto pt-[clamp(4.5rem,8.5vh,6rem)] pr-1.5 pb-1">
            {/* Cabecera limpia solo con el nombre del equipo */}
            <div className="flex w-full shrink-0 items-center">
                <h2 className="min-w-0 truncate text-[clamp(22px,1.85vw,31px)] leading-tight font-light tracking-[-0.015em] text-[var(--km-text-heading)]">
                    {metrics.productName}
                </h2>
            </div>

            {/* TARJETA DE CONTROL PROTAGONISTA: perfil de energía, presets rápidos y switches */}
            <SurfaceCard
                interactive
                variant="control"
                staggerIndex={0}
                className="flex shrink-0 flex-col gap-[clamp(12px,1.35vh,16px)] p-[clamp(15px,1.45vw,22px)]"
            >
                <span className="text-[13.5px] font-medium text-[var(--km-text-heading)]">Control rápido</span>

                <SegmentedControl
                    options={PROFILES}
                    value={hwState.powerMode}
                    onChange={mode => void handleSelectPowerMode(mode)}
                    ariaLabel="Perfil de energía"
                />

                {/* Fila compacta de Presets rápidos personalizados (CPU + Ventiladores en 1 clic) */}
                <div className="flex items-center gap-1.5">
                    <div className="flex min-w-0 flex-1 items-center gap-1.5">
                        {presets.map(preset => {
                            const active = isPresetActive(preset, hwState);
                            const busy = applyingPresetId === preset.id;
                            return (
                                <button
                                    key={preset.id}
                                    type="button"
                                    disabled={Boolean(applyingPresetId)}
                                    onClick={() => void handleApplyPreset(preset)}
                                    title={`Aplica tu combinación guardada «${preset.name}» (${formatPresetSummary(preset)}) en un solo clic.`}
                                    className={`matte-surface matte-surface-interactive matte-press min-w-0 flex-1 cursor-pointer truncate rounded-full px-3 py-1.5 text-[13px] disabled:cursor-not-allowed disabled:opacity-60 ${
                                        active
                                            ? "bg-[var(--km-accent)] font-medium text-[var(--km-accent-fg)]"
                                            : "bg-[var(--km-surface-elevated)] font-normal text-[var(--km-text-secondary)] hover:bg-[var(--km-surface-hover)] hover:text-[var(--km-text-primary)]"
                                    }`}
                                >
                                    {busy ? "Aplicando…" : preset.name}
                                </button>
                            );
                        })}
                    </div>

                    <button
                        type="button"
                        onClick={handleOpenPresetModal}
                        aria-expanded={presetModalOpen}
                        aria-label="Gestionar tus combinaciones"
                        title="Crea o gestiona tus combinaciones de procesador y ventiladores"
                        className={`matte-surface matte-surface-interactive matte-press-sm flex h-[32px] w-[32px] shrink-0 cursor-pointer items-center justify-center rounded-full ${
                            presetModalOpen
                                ? "bg-[var(--km-accent)] text-[var(--km-accent-fg)]"
                                : "bg-[var(--km-surface-elevated)] text-[var(--km-text-secondary)] hover:bg-[var(--km-surface-hover)] hover:text-[var(--km-text-primary)]"
                        }`}
                    >
                        <svg width="13.5" height="13.5" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                            <path
                                d="M7 2.5V11.5M2.5 7H11.5"
                                stroke="currentColor"
                                strokeWidth="1.5"
                                strokeLinecap="round"
                            />
                        </svg>
                    </button>
                </div>

                {presetModalOpen && typeof document !== "undefined"
                    ? createPortal(
                          <div
                              role="presentation"
                              onClick={e => {
                                  if (e.target === e.currentTarget) {
                                      setPresetModalOpen(false);
                                  }
                              }}
                              className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/55 p-4 backdrop-blur-md"
                          >
                              <div
                                  role="dialog"
                                  aria-modal="true"
                                  aria-labelledby="km-presets-modal-title"
                                  style={{
                                      backgroundColor: "var(--km-overlay-card)",
                                      border: "1px solid var(--km-border-hover)",
                                      boxShadow: "var(--km-overlay-shadow)",
                                  }}
                                  className="matte-modal animate-overlay-in matte-scroll flex max-h-[88vh] w-full max-w-[520px] flex-col gap-5 overflow-y-auto rounded-[26px] p-6"
                              >
                                  {/* Cabecera del modal */}
                                  <div className="flex items-start justify-between gap-4">
                                      <div className="flex flex-col gap-1">
                                          <div className="flex items-center gap-2.5">
                                              <h3
                                                  id="km-presets-modal-title"
                                                  className="text-[19px] font-medium tracking-[-0.01em] text-[var(--km-text-heading)]"
                                              >
                                                  Tus combinaciones
                                              </h3>
                                              <span className="font-mono-num rounded-full bg-[var(--km-surface-subtle)] px-2.5 py-0.5 text-[12px] text-[var(--km-text-secondary)]">
                                                  {presets.length}/{MAX_USER_PRESETS}
                                              </span>
                                          </div>
                                          <p className="text-[13.5px] leading-snug text-[var(--km-text-secondary)]">
                                              Guarda tu ajuste favorito de procesador y ventiladores para activarlo en
                                              un clic.
                                          </p>
                                      </div>

                                      <button
                                          type="button"
                                          onClick={() => setPresetModalOpen(false)}
                                          aria-label="Cerrar ventana"
                                          className="matte-press-sm flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--km-surface-subtle)] text-[var(--km-text-secondary)] transition-colors hover:bg-[var(--km-surface-hover)] hover:text-[var(--km-text-primary)]"
                                      >
                                          <svg
                                              width="13"
                                              height="13"
                                              viewBox="0 0 13 13"
                                              fill="none"
                                              aria-hidden="true"
                                          >
                                              <path
                                                  d="M2.75 2.75L10.25 10.25M10.25 2.75L2.75 10.25"
                                                  stroke="currentColor"
                                                  strokeWidth="1.45"
                                                  strokeLinecap="round"
                                              />
                                          </svg>
                                      </button>
                                  </div>

                                  {/* Lista de combinaciones guardadas */}
                                  <div className="flex flex-col gap-2">
                                      <div className="flex items-center justify-between gap-2">
                                          <span className="text-[13px] font-medium text-[var(--km-text-muted)]">
                                              Guardadas actualmente
                                          </span>
                                          <button
                                              type="button"
                                              onClick={() => {
                                                  onResetPresets();
                                                  onHardwareNotice("Combinaciones restauradas a los valores de serie.");
                                              }}
                                              className="cursor-pointer text-[13px] text-[var(--km-text-muted)] transition-colors hover:text-[var(--km-text-primary)]"
                                          >
                                              Restaurar de serie
                                          </button>
                                      </div>

                                      <div className="flex flex-col gap-2">
                                          {presets.map(preset => {
                                              const active = isPresetActive(preset, hwState);
                                              return (
                                                  <div
                                                      key={preset.id}
                                                      style={{
                                                          borderColor: active
                                                              ? "var(--km-control-border)"
                                                              : "var(--km-border)",
                                                      }}
                                                      className="flex items-center justify-between gap-3 rounded-[16px] border bg-[var(--km-surface-subtle)] px-4 py-3"
                                                  >
                                                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                                          <div className="flex items-center gap-2">
                                                              <span className="truncate text-[14.5px] font-medium text-[var(--km-text-heading)]">
                                                                  {preset.name}
                                                              </span>
                                                              {active ? (
                                                                  <span className="shrink-0 rounded-full bg-[var(--km-accent)] px-2 py-0.5 text-[11px] font-medium text-[var(--km-accent-fg)]">
                                                                      Activa
                                                                  </span>
                                                              ) : null}
                                                          </div>
                                                          <span className="font-mono-num truncate text-[12.5px] text-[var(--km-text-secondary)]">
                                                              {formatPresetSummary(preset)}
                                                          </span>
                                                      </div>

                                                      <div className="flex shrink-0 items-center gap-1.5">
                                                          <button
                                                              type="button"
                                                              disabled={Boolean(applyingPresetId)}
                                                              onClick={() => {
                                                                  setPresetModalOpen(false);
                                                                  void handleApplyPreset(preset);
                                                              }}
                                                              className="matte-surface matte-press-sm cursor-pointer rounded-full bg-[var(--km-surface-elevated)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--km-text-primary)] transition-colors hover:bg-[var(--km-surface-hover)] disabled:opacity-50"
                                                          >
                                                              Aplicar
                                                          </button>
                                                          {presets.length > 1 ? (
                                                              <button
                                                                  type="button"
                                                                  aria-label={`Eliminar ${preset.name}`}
                                                                  title="Eliminar combinación"
                                                                  onClick={() => onDeletePreset(preset.id)}
                                                                  className="matte-press-sm flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-[var(--km-surface-elevated)] text-[15px] text-[var(--km-text-muted)] transition-colors hover:bg-[var(--km-surface-hover)] hover:text-[var(--km-text-primary)]"
                                                              >
                                                                  ×
                                                              </button>
                                                          ) : null}
                                                      </div>
                                                  </div>
                                              );
                                          })}
                                      </div>
                                  </div>

                                  {/* Formulario visual e interactivo para crear una nueva combinación */}
                                  {canAddPreset ? (
                                      <form
                                          onSubmit={handleCreatePreset}
                                          style={{ borderTop: "1px solid var(--km-divider)" }}
                                          className="flex flex-col gap-4 pt-4"
                                      >
                                          <span className="text-[15px] font-medium text-[var(--km-text-heading)]">
                                              Crear nueva combinación
                                          </span>

                                          <div className="flex flex-col gap-1.5">
                                              <label
                                                  htmlFor="km-new-preset-name"
                                                  className="text-[13px] font-medium text-[var(--km-text-secondary)]"
                                              >
                                                  1. Nombre
                                              </label>
                                              <input
                                                  ref={presetNameInputRef}
                                                  id="km-new-preset-name"
                                                  type="text"
                                                  value={newPresetName}
                                                  onChange={e => setNewPresetName(e.target.value)}
                                                  maxLength={28}
                                                  placeholder="Ej. Estudio silencioso, Jugar fresco"
                                                  className="matte-input w-full rounded-[14px] px-4 py-2.5 text-[14px]"
                                              />
                                          </div>

                                          <div className="flex flex-col gap-1.5">
                                              <span className="text-[13px] font-medium text-[var(--km-text-secondary)]">
                                                  2. Procesador
                                              </span>
                                              <SegmentedControl
                                                  options={PRESET_CPU_OPTIONS}
                                                  value={newPresetCpu}
                                                  onChange={setNewPresetCpu}
                                                  ariaLabel="Elegir modo de procesador para la combinación"
                                              />
                                          </div>

                                          <div className="flex flex-col gap-1.5">
                                              <span className="text-[13px] font-medium text-[var(--km-text-secondary)]">
                                                  3. Ventiladores
                                              </span>
                                              <SegmentedControl
                                                  options={PRESET_FAN_OPTIONS}
                                                  value={newPresetFan}
                                                  onChange={setNewPresetFan}
                                                  ariaLabel="Elegir velocidad de ventiladores para la combinación"
                                              />
                                          </div>

                                          <div className="flex items-center justify-end gap-2.5 pt-1">
                                              <button
                                                  type="button"
                                                  onClick={() => setPresetModalOpen(false)}
                                                  className="matte-press cursor-pointer rounded-full bg-[var(--km-surface-subtle)] px-4 py-2.5 text-[13.5px] font-medium text-[var(--km-text-secondary)] transition-colors hover:bg-[var(--km-surface-hover)] hover:text-[var(--km-text-primary)]"
                                              >
                                                  Cerrar
                                              </button>
                                              <button
                                                  type="submit"
                                                  disabled={newPresetName.trim().length === 0}
                                                  className="matte-surface matte-press cursor-pointer rounded-full bg-[var(--km-accent)] px-5 py-2.5 text-[13.5px] font-medium text-[var(--km-accent-fg)] hover:bg-[var(--km-accent-hover)] disabled:cursor-not-allowed disabled:opacity-45"
                                              >
                                                  Guardar combinación
                                              </button>
                                          </div>
                                      </form>
                                  ) : (
                                      <div
                                          style={{ borderTop: "1px solid var(--km-divider)" }}
                                          className="flex items-center justify-between gap-3 pt-4 text-[13px] text-[var(--km-text-muted)]"
                                      >
                                          <span>
                                              Ya tienes el máximo de {MAX_USER_PRESETS} combinaciones. Elimina una para
                                              crear otra nueva.
                                          </span>
                                          <button
                                              type="button"
                                              onClick={() => setPresetModalOpen(false)}
                                              className="matte-press shrink-0 cursor-pointer rounded-full bg-[var(--km-surface-subtle)] px-4 py-2 text-[13px] font-medium text-[var(--km-text-primary)] hover:bg-[var(--km-surface-hover)]"
                                          >
                                              Listo
                                          </button>
                                      </div>
                                  )}
                              </div>
                          </div>,
                          document.body,
                      )
                    : null}

                {/* Switches reales con micro-ayudas didácticas: Batería 80% y Max Fan */}
                <div className="flex items-center gap-2.5">
                    <MatteSwitch
                        label="Batería 80%"
                        title="Detiene la carga al 80% para alargar la vida útil de la batería cuando usas el portátil enchufado."
                        enabled={hwState.batteryLimiter}
                        onToggle={() => void handleToggleBatteryLimiter()}
                        className="flex-[1.2]"
                    />
                    <MatteSwitch
                        label="Max Fan"
                        title="Pone los ventiladores al máximo al instante para enfriar el equipo rápido durante tareas muy intensas."
                        enabled={hwState.maxFan}
                        onToggle={() => void handleToggleMaxFan()}
                        className="flex-1"
                    />
                </div>
            </SurfaceCard>

            {/* Monitoreo informativo: CPU y GPU */}
            <div className="flex shrink-0 flex-col gap-[clamp(9px,1.25vh,14px)]">
                <MetricCard label="CPU" usage={metrics.cpuUsage} tempC={metrics.cpuTempC} staggerIndex={1} />
                <MetricCard
                    label="GPU"
                    usage={metrics.gpuUsage}
                    tempC={metrics.gpuTempC}
                    suspended={metrics.dgpuSuspended}
                    staggerIndex={2}
                />
            </div>

            {/* Ventiladores: dos cápsulas informativas */}
            <div className="grid shrink-0 grid-cols-2 gap-3">
                <PillCapsule
                    interactive
                    className="flex items-center justify-center gap-2.5 px-4 py-[clamp(10px,1.2vh,14px)]"
                >
                    <FanBladeIcon rpm={fan1Rpm} className="h-[16px] w-[16px]" />
                    <span
                        title="Velocidad actual del ventilador del procesador en revoluciones por minuto"
                        className="font-mono-num text-[14px] font-medium whitespace-nowrap text-[var(--km-text-strong)]"
                    >
                        {fan1Rpm} RPM
                    </span>
                </PillCapsule>

                <PillCapsule
                    interactive
                    className="flex items-center justify-center gap-2.5 px-4 py-[clamp(10px,1.2vh,14px)]"
                >
                    <FanBladeIcon rpm={fan2Rpm} className="h-[16px] w-[16px]" />
                    <span
                        title="Velocidad actual del ventilador de la gráfica en revoluciones por minuto"
                        className="font-mono-num text-[14px] font-medium whitespace-nowrap text-[var(--km-text-strong)]"
                    >
                        {fan2Rpm} RPM
                    </span>
                </PillCapsule>
            </div>

            {/* Tira de 3 micro-tarjetas informativas: Memoria, Disco y Batería */}
            <div className="grid shrink-0 grid-cols-3 gap-3">
                <SurfaceCard
                    interactive
                    radius="inner"
                    staggerIndex={3}
                    className="flex min-w-0 flex-col justify-between gap-2.5 px-4 py-[clamp(12px,1.45vh,17px)]"
                >
                    <span className="text-[13px] text-[var(--km-text-muted)]">Memoria</span>
                    <div className="flex flex-col gap-0.5 leading-tight">
                        <span className="font-mono-num text-[14.5px] font-medium whitespace-nowrap text-[var(--km-text-primary)]">
                            {metrics.ramUsedGb.toFixed(1)} GB
                        </span>
                        {metrics.ramTotalGb > 0 ? (
                            <span className="font-mono-num text-[12.5px] whitespace-nowrap text-[var(--km-text-secondary)]">
                                de {Math.round(metrics.ramTotalGb)} GB
                            </span>
                        ) : null}
                    </div>
                    <MatteProgressBar
                        value={metrics.ramTotalGb > 0 ? (metrics.ramUsedGb / metrics.ramTotalGb) * 100 : 0}
                        size="sm"
                    />
                </SurfaceCard>

                <SurfaceCard
                    interactive
                    radius="inner"
                    staggerIndex={4}
                    className="flex min-w-0 flex-col justify-between gap-2.5 px-4 py-[clamp(12px,1.45vh,17px)]"
                >
                    <span className="text-[13px] text-[var(--km-text-muted)]">Disco</span>
                    <div className="flex flex-col gap-0.5 leading-tight">
                        <span className="font-mono-num text-[14.5px] font-medium whitespace-nowrap text-[var(--km-text-primary)]">
                            {metrics.ssdUsagePercent}%
                        </span>
                        <span className="text-[12.5px] whitespace-nowrap text-[var(--km-text-secondary)]">Ocupado</span>
                    </div>
                    <MatteProgressBar value={metrics.ssdUsagePercent} size="sm" />
                </SurfaceCard>

                <SurfaceCard
                    interactive
                    radius="inner"
                    staggerIndex={5}
                    className="flex min-w-0 flex-col justify-between gap-2.5 px-4 py-[clamp(12px,1.45vh,17px)]"
                >
                    <span className="text-[13px] text-[var(--km-text-muted)]">Batería</span>
                    <div className="flex flex-col gap-0.5 leading-tight">
                        <span className="font-mono-num text-[14.5px] font-medium whitespace-nowrap text-[var(--km-text-primary)]">
                            {metrics.batteryPercent}%
                        </span>
                        <span className="text-[12.5px] whitespace-nowrap text-[var(--km-text-secondary)]">
                            {formatBatterySubLabel(metrics.batteryStatus, metrics.batteryPowerW)}
                        </span>
                    </div>
                    <MatteProgressBar value={metrics.batteryPercent} size="sm" />
                </SurfaceCard>
            </div>

            {/* Tarjeta inferior: Resumen de estado y accesos rápidos (equilibra la altura con la galería) */}
            <SurfaceCard
                interactive
                staggerIndex={6}
                className="flex min-h-[118px] shrink-0 flex-col justify-between gap-3 px-4 py-3.5"
            >
                <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                        <div className="flex min-w-0 flex-col">
                            <span className="truncate text-[13.5px] font-medium text-[var(--km-text-primary)]">
                                {quickStatusLabel}
                            </span>
                            <span className="font-mono-num truncate text-[12px] text-[var(--km-text-muted)]">
                                Encendido {sessionUptime}
                            </span>
                        </div>
                    </div>

                    <button
                        type="button"
                        onClick={onOpenTips}
                        className="matte-press-sm shrink-0 cursor-pointer rounded-full bg-[var(--km-surface-subtle)] px-3 py-1 text-[12.5px] font-medium text-[var(--km-text-secondary)] transition-colors hover:bg-[var(--km-surface-hover)] hover:text-[var(--km-text-primary)]"
                    >
                        Consejos →
                    </button>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                    <div className="flex min-w-0 items-center gap-1">
                        <button
                            ref={recordBtnRef}
                            type="button"
                            disabled={recorderStatus.phase === "selecting" || recorderStatus.phase === "converting"}
                            onClick={() => {
                                if (isRecording) {
                                    void onStopRecording();
                                } else if (recorderStatus.phase === "idle") {
                                    setRecordMenuOpen(open => !open);
                                }
                            }}
                            aria-expanded={recordMenuOpen}
                            aria-label={isRecording ? "Detener grabación" : "Grabar pantalla"}
                            className={`matte-surface matte-surface-interactive matte-press flex min-w-0 flex-1 cursor-pointer items-center justify-center gap-2 rounded-full px-3 py-2 text-[13px] font-medium disabled:cursor-wait disabled:opacity-70 ${
                                isRecording
                                    ? "bg-[var(--km-hud-hot)] text-white"
                                    : "bg-[var(--km-surface-elevated)] text-[var(--km-text-primary)] hover:bg-[var(--km-surface-hover)]"
                            }`}
                        >
                            <span
                                aria-hidden="true"
                                className={`h-2 w-2 shrink-0 rounded-full ${
                                    isRecording ? "km-rec-pulse bg-white" : "bg-[var(--km-hud-hot)]"
                                }`}
                            />
                            <span className="truncate">
                                {isRecording
                                    ? `Detener · ${Math.floor(liveElapsedSecs / 60)
                                          .toString()
                                          .padStart(2, "0")}:${Math.floor(liveElapsedSecs % 60)
                                          .toString()
                                          .padStart(2, "0")}`
                                    : recorderStatus.phase === "converting"
                                      ? "Convirtiendo GIF…"
                                      : recorderStatus.phase === "selecting"
                                        ? "Eligiendo…"
                                        : "Grabar pantalla"}
                            </span>
                        </button>
                        {isRecording ? (
                            <button
                                type="button"
                                onClick={() => void onTogglePauseRecording()}
                                title={recorderStatus.phase === "paused" ? "Reanudar" : "Pausar"}
                                aria-label={
                                    recorderStatus.phase === "paused" ? "Reanudar grabación" : "Pausar grabación"
                                }
                                className="matte-press-sm flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--km-surface-elevated)] text-[var(--km-text-primary)] hover:bg-[var(--km-surface-hover)]"
                            >
                                {recorderStatus.phase === "paused" ? (
                                    <svg
                                        width="10"
                                        height="10"
                                        viewBox="0 0 12 12"
                                        fill="currentColor"
                                        aria-hidden="true"
                                    >
                                        <path d="M3 2.2L10 6L3 9.8V2.2Z" />
                                    </svg>
                                ) : (
                                    <svg
                                        width="10"
                                        height="10"
                                        viewBox="0 0 12 12"
                                        fill="currentColor"
                                        aria-hidden="true"
                                    >
                                        <rect x="2.5" y="2" width="2.5" height="8" rx="0.8" />
                                        <rect x="7" y="2" width="2.5" height="8" rx="0.8" />
                                    </svg>
                                )}
                            </button>
                        ) : null}
                    </div>

                    <button
                        type="button"
                        onClick={onEnterMiniPill}
                        className="matte-surface matte-surface-interactive matte-press flex cursor-pointer items-center justify-center gap-2 rounded-full bg-[var(--km-surface-elevated)] px-3.5 py-2 text-[13px] font-medium text-[var(--km-text-primary)] hover:bg-[var(--km-surface-hover)]"
                    >
                        <svg
                            width="13.5"
                            height="13.5"
                            viewBox="0 0 16 16"
                            fill="none"
                            aria-hidden="true"
                            className="shrink-0 text-[var(--km-accent)]"
                        >
                            <rect
                                x="2"
                                y="4.5"
                                width="12"
                                height="7"
                                rx="3.5"
                                stroke="currentColor"
                                strokeWidth="1.4"
                            />
                            <circle cx="5.7" cy="8" r="1.2" fill="currentColor" />
                            <circle cx="10.3" cy="8" r="1.2" fill="currentColor" />
                        </svg>
                        <span className="truncate">Modo Píldora</span>
                    </button>
                </div>
            </SurfaceCard>
            {recordMenuOpen && typeof document !== "undefined"
                ? createPortal(
                      <div
                          ref={recordMenuRef}
                          role="menu"
                          aria-label="Opciones de grabación"
                          style={{
                              top: `${recordMenuPos.top}px`,
                              right: `${recordMenuPos.right}px`,
                              backgroundColor: "var(--km-overlay-card)",
                              border: "1px solid var(--km-border-hover)",
                              boxShadow: "var(--km-overlay-shadow)",
                          }}
                          className="animate-overlay-in fixed z-[9999] flex max-h-[calc(100vh-24px)] w-[276px] flex-col gap-1 overflow-y-auto rounded-[20px] p-2 backdrop-blur-md"
                      >
                          {RECORDING_MENU_ITEMS.map(item => (
                              <button
                                  key={item.mode}
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                      setRecordMenuOpen(false);
                                      void onStartRecording(item.mode);
                                  }}
                                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[13px] px-3 py-2 text-left transition-colors hover:bg-[var(--km-surface-hover)]"
                              >
                                  <span className="text-[13.5px] font-medium text-[var(--km-text-primary)]">
                                      {item.label}
                                  </span>
                                  <span className="text-[12px] text-[var(--km-text-muted)]">{item.hint}</span>
                              </button>
                          ))}
                          <div style={{ borderTop: "1px solid var(--km-divider)" }} className="my-0.5" />
                          {recorderStatus.hasSpectacle ? (
                              <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                      setRecordMenuOpen(false);
                                      void onLaunchSpectacle();
                                  }}
                                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[13px] px-3 py-2 text-left transition-colors hover:bg-[var(--km-surface-hover)]"
                              >
                                  <span className="text-[13.5px] font-medium text-[var(--km-text-primary)]">
                                      Usar herramienta del sistema
                                  </span>
                                  <span className="text-[12px] text-[var(--km-text-muted)]">Spectacle</span>
                              </button>
                          ) : null}
                          <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                  setRecordMenuOpen(false);
                                  void onOpenRecordingsFolder();
                              }}
                              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[13px] px-3 py-2 text-left transition-colors hover:bg-[var(--km-surface-hover)]"
                          >
                              <span className="text-[13px] text-[var(--km-text-secondary)]">
                                  Abrir carpeta de grabaciones
                              </span>
                          </button>
                      </div>,
                      document.body,
                  )
                : null}
        </section>
    );
}
