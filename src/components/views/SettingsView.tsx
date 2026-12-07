import { useEffect, useRef, useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import type {
  AdaptiveColorIntensity,
  AppearanceMode,
  AppSettings,
  AutostartStatus,
  FeedbackCategory,
  MotionPreference,
  SettingsSubTab,
  SystemDiagnostics,
  SystemMetrics,
  SystemProfile,
  TelemetryIntervalMs,
  UpdateCheckResult,
  WindowTransparency,
} from "../../types/system";
import {
  APP_VERSION,
  PROJECT_LINKS,
  WEB3FORMS_ACCESS_KEY,
  WEB3FORMS_ENDPOINT,
} from "../../config/appLinks";
import { formatInvokeError } from "../HardwarePanel";
import { PillCapsule, SurfaceCard } from "../ui/SurfaceCard";
import {
  SegmentedControl,
  type SegmentedOption,
} from "../ui/SegmentedControl";
import { MatteSwitch } from "../ui/MatteSwitch";
import { ScrollableView } from "../ui/ScrollableView";

interface SettingsViewProps {
  settings: AppSettings;
  profile: SystemProfile | null;
  metrics: SystemMetrics;
  autostart: AutostartStatus;
  autostartBusy: boolean;
  activeSubTab: SettingsSubTab;
  onChangeSubTab: (tab: SettingsSubTab) => void;
  updateInfo: UpdateCheckResult | null;
  checkingUpdates: boolean;
  lastCheckedAt: number | null;
  onCheckForUpdates: () => Promise<void>;
  onChangeTelemetryInterval: (ms: TelemetryIntervalMs) => void;
  onChangeMotionPreference: (motion: MotionPreference) => void;
  onChangeAppearanceMode: (mode: AppearanceMode) => void;
  onChangeAdaptiveColorIntensity: (intensity: AdaptiveColorIntensity) => void;
  onChangeWindowTransparency: (mode: WindowTransparency) => void;
  onToggleShowWelcome: (enabled: boolean) => void;
  onToggleAutostart: (enabled: boolean) => void;
  onToggleStartMinimized: (startMinimized: boolean) => void;
  onToggleMinimizeToTray: (enabled: boolean) => void;
  onTogglePauseWhenHidden: (enabled: boolean) => void;
  onToggleThermalAlerts: (enabled: boolean) => void;
  onHardwareNotice: (message: string | null) => void;
}

const APPEARANCE_OPTIONS: SegmentedOption<AppearanceMode>[] = [
  {
    id: "dark",
    label: "Carbón mate",
    title: "Tema oscuro suave y descansado para la vista.",
  },
  {
    id: "light",
    label: "Claro mate",
    title: "Tema claro de alto contraste para entornos luminosos.",
  },
  {
    id: "adaptive",
    label: "Adaptativo",
    title: "Ajusta automáticamente los acentos de color a tu foto de Portada.",
  },
];

const ADAPTIVE_INTENSITY_OPTIONS: SegmentedOption<AdaptiveColorIntensity>[] = [
  {
    id: "subtle",
    label: "Sutil",
    title: "Tinte discreto y calmado inspirado en la imagen activa.",
  },
  {
    id: "vivid",
    label: "Vivo",
    title: "Acentos más expresivos extraídos de los tonos principales de tu foto.",
  },
];

const BACKDROP_STYLE_OPTIONS: SegmentedOption<WindowTransparency>[] = [
  {
    id: "solid",
    label: "Sólido",
    title: "Fondo mate limpio y uniforme.",
  },
  {
    id: "ambient",
    label: "Cristal ambiental",
    title:
      "Proyecta tu imagen de Portada suavemente desenfocada detrás de las tarjetas.",
  },
];

const DATA_SPEED_OPTIONS: SegmentedOption<`${TelemetryIntervalMs}`>[] = [
  {
    id: "1000",
    label: "Rápida",
    title: "Actualiza temperaturas y gráficas cada segundo.",
  },
  {
    id: "2000",
    label: "Normal",
    title: "Equilibrio recomendado: lecturas cada 2 segundos con gasto mínimo.",
  },
  {
    id: "3000",
    label: "Suave",
    title: "Actualiza cada 3 segundos para máxima ligereza en batería.",
  },
];

const ANIMATION_OPTIONS: SegmentedOption<MotionPreference>[] = [
  {
    id: "auto",
    label: "Automático",
    title: "Transiciones fluidas y giro suave de iconos.",
  },
  {
    id: "reduced",
    label: "Reducido",
    title: "Desactiva giros y desplazamientos para una interfaz estática.",
  },
];

const FEEDBACK_CATEGORIES: SegmentedOption<FeedbackCategory>[] = [
  { id: "Sugerencia", label: "Sugerencia" },
  { id: "Fallo", label: "Fallo" },
  { id: "Comentario", label: "Comentario" },
];

type FeedbackStatus =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "success"; text: string }
  | { kind: "error"; text: string };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === "function"
    ) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback para WebKitGTK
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

function ExternalLinkIcon() {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 12 12"
      fill="none"
      aria-hidden="true"
      className="shrink-0 opacity-75"
    >
      <path
        d="M4.5 2.5H9.5V7.5M9.25 2.75L2.75 9.25"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function formatDataSpeedLabel(ms: TelemetryIntervalMs): string {
  if (ms === 1000) return "Rápida (1s)";
  if (ms === 3000) return "Suave (3s)";
  return "Normal (2s)";
}

export function SettingsView({
  settings,
  profile,
  metrics,
  autostart,
  autostartBusy,
  activeSubTab,
  onChangeSubTab,
  updateInfo,
  checkingUpdates,
  lastCheckedAt,
  onCheckForUpdates,
  onChangeTelemetryInterval,
  onChangeMotionPreference,
  onChangeAppearanceMode,
  onChangeAdaptiveColorIntensity,
  onChangeWindowTransparency,
  onToggleShowWelcome,
  onToggleAutostart,
  onToggleStartMinimized,
  onToggleMinimizeToTray,
  onTogglePauseWhenHidden,
  onToggleThermalAlerts,
  onHardwareNotice,
}: SettingsViewProps) {
  const [diagnostics, setDiagnostics] = useState<SystemDiagnostics | null>(
    null,
  );
  const [techInfoOpen, setTechInfoOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [installCmdCopied, setInstallCmdCopied] = useState(false);
  const [openingLink, setOpeningLink] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const installCopyTimerRef = useRef<number | null>(null);

  // Estado del Buzón de sugerencias (Web3Forms)
  const [feedbackCategory, setFeedbackCategory] =
    useState<FeedbackCategory>("Sugerencia");
  const [feedbackMessage, setFeedbackMessage] = useState("");
  const [feedbackEmail, setFeedbackEmail] = useState("");
  const [attachDiagnostics, setAttachDiagnostics] = useState(false);
  const [botcheck, setBotcheck] = useState(false);
  const [feedbackStatus, setFeedbackStatus] = useState<FeedbackStatus>({
    kind: "idle",
  });

  useEffect(() => {
    let active = true;
    invoke<SystemDiagnostics>("get_system_diagnostics")
      .then((data) => {
        if (active) setDiagnostics(data);
      })
      .catch((err) => {
        if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
          console.error("Error leyendo diagnóstico del sistema:", err);
        }
      });

    return () => {
      active = false;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (installCopyTimerRef.current !== null) {
        window.clearTimeout(installCopyTimerRef.current);
      }
    };
  }, []);

  const appVersion =
    diagnostics?.appVersion ??
    profile?.appVersion ??
    updateInfo?.currentVersion ??
    APP_VERSION;
  const distroName = diagnostics?.distroName ?? profile?.distroName ?? "Linux";
  const kernelVersion =
    diagnostics?.kernelVersion ?? profile?.kernelVersion ?? "—";
  const modelName =
    diagnostics?.modelName ?? profile?.modelName ?? metrics.productName;
  const boardName = diagnostics?.boardName ?? profile?.boardName ?? "";

  const driverSummary =
    diagnostics?.driver.summary ??
    (profile?.hardwareBackend === "linuwu-sense"
      ? "linuwu_sense"
      : profile?.hardwareBackend === "asus"
        ? "asus_nb_wmi"
        : profile?.hardwareBackend === "acpi"
          ? "ACPI Profile"
          : "sysfs genérico");

  const helperOk = diagnostics
    ? diagnostics.permissions.helperInstalled &&
      diagnostics.permissions.helperExecutable
    : metrics.hardware.helperInstalled;

  const polkitLabel =
    diagnostics?.permissions.polkitSummary ??
    (helperOk ? "Autorización lista" : "Modo solo lectura (sin helper)");

  const buildCompactDiagnosticText = () =>
    [
      `Klementine: v${appVersion}`,
      `Distribución: ${distroName}`,
      `Kernel: ${kernelVersion}`,
      `Modelo: ${modelName}${boardName && boardName !== modelName ? ` (${boardName})` : ""}`,
      `Driver: ${driverSummary}`,
      `Helper: ${helperOk ? "Instalado" : "No instalado"}`,
      `Permisos: ${polkitLabel}`,
    ].join("\n");

  const handleCopyDiagnostic = async () => {
    const gpuSummary =
      profile?.gpus && profile.gpus.length > 0
        ? profile.gpus.map((g) => `${g.name} (${g.driver})`).join(" | ")
        : (metrics.gpuDetail.dedicated?.name ??
          metrics.gpuDetail.integrated?.name ??
          "No detectada");

    const lines = [
      `Klementine v${appVersion} — Información técnica`,
      `Distribución: ${distroName}`,
      `Kernel: ${kernelVersion}`,
      `Modelo: ${modelName}${boardName && boardName !== modelName ? ` (${boardName})` : ""}`,
      `CPU: ${profile?.cpuModel || metrics.cpuDetail.modelName || "—"} (${metrics.cpuDetail.physicalCores}C/${metrics.cpuDetail.logicalThreads}T)`,
      `GPU: ${gpuSummary}`,
      `Driver: ${driverSummary}`,
      `Control del sistema: ${diagnostics?.permissions.helperPath ?? "/usr/local/bin/klementine-helper"} (${helperOk ? "Activo" : "No instalado"})`,
      `Polkit: ${polkitLabel}`,
      `Estado actual: CPU ${Math.round(metrics.cpuTempC)}°C (${metrics.hardware.cpuLimitMode} ${metrics.hardware.cpuMaxPerfPct}%) · Fans ${metrics.fansRpm[0] ?? 0}/${metrics.fansRpm[1] ?? 0} RPM (${metrics.hardware.fanMode}) · Batería 80% ${metrics.hardware.batteryLimiter ? "ON" : "OFF"}`,
      `Velocidad de datos: ${formatDataSpeedLabel(settings.telemetryIntervalMs)} · Apariencia: ${settings.appearanceMode}${settings.appearanceMode === "adaptive" ? ` (${settings.adaptiveColorIntensity})` : ""} · Fondo: ${settings.windowTransparency} · Animaciones: ${settings.motionPreference}`,
    ];

    const ok = await copyTextToClipboard(lines.join("\n"));
    if (ok) {
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 2000);
    } else {
      onHardwareNotice("No se pudo copiar la información al portapapeles.");
    }
  };

  const handleCopyInstallCommand = async () => {
    const ok = await copyTextToClipboard("sudo ./scripts/install-helper.sh");
    if (ok) {
      setInstallCmdCopied(true);
      if (installCopyTimerRef.current !== null) {
        window.clearTimeout(installCopyTimerRef.current);
      }
      installCopyTimerRef.current = window.setTimeout(() => {
        setInstallCmdCopied(false);
        installCopyTimerRef.current = null;
      }, 2200);
    } else {
      onHardwareNotice("No se pudo copiar el comando al portapapeles.");
    }
  };

  const handleOpenExternal = async (key: string, url: string) => {
    setOpeningLink(key);
    try {
      await invoke("open_external_url", { url });
    } catch (err) {
      onHardwareNotice(formatInvokeError(err));
    } finally {
      setOpeningLink(null);
    }
  };

  const submitViaFetch = async (
    trimmedMessage: string,
    trimmedEmail: string,
    diagnosticBlock: string | null,
  ) => {
    const fullMessage = diagnosticBlock
      ? `${trimmedMessage}\n\n--- Diagnóstico técnico adjunto ---\n${diagnosticBlock}`
      : trimmedMessage;

    const payload: Record<string, unknown> = {
      access_key: WEB3FORMS_ACCESS_KEY,
      subject: `[Klementine] ${feedbackCategory}`,
      from_name: "Klementine Desktop",
      category: feedbackCategory,
      message: fullMessage,
      botcheck: false,
    };

    if (trimmedEmail) {
      payload.email = trimmedEmail;
      payload.replyto = trimmedEmail;
    }

    const res = await fetch(WEB3FORMS_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
    });

    const data = (await res.json().catch(() => null)) as {
      success?: boolean;
      message?: string;
    } | null;

    if (!res.ok || !data?.success) {
      throw new Error(
        data?.message || "No se pudo completar el envío. Inténtalo más tarde.",
      );
    }
  };

  const handleSubmitFeedback = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (feedbackStatus.kind === "sending") return;

    const trimmedMessage = feedbackMessage.trim();
    const trimmedEmail = feedbackEmail.trim();

    if (trimmedMessage.length < 5) {
      setFeedbackStatus({
        kind: "error",
        text: "Escribe al menos 5 caracteres para enviar tu mensaje.",
      });
      return;
    }

    if (trimmedEmail && !EMAIL_PATTERN.test(trimmedEmail)) {
      setFeedbackStatus({
        kind: "error",
        text: "Introduce un correo válido o deja el campo vacío.",
      });
      return;
    }

    if (botcheck) {
      setFeedbackMessage("");
      setFeedbackStatus({
        kind: "success",
        text: "Mensaje enviado correctamente. Gracias por tu aporte.",
      });
      return;
    }

    const diagnosticBlock = attachDiagnostics
      ? buildCompactDiagnosticText()
      : null;

    setFeedbackStatus({ kind: "sending" });

    try {
      try {
        await invoke("submit_feedback", {
          request: {
            accessKey: WEB3FORMS_ACCESS_KEY,
            endpoint: WEB3FORMS_ENDPOINT,
            category: feedbackCategory,
            message: trimmedMessage,
            replyEmail: trimmedEmail || null,
            diagnostics: diagnosticBlock,
            botcheck: false,
          },
        });
      } catch (tauriErr) {
        const errMsg = formatInvokeError(tauriErr);
        const shouldFallbackFetch =
          errMsg.includes("CURL_UNAVAILABLE") ||
          errMsg.includes("__TAURI_INTERNALS__") ||
          typeof window === "undefined" ||
          !("__TAURI_INTERNALS__" in window);
        if (shouldFallbackFetch) {
          await submitViaFetch(trimmedMessage, trimmedEmail, diagnosticBlock);
        } else {
          throw new Error(errMsg);
        }
      }

      setFeedbackMessage("");
      setFeedbackEmail("");
      setFeedbackStatus({
        kind: "success",
        text: "Mensaje enviado. Gracias por ayudar a mejorar Klementine.",
      });
    } catch (err) {
      const msg = formatInvokeError(err);
      const offline =
        (typeof navigator !== "undefined" && navigator.onLine === false) ||
        msg.toLowerCase().includes("failed to fetch") ||
        msg.toLowerCase().includes("networkerror");
      setFeedbackStatus({
        kind: "error",
        text: offline
          ? "Sin conexión a internet. Comprueba tu red e inténtalo de nuevo."
          : msg,
      });
    }
  };

  const subTabOptions: SegmentedOption<SettingsSubTab>[] = [
    {
      id: "Personalizar",
      label: "Personalizar",
      title: "Colores, animaciones, velocidad de datos y segundo plano",
    },
    {
      id: "Actualizaciones",
      label: "Actualizaciones",
      title: "Buscar nuevas versiones e información técnica del equipo",
      badgeDot: Boolean(updateInfo?.updateAvailable),
    },
    {
      id: "Comunidad",
      label: "Comunidad",
      title: "Buzón de sugerencias y enlaces del proyecto abierto",
    },
  ];

  const formattedCheckTime = lastCheckedAt
    ? new Date(lastCheckedAt).toLocaleTimeString("es-ES", {
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;

  const updateBadgeLabel = checkingUpdates
    ? "Comprobando…"
    : updateInfo?.status === "update_available"
      ? `Nueva v${updateInfo.latestVersion}`
      : updateInfo?.status === "up_to_date"
        ? "Al día"
        : updateInfo?.status === "no_releases"
          ? "Versión inicial"
          : updateInfo?.status === "offline"
            ? "Sin conexión"
            : updateInfo
              ? "No disponible"
              : "Listo para comprobar";

  const updateStatusSummary = checkingUpdates
    ? "Consultando las versiones publicadas en GitHub Releases…"
    : updateInfo
      ? updateInfo.message
      : "Comprueba en un clic si existe una nueva versión oficial disponible para descargar.";

  return (
    <ScrollableView className="flex flex-col gap-[clamp(1rem,1.85vh,1.75rem)]">
      {/* Barra superior limpia con título y 3 sub-pestañas tipo cápsula */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-4">
        <h1 className="text-[clamp(1.9rem,2.6vw,2.9rem)] leading-none font-light tracking-[-0.02em] text-[var(--km-text-heading)]">
          Ajustes
        </h1>

        <SegmentedControl
          options={subTabOptions}
          value={activeSubTab}
          onChange={onChangeSubTab}
          ariaLabel="Secciones de ajustes"
          className="w-[clamp(340px,36vw,480px)] shrink-0"
        />
      </div>

      {/* SUB-PESTAÑA 1: PERSONALIZAR */}
      {activeSubTab === "Personalizar" ? (
        <div className="grid grid-cols-12 items-start gap-[clamp(1.05rem,2vw,2.05rem)]">
          {/* Tarjeta izquierda: Apariencia, fondo, velocidad, animaciones y bienvenida */}
          <SurfaceCard
            interactive
            staggerIndex={0}
            className="col-span-7 flex h-auto flex-col gap-3.5 p-[clamp(1.2rem,1.8vw,1.75rem)]"
          >
            <div className="flex flex-col gap-0.5">
              <h2 className="text-[clamp(14px,1.05vw,16px)] font-normal text-[var(--km-text-primary)]">
                Estilo e interfaz
              </h2>
              <p className="text-[clamp(11px,0.82vw,12.5px)] text-[var(--km-text-muted)]">
                Elige cómo se ve y con qué ritmo se mueve Klementine.
              </p>
            </div>

            {/* Apariencia */}
            <div className="flex flex-col gap-1.5">
              <span className="text-[clamp(12px,0.88vw,13.5px)] text-[var(--km-text-strong)]">
                Apariencia
              </span>
              <SegmentedControl
                options={APPEARANCE_OPTIONS}
                value={settings.appearanceMode}
                onChange={onChangeAppearanceMode}
                ariaLabel="Modo de apariencia"
              />
            </div>

            {/* Intensidad (visible en modo Adaptativo) */}
            {settings.appearanceMode === "adaptive" ? (
              <div className="flex flex-col gap-1.5 rounded-[18px] bg-[var(--km-surface-subtle)] p-[clamp(0.75rem,1vw,0.95rem)] transition-colors duration-300">
                <span className="text-[clamp(11.5px,0.86vw,13px)] text-[var(--km-text-strong)]">
                  Intensidad
                </span>
                <SegmentedControl
                  options={ADAPTIVE_INTENSITY_OPTIONS}
                  value={settings.adaptiveColorIntensity}
                  onChange={onChangeAdaptiveColorIntensity}
                  ariaLabel="Intensidad del color adaptativo"
                />
              </div>
            ) : null}

            {/* Estilo de fondo */}
            <div className="flex flex-col gap-1.5">
              <span className="text-[clamp(12px,0.88vw,13.5px)] text-[var(--km-text-strong)]">
                Estilo de fondo
              </span>
              <SegmentedControl
                options={BACKDROP_STYLE_OPTIONS}
                value={settings.windowTransparency}
                onChange={onChangeWindowTransparency}
                ariaLabel="Estilo de fondo"
              />
            </div>

            {/* Velocidad de datos y Animaciones */}
            <div className="grid grid-cols-2 gap-[clamp(0.75rem,1.15vw,1.15rem)]">
              <div className="flex flex-col gap-1.5">
                <span className="text-[clamp(12px,0.88vw,13.5px)] text-[var(--km-text-strong)]">
                  Velocidad de datos
                </span>
                <SegmentedControl
                  options={DATA_SPEED_OPTIONS}
                  value={`${settings.telemetryIntervalMs}`}
                  onChange={(val) =>
                    onChangeTelemetryInterval(Number(val) as TelemetryIntervalMs)
                  }
                  ariaLabel="Velocidad de actualización de datos"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-[clamp(12px,0.88vw,13.5px)] text-[var(--km-text-strong)]">
                  Animaciones
                </span>
                <SegmentedControl
                  options={ANIMATION_OPTIONS}
                  value={settings.motionPreference}
                  onChange={onChangeMotionPreference}
                  ariaLabel="Preferencia de animaciones"
                />
              </div>
            </div>

            {/* Switch de pantalla de bienvenida */}
            <div
              style={{ borderTop: "1px solid var(--km-divider)" }}
              className="pt-3"
            >
              <MatteSwitch
                label="Mostrar bienvenida al abrir"
                title="Muestra la portada de bienvenida con el botón Empezar cuando abres Klementine normalmente."
                enabled={settings.showWelcomeOnStart}
                onToggle={() =>
                  onToggleShowWelcome(!settings.showWelcomeOnStart)
                }
                className="w-full py-[clamp(8px,0.9vh,10px)]"
              />
            </div>
          </SurfaceCard>

          {/* Tarjeta derecha: Segundo plano */}
          <SurfaceCard
            interactive
            staggerIndex={1}
            className="col-span-5 flex h-auto flex-col gap-3.5 p-[clamp(1.2rem,1.8vw,1.75rem)]"
          >
            <div className="flex flex-col gap-0.5">
              <h2 className="text-[clamp(14px,1.05vw,16px)] font-normal text-[var(--km-text-primary)]">
                Segundo plano
              </h2>
              <p className="text-[clamp(11px,0.82vw,12.5px)] text-[var(--km-text-muted)]">
                Bandeja del sistema, inicio automático y avisos de calor.
              </p>
            </div>

            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <MatteSwitch
                  label="Iniciar con el sistema"
                  title="Abre Klementine automáticamente al iniciar sesión en Linux."
                  enabled={autostart.enabled}
                  disabled={autostartBusy}
                  onToggle={() => onToggleAutostart(!autostart.enabled)}
                  className="w-full py-[clamp(8px,0.9vh,10px)]"
                />
                <p className="truncate px-3 text-[11px] leading-snug text-[var(--km-text-muted)]">
                  Abre Klementine automáticamente al iniciar sesión.
                </p>
              </div>

              <div className="flex flex-col gap-1">
                <MatteSwitch
                  label="Iniciar en segundo plano"
                  title="Si inicia con el sistema, arranca oculto en la bandeja sin mostrar ventana ni bienvenida."
                  enabled={autostart.enabled && autostart.startMinimized}
                  disabled={autostartBusy || !autostart.enabled}
                  onToggle={() =>
                    onToggleStartMinimized(!autostart.startMinimized)
                  }
                  className="w-full py-[clamp(8px,0.9vh,10px)]"
                />
                <p className="truncate px-3 text-[11px] leading-snug text-[var(--km-text-muted)]">
                  Arranca oculto en la bandeja sin abrir la ventana principal.
                </p>
              </div>

              <div className="flex flex-col gap-1">
                <MatteSwitch
                  label="Minimizar a la bandeja al cerrar"
                  title="Al pulsar la X, mantiene Klementine disponible en el icono de la bandeja del sistema."
                  enabled={settings.minimizeToTrayOnClose}
                  onToggle={() =>
                    onToggleMinimizeToTray(!settings.minimizeToTrayOnClose)
                  }
                  className="w-full py-[clamp(8px,0.9vh,10px)]"
                />
                <p className="truncate px-3 text-[11px] leading-snug text-[var(--km-text-muted)]">
                  Al cerrar la ventana, deja Klementine accesible en la bandeja.
                </p>
              </div>

              <div className="flex flex-col gap-1">
                <MatteSwitch
                  label="Pausar monitoreo al ocultar"
                  title="Detiene la lectura de sensores cuando la ventana está oculta para no gastar batería."
                  enabled={settings.pauseWhenHidden}
                  onToggle={() =>
                    onTogglePauseWhenHidden(!settings.pauseWhenHidden)
                  }
                  className="w-full py-[clamp(8px,0.9vh,10px)]"
                />
                <p className="truncate px-3 text-[11px] leading-snug text-[var(--km-text-muted)]">
                  Detiene los sensores cuando la ventana está oculta para ahorrar batería.
                </p>
              </div>

              <div className="flex flex-col gap-1">
                <MatteSwitch
                  label="Alertas térmicas"
                  title="Envía un aviso discreto del escritorio si el procesador supera 90 °C de forma sostenida."
                  enabled={settings.thermalAlertsEnabled}
                  onToggle={() =>
                    onToggleThermalAlerts(!settings.thermalAlertsEnabled)
                  }
                  className="w-full py-[clamp(8px,0.9vh,10px)]"
                />
                <p className="truncate px-3 text-[11px] leading-snug text-[var(--km-text-muted)]">
                  Avisa discretamente si la CPU supera 90 °C de forma sostenida.
                </p>
              </div>
            </div>
          </SurfaceCard>
        </div>
      ) : null}

      {/* SUB-PESTAÑA 2: ACTUALIZACIONES + INFORMACIÓN TÉCNICA PLEGABLE */}
      {activeSubTab === "Actualizaciones" ? (
        <div className="flex flex-col gap-[clamp(1rem,1.75vh,1.55rem)]">
          {/* Tarjeta protagonista de Actualizaciones */}
          <SurfaceCard
            interactive
            staggerIndex={0}
            className="flex h-auto flex-col gap-4 p-[clamp(1.25rem,1.95vw,1.95rem)]"
          >
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex flex-col gap-1.5">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="text-[clamp(11px,0.82vw,12.5px)] text-[var(--km-text-muted)]">
                    Versión instalada
                  </span>
                  <PillCapsule
                    elevated
                    className="flex items-center gap-2 px-3 py-0.5 text-[clamp(10.5px,0.8vw,12px)] text-[var(--km-text-strong)]"
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        updateInfo?.updateAvailable ||
                        updateInfo?.status === "up_to_date"
                          ? "bg-[var(--km-accent)]"
                          : "bg-[var(--km-dot-inactive)]"
                      }`}
                    />
                    <span>{updateBadgeLabel}</span>
                  </PillCapsule>
                  {formattedCheckTime ? (
                    <span className="font-mono-num text-[clamp(10px,0.74vw,11.25px)] text-[var(--km-text-faint)]">
                      Comprobado {formattedCheckTime}
                    </span>
                  ) : null}
                </div>

                <div className="flex items-baseline gap-3">
                  <h2 className="text-[clamp(1.55rem,2.2vw,2.25rem)] leading-none font-light tracking-[-0.02em] text-[var(--km-text-heading)]">
                    Klementine{" "}
                    <span className="font-mono-num">v{appVersion}</span>
                  </h2>
                  {updateInfo?.updateAvailable && updateInfo.latestVersion ? (
                    <span className="font-mono-num text-[clamp(12px,0.92vw,14px)] text-[var(--km-text-secondary)]">
                      → v{updateInfo.latestVersion}
                    </span>
                  ) : null}
                </div>

                <p className="max-w-[68ch] text-[clamp(12px,0.9vw,14px)] leading-relaxed text-[var(--km-text-secondary)]">
                  {updateStatusSummary}
                </p>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={checkingUpdates}
                  onClick={() => void onCheckForUpdates()}
                  className={`matte-surface matte-surface-interactive matte-press flex cursor-pointer items-center gap-2 rounded-full px-5 py-2.5 text-[clamp(12px,0.88vw,13.5px)] disabled:cursor-not-allowed disabled:opacity-60 ${
                    updateInfo?.updateAvailable
                      ? "bg-[var(--km-surface-elevated)] font-normal text-[var(--km-text-primary)] hover:bg-[var(--km-surface-hover)]"
                      : "bg-[var(--km-accent)] font-medium text-[var(--km-accent-fg)] hover:bg-[var(--km-accent-hover)]"
                  }`}
                >
                  <span>
                    {checkingUpdates
                      ? "Comprobando…"
                      : "Buscar actualizaciones"}
                  </span>
                </button>

                {updateInfo?.updateAvailable && updateInfo.releaseUrl ? (
                  <button
                    type="button"
                    disabled={openingLink === "release"}
                    onClick={() =>
                      void handleOpenExternal("release", updateInfo.releaseUrl!)
                    }
                    className="matte-surface matte-surface-interactive matte-press flex cursor-pointer items-center gap-2 rounded-full bg-[var(--km-accent)] px-5 py-2.5 text-[clamp(12px,0.88vw,13.5px)] font-medium text-[var(--km-accent-fg)] hover:bg-[var(--km-accent-hover)] disabled:opacity-55"
                  >
                    <span>Descargar actualización</span>
                    <ExternalLinkIcon />
                  </button>
                ) : null}
              </div>
            </div>

            {/* Bloque limpio de notas de versión */}
            <div className="flex h-auto flex-col gap-2 rounded-[18px] bg-[var(--km-surface-subtle)] px-4 py-3.5 transition-colors duration-300">
              <div className="flex items-center justify-between gap-2 text-[clamp(11px,0.82vw,12.5px)]">
                <span className="font-normal text-[var(--km-text-strong)]">
                  {updateInfo?.latestVersion
                    ? `Notas de la versión v${updateInfo.latestVersion}`
                    : `Novedades de Klementine v${appVersion}`}
                </span>
                <span className="font-mono-num text-[clamp(10px,0.74vw,11.25px)] text-[var(--km-text-faint)]">
                  GitHub Releases
                </span>
              </div>

              <div className="matte-scroll max-h-[240px] overflow-y-auto pr-1 text-[clamp(11.75px,0.86vw,13.25px)] leading-relaxed whitespace-pre-line text-[var(--km-text-muted)]">
                {updateInfo?.notes
                  ? updateInfo.notes
                  : "• Interfaz limpia y didáctica con micro-ayudas claras e indicadores cercanos de temperatura.\n• Pantalla de bienvenida con espera activa y botón Empezar.\n• Comprobador nativo de actualizaciones en Rust contra GitHub Releases.\n• Diseño responsivo perfeccionado en Ventiladores, CPU y Ajustes."}
              </div>
            </div>
          </SurfaceCard>

          {/* Fila discreta y plegable: Información técnica del equipo (cerrada por defecto) */}
          <SurfaceCard
            interactive
            staggerIndex={1}
            className="flex shrink-0 flex-col overflow-hidden"
          >
            <button
              type="button"
              aria-expanded={techInfoOpen}
              onClick={() => setTechInfoOpen((prev) => !prev)}
              className="flex w-full cursor-pointer items-center justify-between gap-4 px-[clamp(1.25rem,1.95vw,1.95rem)] py-[clamp(0.95rem,1.5vh,1.25rem)] text-left"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="text-[clamp(12.5px,0.95vw,14.5px)] font-normal text-[var(--km-text-primary)]">
                  Información técnica del equipo
                </span>
                <span className="font-mono-num hidden truncate text-[clamp(10.5px,0.78vw,12px)] text-[var(--km-text-faint)] sm:inline">
                  {distroName} · {helperOk ? "Control activo" : "Solo lectura"}
                </span>
              </div>

              <svg
                width="14"
                height="14"
                viewBox="0 0 14 14"
                fill="none"
                aria-hidden="true"
                className={`shrink-0 text-[var(--km-text-muted)] transition-transform duration-200 ${
                  techInfoOpen ? "rotate-180" : "rotate-0"
                }`}
              >
                <path
                  d="M3.25 5.25L7 9L10.75 5.25"
                  stroke="currentColor"
                  strokeWidth="1.45"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>

            {techInfoOpen ? (
              <div
                style={{ borderTop: "1px solid var(--km-divider)" }}
                className="flex flex-col gap-3.5 px-[clamp(1.25rem,1.95vw,1.95rem)] pt-3.5 pb-[clamp(1.1rem,1.7vh,1.45rem)]"
              >
                <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
                  <div className="flex flex-col gap-0.5 rounded-[16px] bg-[var(--km-surface-subtle)] px-3.5 py-2.5">
                    <span className="text-[10.5px] text-[var(--km-text-muted)]">
                      Distribución
                    </span>
                    <span className="truncate text-[12.5px] text-[var(--km-text-primary)]">
                      {distroName}
                    </span>
                  </div>

                  <div className="flex flex-col gap-0.5 rounded-[16px] bg-[var(--km-surface-subtle)] px-3.5 py-2.5">
                    <span className="text-[10.5px] text-[var(--km-text-muted)]">
                      Kernel
                    </span>
                    <span
                      title={kernelVersion}
                      className="font-mono-num truncate text-[12.5px] text-[var(--km-text-primary)]"
                    >
                      {kernelVersion}
                    </span>
                  </div>

                  <div className="flex flex-col gap-0.5 rounded-[16px] bg-[var(--km-surface-subtle)] px-3.5 py-2.5">
                    <span className="text-[10.5px] text-[var(--km-text-muted)]">
                      Modelo
                    </span>
                    <span
                      title={modelName}
                      className="truncate text-[12.5px] text-[var(--km-text-primary)]"
                    >
                      {modelName}
                    </span>
                  </div>

                  <div className="flex flex-col gap-0.5 rounded-[16px] bg-[var(--km-surface-subtle)] px-3.5 py-2.5">
                    <span className="text-[10.5px] text-[var(--km-text-muted)]">
                      Driver
                    </span>
                    <span
                      title={driverSummary}
                      className="font-mono-num truncate text-[12.5px] text-[var(--km-text-primary)]"
                    >
                      {driverSummary}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 rounded-[16px] bg-[var(--km-surface-subtle)] px-4 py-3">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <div className="flex items-center gap-2 text-[12.5px] text-[var(--km-text-primary)]">
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          helperOk
                            ? "bg-[var(--km-accent)]"
                            : "bg-[var(--km-dot-inactive)]"
                        }`}
                      />
                      <span>
                        Control del sistema:{" "}
                        {helperOk ? "Activo" : "Solo lectura"}
                      </span>
                    </div>
                    <span className="truncate text-[11px] text-[var(--km-text-muted)]">
                      {helperOk
                        ? polkitLabel
                        : "Instala el asistente con sudo ./scripts/install-helper.sh para cambiar perfiles, ventiladores o batería."}
                    </span>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {!helperOk ? (
                      <button
                        type="button"
                        onClick={() => void handleCopyInstallCommand()}
                        className={`matte-surface matte-surface-interactive matte-press cursor-pointer rounded-full px-3.5 py-1.5 text-[11.5px] ${
                          installCmdCopied
                            ? "bg-[var(--km-accent)] font-medium text-[var(--km-accent-fg)]"
                            : "bg-[var(--km-surface-elevated)] text-[var(--km-text-strong)] hover:bg-[var(--km-surface-hover)] hover:text-[var(--km-text-primary)]"
                        }`}
                      >
                        {installCmdCopied
                          ? "Comando copiado"
                          : "Copiar comando"}
                      </button>
                    ) : null}

                    <button
                      type="button"
                      onClick={() => void handleCopyDiagnostic()}
                      className={`matte-surface matte-surface-interactive matte-press cursor-pointer rounded-full px-3.5 py-1.5 text-[11.5px] ${
                        copied
                          ? "bg-[var(--km-accent)] font-medium text-[var(--km-accent-fg)]"
                          : "bg-[var(--km-surface-elevated)] text-[var(--km-text-strong)] hover:bg-[var(--km-surface-hover)] hover:text-[var(--km-text-primary)]"
                      }`}
                    >
                      {copied ? "Copiado" : "Copiar diagnóstico"}
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
          </SurfaceCard>
        </div>
      ) : null}

      {/* SUB-PESTAÑA 3: COMUNIDAD (BUZÓN DE SUGERENCIAS + PROYECTO ABIERTO) */}
      {activeSubTab === "Comunidad" ? (
        <div className="flex flex-col gap-[clamp(1rem,1.75vh,1.55rem)]">
          {/* Buzón de sugerencias (Web3Forms) */}
          <SurfaceCard
            interactive
            staggerIndex={0}
            className="flex h-auto flex-col gap-4 p-[clamp(1.25rem,1.95vw,1.95rem)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-col gap-0.5">
                <h2 className="text-[clamp(14px,1.05vw,16px)] font-normal text-[var(--km-text-primary)]">
                  Buzón de sugerencias
                </h2>
                <p className="text-[clamp(11px,0.82vw,12.5px)] text-[var(--km-text-muted)]">
                  Cuéntanos ideas, mejoras o cualquier detalle que podamos pulir.
                </p>
              </div>

              <SegmentedControl
                options={FEEDBACK_CATEGORIES}
                value={feedbackCategory}
                onChange={(val) => {
                  setFeedbackCategory(val);
                  if (feedbackStatus.kind !== "idle") {
                    setFeedbackStatus({ kind: "idle" });
                  }
                }}
                ariaLabel="Categoría del mensaje"
                className="w-[clamp(265px,26vw,340px)] shrink-0"
              />
            </div>

            <form
              onSubmit={(e) => void handleSubmitFeedback(e)}
              noValidate
              className="grid grid-cols-12 items-start gap-[clamp(1.05rem,1.75vw,1.75rem)]"
            >
              {/* Campo anti-spam oculto (Web3Forms botcheck) */}
              <input
                type="checkbox"
                name="botcheck"
                checked={botcheck}
                onChange={(e) => setBotcheck(e.target.checked)}
                tabIndex={-1}
                aria-hidden="true"
                autoComplete="off"
                className="hidden"
              />

              <div className="col-span-7 flex flex-col gap-1.5">
                <label
                  htmlFor="klementine-feedback-message"
                  className="flex items-center justify-between text-[clamp(11.5px,0.84vw,13px)] text-[var(--km-text-secondary)]"
                >
                  <span>Tu mensaje ({feedbackCategory.toLowerCase()})</span>
                  <span className="font-mono-num text-[clamp(10px,0.74vw,11px)] text-[var(--km-text-faint)]">
                    {feedbackMessage.trim().length}/4000
                  </span>
                </label>
                <textarea
                  id="klementine-feedback-message"
                  rows={6}
                  maxLength={4000}
                  value={feedbackMessage}
                  onChange={(e) => {
                    setFeedbackMessage(e.target.value);
                    if (feedbackStatus.kind === "error") {
                      setFeedbackStatus({ kind: "idle" });
                    }
                  }}
                  placeholder={
                    feedbackCategory === "Fallo"
                      ? "Describe qué ocurrió, en qué pestaña estabas y qué esperabas que pasara..."
                      : feedbackCategory === "Sugerencia"
                        ? "Cuéntanos qué función o mejora te gustaría ver en próximas versiones..."
                        : "Comparte tu experiencia usando Klementine..."
                  }
                  className="matte-input matte-scroll h-[176px] w-full resize-none rounded-[18px] px-3.5 py-2.5 text-[clamp(12px,0.88vw,13.5px)] leading-relaxed"
                />
              </div>

              <div className="col-span-5 flex flex-col gap-3.5">
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="klementine-feedback-email"
                    className="text-[clamp(11.5px,0.84vw,13px)] text-[var(--km-text-secondary)]"
                  >
                    Tu correo (opcional, si quieres respuesta)
                  </label>
                  <input
                    id="klementine-feedback-email"
                    type="email"
                    value={feedbackEmail}
                    onChange={(e) => {
                      setFeedbackEmail(e.target.value);
                      if (feedbackStatus.kind === "error") {
                        setFeedbackStatus({ kind: "idle" });
                      }
                    }}
                    placeholder="opcional@ejemplo.org"
                    className="matte-input w-full rounded-full px-4 py-2 text-[clamp(12px,0.88vw,13.5px)]"
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <MatteSwitch
                    label="Adjuntar resumen técnico del equipo"
                    title="Incluye modelo, distribución Linux y kernel para ayudarnos a reproducir fallos."
                    enabled={attachDiagnostics}
                    onToggle={() => setAttachDiagnostics((prev) => !prev)}
                    className="w-full"
                  />
                  {attachDiagnostics ? (
                    <span className="truncate px-2 text-[clamp(10px,0.74vw,11.25px)] text-[var(--km-text-faint)]">
                      Incluye: {distroName} · {kernelVersion} · {modelName}
                    </span>
                  ) : null}
                </div>

                <div className="flex items-center justify-between gap-3 pt-1">
                  <div
                    aria-live="polite"
                    className="min-w-0 flex-1 text-[clamp(11px,0.8vw,12.25px)]"
                  >
                    {feedbackStatus.kind === "success" ? (
                      <span className="text-[var(--km-text-primary)]">
                        {feedbackStatus.text}
                      </span>
                    ) : feedbackStatus.kind === "error" ? (
                      <span className="text-[var(--km-text-secondary)]">
                        {feedbackStatus.text}
                      </span>
                    ) : null}
                  </div>

                  <button
                    type="submit"
                    disabled={feedbackStatus.kind === "sending"}
                    className="matte-surface matte-surface-interactive matte-press shrink-0 cursor-pointer rounded-full bg-[var(--km-accent)] px-4 py-2 text-[clamp(11.5px,0.85vw,13px)] font-medium text-[var(--km-accent-fg)] hover:bg-[var(--km-accent-hover)] disabled:cursor-not-allowed disabled:opacity-55"
                  >
                    {feedbackStatus.kind === "sending"
                      ? "Enviando…"
                      : "Enviar mensaje"}
                  </button>
                </div>
              </div>
            </form>
          </SurfaceCard>

          {/* Tarjeta sobria Proyecto abierto (sin datos personales) */}
          <SurfaceCard
            interactive
            staggerIndex={1}
            className="flex shrink-0 flex-wrap items-center justify-between gap-5 px-[clamp(1.3rem,2.05vw,2.1rem)] py-[clamp(1.15rem,1.8vh,1.7rem)]"
          >
            <div className="flex min-w-[250px] flex-1 flex-col gap-0.5">
              <h2 className="text-[clamp(13.5px,1.02vw,15.5px)] font-normal text-[var(--km-text-primary)]">
                Proyecto abierto
              </h2>
              <p className="text-[clamp(11.5px,0.85vw,13px)] text-[var(--km-text-muted)]">
                Software libre bajo licencia MIT mantenido por{" "}
                <span className="text-[var(--km-text-strong)]">
                  {PROJECT_LINKS.attribution}
                </span>
                .
              </p>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={openingLink === "github"}
                onClick={() =>
                  void handleOpenExternal("github", PROJECT_LINKS.githubRepo)
                }
                className="matte-surface matte-surface-interactive matte-press flex cursor-pointer items-center gap-2 rounded-full bg-[var(--km-surface-elevated)] px-4 py-2 text-[clamp(11.5px,0.85vw,13px)] text-[var(--km-text-primary)] hover:bg-[var(--km-surface-hover)] disabled:opacity-50"
              >
                <span>Código en GitHub</span>
                <ExternalLinkIcon />
              </button>

              <button
                type="button"
                disabled={openingLink === "issues"}
                onClick={() =>
                  void handleOpenExternal("issues", PROJECT_LINKS.githubIssues)
                }
                className="matte-surface matte-surface-interactive matte-press flex cursor-pointer items-center gap-2 rounded-full bg-[var(--km-surface-elevated)] px-4 py-2 text-[clamp(11.5px,0.85vw,13px)] text-[var(--km-text-secondary)] hover:bg-[var(--km-surface-hover)] hover:text-[var(--km-text-primary)] disabled:opacity-50"
              >
                <span>Reportar un fallo</span>
                <ExternalLinkIcon />
              </button>
            </div>
          </SurfaceCard>
        </div>
      ) : null}
    </ScrollableView>
  );
}
