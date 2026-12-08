import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import klementineIcon from "../../assets/klementine-icon.png";
import { APP_VERSION, PROJECT_LINKS, WEB3FORMS_ACCESS_KEY, WEB3FORMS_ENDPOINT } from "../../config/appLinks";
import type {
    AdaptiveColorIntensity,
    AppearanceMode,
    AppSettings,
    AutostartStatus,
    ComponentActionResult,
    ComponentItem,
    ComponentsOverview,
    FeedbackCategory,
    HardwareState,
    MotionPreference,
    SettingsSubTab,
    SystemDiagnostics,
    SystemMetrics,
    SystemProfile,
    TelemetryIntervalMs,
    UpdateCheckResult,
    UpdateInstallResult,
    UpdateProgressEvent,
    WindowTransparency,
} from "../../types/system";
import { formatInvokeError } from "../HardwarePanel";
import { MarkdownView } from "../ui/MarkdownView";
import { MatteProgressBar } from "../ui/MatteProgressBar";
import { MatteSwitch } from "../ui/MatteSwitch";
import { ScrollableView } from "../ui/ScrollableView";
import { SegmentedControl, type SegmentedOption } from "../ui/SegmentedControl";
import { PillCapsule, SurfaceCard } from "../ui/SurfaceCard";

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
    checkSeq: number;
    installingUpdate: boolean;
    updateProgress: UpdateProgressEvent | null;
    installResult: UpdateInstallResult | null;
    installError: string | null;
    onCheckForUpdates: (manual?: boolean) => Promise<void>;
    onInstallUpdate: () => Promise<void>;
    onRestartApp: () => Promise<void>;
    onSyncHardwareState: (hw: HardwareState) => void;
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
        title: "Proyecta tu imagen de Portada suavemente desenfocada detrás de las tarjetas.",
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

function isInTauri(): boolean {
    return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
    try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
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
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true" className="shrink-0 opacity-80">
            <path
                d="M4.5 2.5H9.5V7.5M9.25 2.75L2.75 9.25"
                stroke="currentColor"
                strokeWidth="1.35"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
        </svg>
    );
}

function RefreshSpinnerIcon({ spinning }: { spinning: boolean }) {
    return (
        <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
            className={`shrink-0 ${spinning ? "km-update-spin" : ""}`}
        >
            <path d="M21 12a9 9 0 1 1-2.64-6.36" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            <path d="M21 4v5h-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
    );
}

function AnimatedCheckBadge() {
    return (
        <div
            style={{
                backgroundColor: "color-mix(in srgb, var(--km-hud-ok) 15%, transparent)",
                border: "1px solid color-mix(in srgb, var(--km-hud-ok) 40%, transparent)",
                color: "var(--km-hud-ok)",
            }}
            className="km-check-pop flex h-12 w-12 shrink-0 items-center justify-center rounded-full"
        >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                    d="M5 12.5L9.8 17.2L19 7.5"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="km-check-draw"
                />
            </svg>
        </div>
    );
}

function formatDataSpeedLabel(ms: TelemetryIntervalMs): string {
    if (ms === 1000) return "Rápida (1s)";
    if (ms === 3000) return "Suave (3s)";
    return "Normal (2s)";
}

function formatBytesMb(bytes: number | null | undefined): string | null {
    if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return null;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function buildFallbackComponentsOverview(distroName: string, helperInstalled: boolean): ComponentsOverview {
    return {
        distroName,
        distroFamily: "arch",
        packageManager: "pacman",
        hasFlatpak: true,
        isAcerLaptop: true,
        components: [
            {
                id: "hardware_helper",
                name: "Control de hardware",
                category: "Permisos del sistema",
                status: helperInstalled ? "installed" : "action_required",
                statusLabel: helperInstalled ? "Control activo" : "Requiere acción",
                summary:
                    "Instala klementine-helper y las reglas Polkit desde los recursos internos con ventana gráfica de contraseña.",
                detail: helperInstalled
                    ? "Regla Polkit activa (autorizada sin contraseña)."
                    : "Necesario para cambiar modos de CPU, velocidad de ventiladores y límite de batería al 80%.",
                actionLabel: helperInstalled ? null : "Activar en 1 clic",
                actionKind: helperInstalled ? null : "install_helper",
                actionUrl: null,
                guidanceCommand: null,
                subItems: [
                    {
                        id: "helper_bin",
                        label: "klementine-helper",
                        installed: helperInstalled,
                        note: helperInstalled ? "/usr/local/bin" : "No instalado",
                    },
                    {
                        id: "polkit_rules",
                        label: "Política Polkit",
                        installed: helperInstalled,
                        note: helperInstalled ? "Activa" : "Pendiente",
                    },
                ],
            },
            {
                id: "linuwu_sense",
                name: "Driver linuwu_sense",
                category: "Módulo del kernel",
                status: "installed",
                statusLabel: "Instalado",
                summary:
                    "Driver de kernel para equipos compatibles con linuwu_sense que habilita control de ventiladores y límite de carga.",
                detail: "Vista previa del navegador: detección real disponible en escritorio.",
                actionLabel: null,
                actionKind: null,
                actionUrl: null,
                guidanceCommand: null,
                subItems: [
                    {
                        id: "linuwu_mod",
                        label: "linuwu_sense",
                        installed: true,
                        note: "linuwu_sense",
                    },
                ],
            },
            {
                id: "screen_recorder",
                name: "Grabación de pantalla",
                category: "Captura por hardware",
                status: "not_installed",
                statusLabel: "No instalado",
                summary:
                    "Combina gpu-screen-recorder y ffmpeg para grabar pantalla y clips con codificación directa en GPU.",
                detail: "Captura acelerada por GPU con impacto mínimo en rendimiento.",
                actionLabel: "Instalar en 1 clic",
                actionKind: "install_recorder",
                actionUrl: null,
                guidanceCommand: null,
                subItems: [
                    {
                        id: "gsr",
                        label: "gpu-screen-recorder",
                        installed: false,
                        note: "No instalado",
                    },
                    {
                        id: "ffmpeg",
                        label: "ffmpeg",
                        installed: false,
                        note: "No instalado",
                    },
                ],
            },
            {
                id: "system_utilities",
                name: "Utilidades del sistema",
                category: "Telemetría y red",
                status: "installed",
                statusLabel: "Instalado",
                summary:
                    "Herramientas ligeras que alimentan métricas avanzadas de GPU NVIDIA y el sistema de actualizaciones.",
                detail: "nvidia-smi y curl disponibles.",
                actionLabel: null,
                actionKind: null,
                actionUrl: null,
                guidanceCommand: null,
                subItems: [
                    {
                        id: "nvidia_smi",
                        label: "nvidia-smi",
                        installed: true,
                        note: "Telemetría NVIDIA, VRAM y procesos",
                    },
                    {
                        id: "curl",
                        label: "curl",
                        installed: true,
                        note: "Actualizaciones y buzón",
                    },
                ],
            },
        ],
    };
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
    checkSeq,
    installingUpdate,
    updateProgress,
    installResult,
    installError,
    onCheckForUpdates,
    onInstallUpdate,
    onRestartApp,
    onSyncHardwareState,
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
    const [diagnostics, setDiagnostics] = useState<SystemDiagnostics | null>(null);
    const [componentsOverview, setComponentsOverview] = useState<ComponentsOverview | null>(null);
    const [checkingComponents, setCheckingComponents] = useState(false);
    const [busyComponentId, setBusyComponentId] = useState<string | null>(null);
    const [copiedCmdId, setCopiedCmdId] = useState<string | null>(null);

    const [techInfoOpen, setTechInfoOpen] = useState(true);
    const [copied, setCopied] = useState(false);
    const [openingLink, setOpeningLink] = useState<string | null>(null);
    const copyTimerRef = useRef<number | null>(null);
    const cmdCopyTimerRef = useRef<number | null>(null);

    // Estado del Buzón de sugerencias (Web3Forms)
    const [feedbackCategory, setFeedbackCategory] = useState<FeedbackCategory>("Sugerencia");
    const [feedbackMessage, setFeedbackMessage] = useState("");
    const [feedbackEmail, setFeedbackEmail] = useState("");
    const [attachDiagnostics, setAttachDiagnostics] = useState(false);
    const [botcheck, setBotcheck] = useState(false);
    const [feedbackStatus, setFeedbackStatus] = useState<FeedbackStatus>({
        kind: "idle",
    });

    const refreshDiagnosticsAndComponents = useCallback(async () => {
        setCheckingComponents(true);
        try {
            if (isInTauri()) {
                const [diagRes, compRes] = await Promise.all([
                    invoke<SystemDiagnostics>("get_system_diagnostics").catch(() => null),
                    invoke<ComponentsOverview>("get_components_status").catch(() => null),
                ]);
                if (diagRes) setDiagnostics(diagRes);
                if (compRes) setComponentsOverview(compRes);
            } else {
                setComponentsOverview(
                    buildFallbackComponentsOverview(profile?.distroName || "Linux", metrics.hardware.helperInstalled),
                );
            }
        } finally {
            setCheckingComponents(false);
        }
    }, [metrics.hardware.helperInstalled, profile?.distroName]);

    useEffect(() => {
        void refreshDiagnosticsAndComponents();
        return () => {
            if (copyTimerRef.current !== null) {
                window.clearTimeout(copyTimerRef.current);
            }
            if (cmdCopyTimerRef.current !== null) {
                window.clearTimeout(cmdCopyTimerRef.current);
            }
        };
    }, [refreshDiagnosticsAndComponents]);

    const appVersion = diagnostics?.appVersion ?? profile?.appVersion ?? updateInfo?.currentVersion ?? APP_VERSION;
    const distroName = componentsOverview?.distroName || diagnostics?.distroName || profile?.distroName || "Linux";
    const kernelVersion = diagnostics?.kernelVersion ?? profile?.kernelVersion ?? "—";
    const modelName = diagnostics?.modelName || profile?.modelName || metrics.productName || "Equipo Linux";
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
        ? diagnostics.permissions.helperInstalled && diagnostics.permissions.helperExecutable
        : metrics.hardware.helperInstalled;

    const polkitLabel =
        diagnostics?.permissions.polkitSummary ?? (helperOk ? "Autorización lista" : "Modo solo lectura (sin activar)");

    const hasComponentActionRequired = Boolean(
        componentsOverview?.components.some(c => c.status === "action_required"),
    );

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
                ? profile.gpus.map(g => `${g.name} (${g.driver})`).join(" | ")
                : (metrics.gpuDetail.dedicated?.name ?? metrics.gpuDetail.integrated?.name ?? "No detectada");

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

    const handleComponentAction = async (comp: ComponentItem) => {
        if (!comp.actionKind) return;

        if (comp.actionKind === "open_url" && comp.actionUrl) {
            await handleOpenExternal(`comp-${comp.id}`, comp.actionUrl);
            return;
        }

        if (!isInTauri()) {
            onHardwareNotice("La instalación con pkexec está disponible al ejecutar Klementine en escritorio.");
            return;
        }

        setBusyComponentId(comp.id);
        try {
            let commandName: string;
            if (comp.actionKind === "install_helper") {
                commandName = "install_hardware_helper";
            } else if (comp.actionKind === "install_linuwu") {
                commandName = "install_linuwu_sense";
            } else if (comp.actionKind === "install_recorder") {
                commandName = "install_screen_recorder_stack";
            } else if (comp.actionKind === "install_curl") {
                commandName = "install_system_curl";
            } else {
                return;
            }

            const result = await invoke<ComponentActionResult>(commandName);
            setComponentsOverview(result.overview);
            onSyncHardwareState(result.hardware);
            const refreshedDiag = await invoke<SystemDiagnostics>("get_system_diagnostics").catch(() => null);
            if (refreshedDiag) setDiagnostics(refreshedDiag);
            onHardwareNotice(result.message);
        } catch (err) {
            onHardwareNotice(formatInvokeError(err));
        } finally {
            setBusyComponentId(null);
        }
    };

    const handleCopyGuidanceCommand = async (id: string, cmd: string) => {
        const ok = await copyTextToClipboard(cmd);
        if (ok) {
            setCopiedCmdId(id);
            if (cmdCopyTimerRef.current !== null) {
                window.clearTimeout(cmdCopyTimerRef.current);
            }
            cmdCopyTimerRef.current = window.setTimeout(() => {
                setCopiedCmdId(null);
                cmdCopyTimerRef.current = null;
            }, 2200);
        } else {
            onHardwareNotice("No se pudo copiar el comando al portapapeles.");
        }
    };

    const submitViaFetch = async (trimmedMessage: string, trimmedEmail: string, diagnosticBlock: string | null) => {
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
            throw new Error(data?.message || "No se pudo completar el envío. Inténtalo más tarde.");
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

        const diagnosticBlock = attachDiagnostics ? buildCompactDiagnosticText() : null;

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
                    errMsg.includes("CURL_UNAVAILABLE") || errMsg.includes("__TAURI_INTERNALS__") || !isInTauri();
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
                text: offline ? "Sin conexión a internet. Comprueba tu red e inténtalo de nuevo." : msg,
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
            id: "Componentes",
            label: "Componentes",
            title: "Centro de componentes del sistema: permisos, driver y grabación",
            badgeDot: hasComponentActionRequired,
        },
        {
            id: "Actualizaciones",
            label: "Actualizaciones",
            title: "Actualizar Klementine en un clic e información técnica",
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

    const isUpToDateState =
        !checkingUpdates &&
        !installingUpdate &&
        !installResult &&
        (updateInfo?.status === "up_to_date" || updateInfo?.status === "no_releases");

    const installKindLabel =
        updateInfo?.installKind === "app_image"
            ? "AppImage · Actualización automática"
            : updateInfo?.installKind === "deb"
              ? "Paquete .deb · Instalación asistida"
              : "GitHub Releases";

    const assetSizeText = formatBytesMb(updateInfo?.assetSize);

    return (
        <ScrollableView className="flex flex-col gap-[clamp(0.9rem,1.5vh,1.35rem)]">
            {/* Barra superior limpia con título y 4 sub-pestañas tipo cápsula */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-4">
                <h1 className="text-[clamp(1.8rem,2.35vw,2.5rem)] leading-none font-light tracking-[-0.02em] text-[var(--km-text-heading)]">
                    Ajustes
                </h1>

                <SegmentedControl
                    options={subTabOptions}
                    value={activeSubTab}
                    onChange={onChangeSubTab}
                    ariaLabel="Secciones de ajustes"
                    className="w-[clamp(440px,42vw,560px)] shrink-0"
                />
            </div>

            {/* SUB-PESTAÑA 1: PERSONALIZAR */}
            {activeSubTab === "Personalizar" ? (
                <div className="grid grid-cols-12 content-start items-start gap-[clamp(1rem,1.6vw,1.5rem)]">
                    <SurfaceCard
                        interactive
                        variant="control"
                        staggerIndex={0}
                        className="col-span-7 flex flex-col gap-4 p-[clamp(1.1rem,1.55vw,1.6rem)]"
                    >
                        <div className="flex flex-col gap-1">
                            <h2 className="text-[16px] font-medium text-[var(--km-text-heading)]">Estilo e interfaz</h2>
                            <p className="text-[13.5px] text-[var(--km-text-secondary)]">
                                Elige cómo se ve y con qué ritmo se mueve Klementine.
                            </p>
                        </div>

                        <div className="flex flex-col gap-2">
                            <span className="text-[14px] font-medium text-[var(--km-text-strong)]">Apariencia</span>
                            <SegmentedControl
                                options={APPEARANCE_OPTIONS}
                                value={settings.appearanceMode}
                                onChange={onChangeAppearanceMode}
                                ariaLabel="Modo de apariencia"
                            />
                        </div>

                        {settings.appearanceMode === "adaptive" ? (
                            <div className="flex flex-col gap-2 rounded-[18px] bg-[var(--km-surface-subtle)] p-4 transition-colors duration-300">
                                <span className="text-[13.5px] font-medium text-[var(--km-text-strong)]">
                                    Intensidad del color adaptativo
                                </span>
                                <SegmentedControl
                                    options={ADAPTIVE_INTENSITY_OPTIONS}
                                    value={settings.adaptiveColorIntensity}
                                    onChange={onChangeAdaptiveColorIntensity}
                                    ariaLabel="Intensidad del color adaptativo"
                                />
                            </div>
                        ) : null}

                        <div className="flex flex-col gap-2">
                            <span className="text-[14px] font-medium text-[var(--km-text-strong)]">
                                Estilo de fondo
                            </span>
                            <SegmentedControl
                                options={BACKDROP_STYLE_OPTIONS}
                                value={settings.windowTransparency}
                                onChange={onChangeWindowTransparency}
                                ariaLabel="Estilo de fondo"
                            />
                        </div>

                        <div className="grid grid-cols-2 gap-4">
                            <div className="flex flex-col gap-2">
                                <span className="text-[14px] font-medium text-[var(--km-text-strong)]">
                                    Velocidad de datos
                                </span>
                                <SegmentedControl
                                    options={DATA_SPEED_OPTIONS}
                                    value={`${settings.telemetryIntervalMs}`}
                                    onChange={val => onChangeTelemetryInterval(Number(val) as TelemetryIntervalMs)}
                                    ariaLabel="Velocidad de actualización de datos"
                                />
                            </div>

                            <div className="flex flex-col gap-2">
                                <span className="text-[14px] font-medium text-[var(--km-text-strong)]">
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

                        <div style={{ borderTop: "1px solid var(--km-divider)" }} className="pt-3.5">
                            <MatteSwitch
                                label="Mostrar bienvenida al abrir"
                                title="Muestra la portada de bienvenida con el botón Empezar cuando abres Klementine normalmente."
                                enabled={settings.showWelcomeOnStart}
                                onToggle={() => onToggleShowWelcome(!settings.showWelcomeOnStart)}
                                className="w-full"
                            />
                        </div>
                    </SurfaceCard>

                    <SurfaceCard
                        interactive
                        variant="control"
                        staggerIndex={1}
                        className="col-span-5 flex flex-col gap-4 p-[clamp(1.1rem,1.55vw,1.6rem)]"
                    >
                        <div className="flex flex-col gap-1">
                            <h2 className="text-[16px] font-medium text-[var(--km-text-heading)]">Segundo plano</h2>
                            <p className="text-[13.5px] text-[var(--km-text-secondary)]">
                                Bandeja del sistema, inicio automático y avisos de calor.
                            </p>
                        </div>

                        <div className="flex flex-col gap-3.5">
                            <div className="flex flex-col gap-1.5">
                                <MatteSwitch
                                    label="Iniciar con el sistema"
                                    title="Abre Klementine automáticamente al iniciar sesión en Linux."
                                    enabled={autostart.enabled}
                                    disabled={autostartBusy}
                                    onToggle={() => onToggleAutostart(!autostart.enabled)}
                                    className="w-full"
                                />
                                <p className="px-3 text-[13px] leading-snug text-[var(--km-text-muted)]">
                                    Abre Klementine automáticamente al iniciar sesión.
                                </p>
                            </div>

                            <div className="flex flex-col gap-1.5">
                                <MatteSwitch
                                    label="Iniciar en segundo plano"
                                    title="Si inicia con el sistema, arranca oculto en la bandeja sin mostrar ventana ni bienvenida."
                                    enabled={autostart.enabled && autostart.startMinimized}
                                    disabled={autostartBusy || !autostart.enabled}
                                    onToggle={() => onToggleStartMinimized(!autostart.startMinimized)}
                                    className="w-full"
                                />
                                <p className="px-3 text-[13px] leading-snug text-[var(--km-text-muted)]">
                                    Arranca oculto en la bandeja sin abrir la ventana principal.
                                </p>
                            </div>

                            <div className="flex flex-col gap-1.5">
                                <MatteSwitch
                                    label="Minimizar a la bandeja al cerrar"
                                    title="Al pulsar la X, mantiene Klementine disponible en el icono de la bandeja del sistema."
                                    enabled={settings.minimizeToTrayOnClose}
                                    onToggle={() => onToggleMinimizeToTray(!settings.minimizeToTrayOnClose)}
                                    className="w-full"
                                />
                                <p className="px-3 text-[13px] leading-snug text-[var(--km-text-muted)]">
                                    Al cerrar la ventana, deja Klementine accesible en la bandeja.
                                </p>
                            </div>

                            <div className="flex flex-col gap-1.5">
                                <MatteSwitch
                                    label="Pausar monitoreo al ocultar"
                                    title="Detiene la lectura de sensores cuando la ventana está oculta para no gastar batería."
                                    enabled={settings.pauseWhenHidden}
                                    onToggle={() => onTogglePauseWhenHidden(!settings.pauseWhenHidden)}
                                    className="w-full"
                                />
                                <p className="px-3 text-[13px] leading-snug text-[var(--km-text-muted)]">
                                    Detiene los sensores cuando la ventana está oculta para ahorrar batería.
                                </p>
                            </div>

                            <div className="flex flex-col gap-1.5">
                                <MatteSwitch
                                    label="Alertas térmicas"
                                    title="Envía un aviso discreto del escritorio si el procesador supera 90 °C de forma sostenida."
                                    enabled={settings.thermalAlertsEnabled}
                                    onToggle={() => onToggleThermalAlerts(!settings.thermalAlertsEnabled)}
                                    className="w-full"
                                />
                                <p className="px-3 text-[13px] leading-snug text-[var(--km-text-muted)]">
                                    Avisa discretamente si la CPU supera 90 °C de forma sostenida.
                                </p>
                            </div>
                        </div>
                    </SurfaceCard>
                </div>
            ) : null}

            {/* SUB-PESTAÑA 2: CENTRO DE COMPONENTES ("MINI MARKET") */}
            {activeSubTab === "Componentes" ? (
                <div className="flex flex-1 flex-col gap-4">
                    <SurfaceCard
                        interactive
                        variant="control"
                        staggerIndex={0}
                        className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-[clamp(1.1rem,1.6vw,1.6rem)] py-4"
                    >
                        <div className="flex flex-col gap-1">
                            <div className="flex flex-wrap items-center gap-2.5">
                                <h2 className="text-[16px] font-medium text-[var(--km-text-heading)]">
                                    Centro de Componentes
                                </h2>
                                <PillCapsule
                                    elevated
                                    className="font-mono-num px-3 py-0.5 text-[12.5px] text-[var(--km-text-secondary)]"
                                >
                                    {distroName}
                                    {componentsOverview?.packageManager
                                        ? ` · ${componentsOverview.packageManager}`
                                        : ""}
                                </PillCapsule>
                            </div>
                            <p className="text-[13.5px] text-[var(--km-text-secondary)]">
                                Activa o repara el control de hardware, drivers y utilidades de Klementine en 1 clic con
                                ventana gráfica de contraseña.
                            </p>
                        </div>

                        <button
                            type="button"
                            disabled={checkingComponents || Boolean(busyComponentId)}
                            onClick={() => void refreshDiagnosticsAndComponents()}
                            className="matte-surface matte-surface-interactive matte-press flex shrink-0 cursor-pointer items-center gap-2 rounded-full bg-[var(--km-surface-elevated)] px-4 py-2.5 text-[13.5px] font-medium text-[var(--km-text-primary)] hover:bg-[var(--km-surface-hover)] disabled:cursor-not-allowed disabled:opacity-55"
                        >
                            <RefreshSpinnerIcon spinning={checkingComponents} />
                            <span>{checkingComponents ? "Comprobando…" : "Volver a comprobar"}</span>
                        </button>
                    </SurfaceCard>

                    <div className="grid content-start grid-cols-1 gap-4 lg:grid-cols-2">
                        {(componentsOverview?.components ?? []).map((comp, idx) => {
                            const isBusy = busyComponentId === comp.id;
                            const needsAction = comp.status === "action_required";
                            return (
                                <SurfaceCard
                                    key={comp.id}
                                    interactive
                                    variant={needsAction ? "control" : "info"}
                                    staggerIndex={idx + 1}
                                    className="flex flex-col gap-3.5 p-[clamp(1rem,1.35vw,1.35rem)]"
                                >
                                    <div className="flex flex-col gap-2.5">
                                        <div className="flex items-start justify-between gap-3">
                                            <div className="flex min-w-0 flex-col gap-0.5">
                                                <span className="text-[11.5px] tracking-wide text-[var(--km-text-muted)] uppercase">
                                                    {comp.category}
                                                </span>
                                                <h3 className="text-[15px] font-medium text-[var(--km-text-heading)]">
                                                    {comp.name}
                                                </h3>
                                            </div>

                                            <PillCapsule
                                                elevated
                                                className="flex shrink-0 items-center px-3 py-1 text-[12.5px] font-medium text-[var(--km-text-primary)]"
                                            >
                                                <span>{comp.statusLabel}</span>
                                            </PillCapsule>
                                        </div>

                                        <p className="text-[13.5px] leading-relaxed text-[var(--km-text-secondary)]">
                                            {comp.detail}
                                        </p>

                                        {/* Sub-componentes con explicación clara de cada herramienta */}
                                        <div className="flex flex-col gap-1.5">
                                            {comp.subItems.map(sub => (
                                                <div
                                                    key={sub.id}
                                                    className="flex items-center justify-between gap-3 rounded-[13px] bg-[var(--km-surface-subtle)] px-3 py-2"
                                                >
                                                    <div className="flex min-w-0 items-center">
                                                        <span className="font-mono-num truncate text-[13.5px] font-medium text-[var(--km-text-primary)]">
                                                            {sub.label}
                                                        </span>
                                                    </div>
                                                    <span className="truncate text-[12.5px] text-[var(--km-text-secondary)]">
                                                        {sub.note}
                                                    </span>
                                                </div>
                                            ))}
                                        </div>

                                        {/* Comando guía opcional (solo si la distro requiere AUR/DKMS manual) */}
                                        {comp.guidanceCommand ? (
                                            <div className="flex items-center justify-between gap-2 rounded-[14px] bg-[var(--km-input-bg)] px-3.5 py-2.5">
                                                <code className="font-mono-num min-w-0 flex-1 truncate text-[12.5px] text-[var(--km-text-strong)]">
                                                    {comp.guidanceCommand}
                                                </code>
                                                <button
                                                    type="button"
                                                    onClick={() =>
                                                        void handleCopyGuidanceCommand(comp.id, comp.guidanceCommand!)
                                                    }
                                                    className="matte-press-sm shrink-0 cursor-pointer rounded-full bg-[var(--km-surface-elevated)] px-3 py-1 text-[12.5px] font-medium text-[var(--km-text-primary)] hover:bg-[var(--km-surface-hover)]"
                                                >
                                                    {copiedCmdId === comp.id ? "Copiado" : "Copiar"}
                                                </button>
                                            </div>
                                        ) : null}
                                    </div>

                                    {comp.actionLabel && comp.actionKind ? (
                                        <div
                                            style={{ borderTop: "1px solid var(--km-divider)" }}
                                            className="flex items-center justify-end pt-2.5"
                                        >
                                            <button
                                                type="button"
                                                disabled={isBusy || Boolean(busyComponentId)}
                                                onClick={() => void handleComponentAction(comp)}
                                                className={`matte-surface matte-surface-interactive matte-press flex cursor-pointer items-center gap-2 rounded-full px-4 py-2 text-[13.5px] font-medium disabled:cursor-not-allowed disabled:opacity-55 ${
                                                    comp.actionKind === "open_url"
                                                        ? "bg-[var(--km-surface-elevated)] text-[var(--km-text-primary)] hover:bg-[var(--km-surface-hover)]"
                                                        : "bg-[var(--km-accent)] text-[var(--km-accent-fg)] hover:bg-[var(--km-accent-hover)]"
                                                }`}
                                            >
                                                {isBusy ? (
                                                    <>
                                                        <RefreshSpinnerIcon spinning />
                                                        <span>Instalando…</span>
                                                    </>
                                                ) : (
                                                    <>
                                                        <span>{comp.actionLabel}</span>
                                                        {comp.actionKind === "open_url" ? <ExternalLinkIcon /> : null}
                                                    </>
                                                )}
                                            </button>
                                        </div>
                                    ) : null}
                                </SurfaceCard>
                            );
                        })}
                    </div>
                </div>
            ) : null}

            {/* SUB-PESTAÑA 3: ACTUALIZACIONES IN-APP ANIMADAS + INFORMACIÓN TÉCNICA (2 columnas equilibradas) */}
            {activeSubTab === "Actualizaciones" ? (
                <div className="grid flex-1 grid-cols-1 content-start items-start gap-4 xl:grid-cols-12">
                    {/* Columna izquierda: Estado de actualización + Información técnica */}
                    <div className="flex flex-col gap-5 xl:col-span-6">
                        <SurfaceCard
                            interactive
                            variant="control"
                            staggerIndex={0}
                            className="flex flex-col gap-4 p-[clamp(1.1rem,1.55vw,1.6rem)]"
                        >
                            <div className="flex flex-wrap items-start justify-between gap-4">
                                <div className="flex flex-col gap-1.5">
                                    <div className="flex flex-wrap items-center gap-2.5">
                                        <PillCapsule
                                            elevated
                                            className="font-mono-num px-3 py-0.5 text-[12.5px] text-[var(--km-text-secondary)]"
                                        >
                                            {installKindLabel}
                                        </PillCapsule>
                                        {formattedCheckTime && !isUpToDateState ? (
                                            <span className="font-mono-num text-[13px] text-[var(--km-text-muted)]">
                                                Comprobado {formattedCheckTime}
                                            </span>
                                        ) : null}
                                    </div>

                                    <div className="flex items-baseline gap-3">
                                        <h2 className="text-[clamp(1.65rem,2.3vw,2.35rem)] leading-none font-light tracking-[-0.02em] text-[var(--km-text-heading)]">
                                            Klementine <span className="font-mono-num">v{appVersion}</span>
                                        </h2>
                                        {updateInfo?.updateAvailable && updateInfo.latestVersion ? (
                                            <span className="font-mono-num rounded-full bg-[var(--km-accent)] px-3 py-0.5 text-[13.5px] font-medium text-[var(--km-accent-fg)]">
                                                → v{updateInfo.latestVersion}
                                            </span>
                                        ) : null}
                                    </div>
                                </div>

                                <div className="flex shrink-0 flex-wrap items-center gap-2.5">
                                    <button
                                        type="button"
                                        disabled={checkingUpdates || installingUpdate}
                                        onClick={() => void onCheckForUpdates(true)}
                                        className={`matte-surface matte-surface-interactive matte-press flex cursor-pointer items-center gap-2 rounded-full px-5 py-2.5 text-[14px] disabled:cursor-not-allowed disabled:opacity-60 ${
                                            updateInfo?.updateAvailable
                                                ? "bg-[var(--km-surface-elevated)] font-normal text-[var(--km-text-primary)] hover:bg-[var(--km-surface-hover)]"
                                                : "bg-[var(--km-accent)] font-medium text-[var(--km-accent-fg)] hover:bg-[var(--km-accent-hover)]"
                                        }`}
                                    >
                                        <RefreshSpinnerIcon spinning={checkingUpdates} />
                                        <span>{checkingUpdates ? "Comprobando…" : "Buscar actualizaciones"}</span>
                                    </button>

                                    {installResult?.requiresRestart ? (
                                        <button
                                            type="button"
                                            onClick={() => void onRestartApp()}
                                            className="matte-surface matte-surface-interactive matte-press flex cursor-pointer items-center gap-2 rounded-full bg-[var(--km-accent)] px-5 py-2.5 text-[14px] font-medium text-[var(--km-accent-fg)] hover:bg-[var(--km-accent-hover)]"
                                        >
                                            <span>Reiniciar Klementine</span>
                                        </button>
                                    ) : updateInfo?.updateAvailable && updateInfo.canAutoUpdate ? (
                                        <button
                                            type="button"
                                            disabled={installingUpdate || checkingUpdates}
                                            onClick={() => void onInstallUpdate()}
                                            className="matte-surface matte-surface-interactive matte-press flex cursor-pointer items-center gap-2 rounded-full bg-[var(--km-accent)] px-5 py-2.5 text-[14px] font-medium text-[var(--km-accent-fg)] hover:bg-[var(--km-accent-hover)] disabled:cursor-not-allowed disabled:opacity-60"
                                        >
                                            {installingUpdate ? (
                                                <>
                                                    <RefreshSpinnerIcon spinning />
                                                    <span>Actualizando…</span>
                                                </>
                                            ) : (
                                                <span>
                                                    Actualizar ahora
                                                    {assetSizeText ? ` (${assetSizeText})` : ""}
                                                </span>
                                            )}
                                        </button>
                                    ) : updateInfo?.updateAvailable && updateInfo.releaseUrl ? (
                                        <button
                                            type="button"
                                            disabled={openingLink === "release"}
                                            onClick={() => void handleOpenExternal("release", updateInfo.releaseUrl!)}
                                            className="matte-surface matte-surface-interactive matte-press flex cursor-pointer items-center gap-2 rounded-full bg-[var(--km-accent)] px-5 py-2.5 text-[14px] font-medium text-[var(--km-accent-fg)] hover:bg-[var(--km-accent-hover)] disabled:opacity-55"
                                        >
                                            <span>Abrir Release en GitHub</span>
                                            <ExternalLinkIcon />
                                        </button>
                                    ) : null}
                                </div>
                            </div>

                            {/* Estado visual animado del actualizador */}
                            {checkingUpdates ? (
                                <div className="flex flex-col gap-3 rounded-[20px] bg-[var(--km-surface-subtle)] p-4">
                                    <div className="flex items-center gap-3.5">
                                        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--km-surface-elevated)] text-[var(--km-accent)]">
                                            <RefreshSpinnerIcon spinning />
                                        </div>
                                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                            <span className="text-[15px] font-medium text-[var(--km-text-heading)]">
                                                Buscando nuevas versiones…
                                            </span>
                                            <span className="text-[13.5px] text-[var(--km-text-secondary)]">
                                                Consultando GitHub Releases en giomarhuacho150/klementine
                                            </span>
                                        </div>
                                    </div>
                                    <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-[var(--km-track)]">
                                        <div className="km-progress-shimmer absolute inset-y-0 left-0 w-2/5 rounded-full bg-[var(--km-accent)]" />
                                    </div>
                                </div>
                            ) : installingUpdate || updateProgress ? (
                                <div className="flex flex-col gap-3 rounded-[20px] bg-[var(--km-surface-subtle)] p-4">
                                    <div className="flex items-center justify-between gap-3">
                                        <span className="text-[15px] font-medium text-[var(--km-text-heading)]">
                                            {installResult?.requiresRestart
                                                ? "Actualización lista para reiniciar"
                                                : updateProgress?.stage === "restarting"
                                                  ? "Reiniciando Klementine…"
                                                  : updateProgress?.stage === "installing"
                                                    ? "Instalando actualización…"
                                                    : "Descargando nueva versión…"}
                                        </span>
                                        <span className="font-mono-num text-[14px] font-medium text-[var(--km-text-primary)]">
                                            {updateProgress?.progress ?? 0}%
                                        </span>
                                    </div>
                                    <MatteProgressBar value={updateProgress?.progress ?? 0} />
                                    <p className="text-[13.5px] text-[var(--km-text-secondary)]">
                                        {updateProgress?.message}
                                    </p>
                                    {installError ? (
                                        <p
                                            style={{ color: "var(--km-thermal-warm)" }}
                                            className="text-[13.5px] font-medium"
                                        >
                                            {installError}
                                        </p>
                                    ) : null}
                                </div>
                            ) : isUpToDateState ? (
                                <div
                                    key={`up-to-date-${checkSeq}`}
                                    className="flex flex-wrap items-center justify-between gap-4 rounded-[20px] bg-[var(--km-surface-subtle)] p-4"
                                >
                                    <div className="flex items-center gap-4">
                                        <AnimatedCheckBadge />
                                        <div className="flex flex-col gap-0.5">
                                            <span className="text-[16px] font-medium text-[var(--km-text-heading)]">
                                                Todo está actualizado
                                            </span>
                                            <span className="text-[13.5px] text-[var(--km-text-secondary)]">
                                                Tienes la última versión disponible
                                                {formattedCheckTime ? ` · Comprobado a las ${formattedCheckTime}` : ""}.
                                            </span>
                                        </div>
                                    </div>
                                </div>
                            ) : updateInfo ? (
                                <div className="flex flex-col gap-2 rounded-[20px] bg-[var(--km-surface-subtle)] p-4">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <span className="text-[15px] font-medium text-[var(--km-text-heading)]">
                                            {updateInfo.updateAvailable
                                                ? `Nueva actualización disponible: v${updateInfo.latestVersion}`
                                                : updateInfo.status === "offline"
                                                  ? "Sin conexión a internet"
                                                  : "Estado de actualizaciones"}
                                        </span>
                                        {updateInfo.updateAvailable && updateInfo.releaseUrl ? (
                                            <button
                                                type="button"
                                                disabled={openingLink === "release-link"}
                                                onClick={() =>
                                                    void handleOpenExternal("release-link", updateInfo.releaseUrl!)
                                                }
                                                className="flex cursor-pointer items-center gap-1.5 text-[13px] text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)]"
                                            >
                                                <span>Ver en GitHub</span>
                                                <ExternalLinkIcon />
                                            </button>
                                        ) : null}
                                    </div>
                                    <p className="text-[14px] leading-relaxed text-[var(--km-text-secondary)]">
                                        {updateInfo.message}
                                    </p>
                                    {installError ? (
                                        <p
                                            style={{ color: "var(--km-thermal-warm)" }}
                                            className="text-[13.5px] font-medium"
                                        >
                                            {installError}
                                        </p>
                                    ) : null}
                                </div>
                            ) : (
                                <p className="text-[14px] leading-relaxed text-[var(--km-text-secondary)]">
                                    Pulsa «Buscar actualizaciones» para comprobar si hay una nueva versión oficial en
                                    GitHub Releases.
                                </p>
                            )}
                        </SurfaceCard>

                        {/* Información técnica del equipo */}
                        <SurfaceCard interactive staggerIndex={1} className="flex flex-col overflow-hidden">
                            <button
                                type="button"
                                aria-expanded={techInfoOpen}
                                onClick={() => setTechInfoOpen(prev => !prev)}
                                className="flex w-full cursor-pointer items-center justify-between gap-4 px-[clamp(1.3rem,2vw,2rem)] py-4 text-left"
                            >
                                <div className="flex min-w-0 items-center gap-3">
                                    <span className="text-[15.5px] font-medium text-[var(--km-text-heading)]">
                                        Información técnica del equipo
                                    </span>
                                    <span className="font-mono-num hidden truncate text-[13px] text-[var(--km-text-muted)] sm:inline">
                                        {distroName} · {helperOk ? "Control activo" : "Solo lectura"}
                                    </span>
                                </div>

                                <svg
                                    width="15"
                                    height="15"
                                    viewBox="0 0 14 14"
                                    fill="none"
                                    aria-hidden="true"
                                    className={`shrink-0 text-[var(--km-text-secondary)] transition-transform duration-200 ${
                                        techInfoOpen ? "rotate-180" : "rotate-0"
                                    }`}
                                >
                                    <path
                                        d="M3.25 5.25L7 9L10.75 5.25"
                                        stroke="currentColor"
                                        strokeWidth="1.5"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                    />
                                </svg>
                            </button>

                            {techInfoOpen ? (
                                <div
                                    style={{ borderTop: "1px solid var(--km-divider)" }}
                                    className="flex flex-1 flex-col justify-between gap-4 px-[clamp(1.3rem,2vw,2rem)] pt-4 pb-5"
                                >
                                    <div className="grid grid-cols-2 gap-3">
                                        <div className="flex flex-col gap-0.5 rounded-[16px] bg-[var(--km-surface-subtle)] px-3.5 py-3">
                                            <span className="text-[13px] text-[var(--km-text-muted)]">
                                                Distribución
                                            </span>
                                            <span className="truncate text-[14px] font-medium text-[var(--km-text-primary)]">
                                                {distroName}
                                            </span>
                                        </div>

                                        <div className="flex flex-col gap-0.5 rounded-[16px] bg-[var(--km-surface-subtle)] px-3.5 py-3">
                                            <span className="text-[13px] text-[var(--km-text-muted)]">Kernel</span>
                                            <span
                                                title={kernelVersion}
                                                className="font-mono-num truncate text-[14px] font-medium text-[var(--km-text-primary)]"
                                            >
                                                {kernelVersion}
                                            </span>
                                        </div>

                                        <div className="flex flex-col gap-0.5 rounded-[16px] bg-[var(--km-surface-subtle)] px-3.5 py-3">
                                            <span className="text-[13px] text-[var(--km-text-muted)]">Modelo</span>
                                            <span
                                                title={modelName}
                                                className="truncate text-[14px] font-medium text-[var(--km-text-primary)]"
                                            >
                                                {modelName}
                                            </span>
                                        </div>

                                        <div className="flex flex-col gap-0.5 rounded-[16px] bg-[var(--km-surface-subtle)] px-3.5 py-3">
                                            <span className="text-[13px] text-[var(--km-text-muted)]">Controlador</span>
                                            <span
                                                title={driverSummary}
                                                className="font-mono-num truncate text-[14px] font-medium text-[var(--km-text-primary)]"
                                            >
                                                {driverSummary}
                                            </span>
                                        </div>
                                    </div>

                                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[16px] bg-[var(--km-surface-subtle)] px-4 py-3.5">
                                        <div className="flex min-w-0 flex-col gap-0.5">
                                            <div className="flex items-center text-[14px] font-medium text-[var(--km-text-primary)]">
                                                <span>
                                                    Control del sistema: {helperOk ? "Activo" : "Pendiente de activar"}
                                                </span>
                                            </div>
                                            <span className="truncate text-[13px] text-[var(--km-text-secondary)]">
                                                {helperOk ? polkitLabel : "Actívalo en 1 clic desde Componentes."}
                                            </span>
                                        </div>

                                        <div className="flex shrink-0 flex-wrap items-center gap-2">
                                            {!helperOk ? (
                                                <button
                                                    type="button"
                                                    onClick={() => onChangeSubTab("Componentes")}
                                                    className="matte-surface matte-surface-interactive matte-press cursor-pointer rounded-full bg-[var(--km-accent)] px-4 py-2 text-[13px] font-medium text-[var(--km-accent-fg)] hover:bg-[var(--km-accent-hover)]"
                                                >
                                                    Activar →
                                                </button>
                                            ) : null}

                                            <button
                                                type="button"
                                                onClick={() => void handleCopyDiagnostic()}
                                                className={`matte-surface matte-surface-interactive matte-press cursor-pointer rounded-full px-4 py-2 text-[13px] ${
                                                    copied
                                                        ? "bg-[var(--km-accent)] font-medium text-[var(--km-accent-fg)]"
                                                        : "bg-[var(--km-surface-elevated)] font-medium text-[var(--km-text-strong)] hover:bg-[var(--km-surface-hover)] hover:text-[var(--km-text-primary)]"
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

                    {/* Columna derecha: Notas de la versión a altura completa */}
                    <SurfaceCard
                        interactive
                        staggerIndex={2}
                        className="flex flex-col gap-3 p-[clamp(1.1rem,1.55vw,1.6rem)] xl:col-span-6"
                    >
                        <div className="flex shrink-0 items-center justify-between gap-2">
                            <div className="flex flex-col gap-0.5">
                                <span className="text-[16px] font-medium text-[var(--km-text-heading)]">
                                    {updateInfo?.latestVersion
                                        ? `Notas de la versión v${updateInfo.latestVersion}`
                                        : `Novedades de Klementine v${appVersion}`}
                                </span>
                                <span className="text-[13px] text-[var(--km-text-muted)]">
                                    Historial publicado en GitHub Releases
                                </span>
                            </div>
                            <PillCapsule
                                elevated
                                className="font-mono-num shrink-0 px-3 py-1 text-[12.5px] text-[var(--km-text-secondary)]"
                            >
                                v{updateInfo?.latestVersion || appVersion}
                            </PillCapsule>
                        </div>

                        <div className="matte-scroll min-h-[260px] flex-1 overflow-y-auto rounded-[18px] bg-[var(--km-surface-subtle)] px-5 py-4">
                            <MarkdownView
                                content={
                                    updateInfo?.notes ||
                                    "- Actualizador in-app animado para `.AppImage` y `.deb`.\n- Centro de Componentes en 1 clic con ventana gráfica de contraseña.\n- Grabador de pantalla integrado en el Modo Píldora y barra superior.\n- Tipografía más legible y diagnóstico GPU sin falsos positivos del compositor."
                                }
                                onOpenUrl={url => void handleOpenExternal("md-link", url)}
                            />
                        </div>
                    </SurfaceCard>
                </div>
            ) : null}

            {/* SUB-PESTAÑA 4: COMUNIDAD (2 columnas equilibradas) */}
            {activeSubTab === "Comunidad" ? (
                <div className="grid flex-1 grid-cols-1 items-stretch gap-4 xl:grid-cols-12">
                    {/* Izquierda: Buzón de sugerencias */}
                    <SurfaceCard
                        interactive
                        variant="control"
                        staggerIndex={0}
                        className="flex h-full flex-col justify-between gap-4 p-[clamp(1.1rem,1.55vw,1.6rem)] xl:col-span-7"
                    >
                        <div className="flex flex-wrap items-center justify-between gap-4">
                            <div className="flex flex-col gap-1">
                                <h2 className="text-[17px] font-medium text-[var(--km-text-heading)]">
                                    Buzón de sugerencias
                                </h2>
                                <p className="text-[13.5px] text-[var(--km-text-secondary)]">
                                    Cuéntanos ideas, mejoras o cualquier detalle que podamos pulir.
                                </p>
                            </div>

                            <SegmentedControl
                                options={FEEDBACK_CATEGORIES}
                                value={feedbackCategory}
                                onChange={val => {
                                    setFeedbackCategory(val);
                                    if (feedbackStatus.kind !== "idle") {
                                        setFeedbackStatus({ kind: "idle" });
                                    }
                                }}
                                ariaLabel="Categoría del mensaje"
                                className="w-[clamp(260px,26vw,340px)] shrink-0"
                            />
                        </div>

                        <form
                            onSubmit={e => void handleSubmitFeedback(e)}
                            noValidate
                            className="flex flex-1 flex-col justify-between gap-4"
                        >
                            <input
                                type="checkbox"
                                name="botcheck"
                                checked={botcheck}
                                onChange={e => setBotcheck(e.target.checked)}
                                tabIndex={-1}
                                aria-hidden="true"
                                autoComplete="off"
                                className="hidden"
                            />

                            <div className="flex flex-1 flex-col gap-2">
                                <label
                                    htmlFor="klementine-feedback-message"
                                    className="flex items-center justify-between text-[13.5px] text-[var(--km-text-secondary)]"
                                >
                                    <span>Tu mensaje ({feedbackCategory.toLowerCase()})</span>
                                    <span className="font-mono-num text-[12.5px] text-[var(--km-text-muted)]">
                                        {feedbackMessage.trim().length}/4000
                                    </span>
                                </label>
                                <textarea
                                    id="klementine-feedback-message"
                                    rows={6}
                                    maxLength={4000}
                                    value={feedbackMessage}
                                    onChange={e => {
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
                                    className="matte-input matte-scroll min-h-[190px] w-full flex-1 resize-none rounded-[18px] px-4 py-3 text-[14px] leading-relaxed"
                                />
                            </div>

                            <div className="grid grid-cols-1 items-end gap-3.5 sm:grid-cols-2">
                                <div className="flex flex-col gap-1.5">
                                    <label
                                        htmlFor="klementine-feedback-email"
                                        className="text-[13px] text-[var(--km-text-secondary)]"
                                    >
                                        Tu correo (opcional)
                                    </label>
                                    <input
                                        id="klementine-feedback-email"
                                        type="email"
                                        value={feedbackEmail}
                                        onChange={e => {
                                            setFeedbackEmail(e.target.value);
                                            if (feedbackStatus.kind === "error") {
                                                setFeedbackStatus({ kind: "idle" });
                                            }
                                        }}
                                        placeholder="opcional@ejemplo.org"
                                        className="matte-input w-full rounded-full px-4 py-2.5 text-[14px]"
                                    />
                                </div>

                                <div className="flex flex-col gap-1">
                                    <MatteSwitch
                                        label="Adjuntar resumen técnico"
                                        title="Incluye modelo, distribución Linux y kernel para ayudarnos a reproducir fallos."
                                        enabled={attachDiagnostics}
                                        onToggle={() => setAttachDiagnostics(prev => !prev)}
                                        className="w-full"
                                    />
                                </div>
                            </div>

                            {attachDiagnostics ? (
                                <span className="truncate px-1 text-[12.5px] text-[var(--km-text-muted)]">
                                    Incluye: {distroName} · {kernelVersion} · {modelName}
                                </span>
                            ) : null}

                            <div className="flex items-center justify-between gap-3 pt-1">
                                <div aria-live="polite" className="min-w-0 flex-1 text-[13px]">
                                    {feedbackStatus.kind === "success" ? (
                                        <span className="font-medium text-[var(--km-text-primary)]">
                                            {feedbackStatus.text}
                                        </span>
                                    ) : feedbackStatus.kind === "error" ? (
                                        <span style={{ color: "var(--km-thermal-warm)" }} className="font-medium">
                                            {feedbackStatus.text}
                                        </span>
                                    ) : null}
                                </div>

                                <button
                                    type="submit"
                                    disabled={feedbackStatus.kind === "sending"}
                                    className="matte-surface matte-surface-interactive matte-press shrink-0 cursor-pointer rounded-full bg-[var(--km-accent)] px-6 py-2.5 text-[14px] font-medium text-[var(--km-accent-fg)] hover:bg-[var(--km-accent-hover)] disabled:cursor-not-allowed disabled:opacity-55"
                                >
                                    {feedbackStatus.kind === "sending" ? "Enviando…" : "Enviar mensaje"}
                                </button>
                            </div>
                        </form>
                    </SurfaceCard>

                    {/* Derecha: Acerca de Klementine + Proyecto abierto */}
                    <div className="flex flex-col gap-4 xl:col-span-5">
                        <SurfaceCard
                            interactive
                            variant="control"
                            staggerIndex={1}
                            className="flex flex-col gap-4 p-[clamp(1.35rem,2vw,2rem)]"
                        >
                            <div className="flex items-center gap-4">
                                <img
                                    src={klementineIcon}
                                    alt="Icono de Klementine"
                                    draggable={false}
                                    className="h-[72px] w-[72px] shrink-0 drop-shadow-[0_10px_22px_rgba(0,0,0,0.35)]"
                                />
                                <div className="flex min-w-0 flex-col gap-1">
                                    <div className="flex flex-wrap items-center gap-2.5">
                                        <h2
                                            style={{ fontFamily: "'Pacifico', cursive" }}
                                            className="text-[30px] leading-tight font-normal text-[var(--km-text-heading)]"
                                        >
                                            Klementine
                                        </h2>
                                        <PillCapsule
                                            elevated
                                            className="font-mono-num px-2.5 py-0.5 text-[12.5px] font-medium text-[var(--km-accent)]"
                                        >
                                            v{appVersion}
                                        </PillCapsule>
                                    </div>
                                    <p className="text-[13.5px] leading-snug text-[var(--km-text-secondary)]">
                                        Centro de control térmico, ventiladores, energía y grabación diseñado para
                                        portátiles Linux.
                                    </p>
                                </div>
                            </div>

                            <div
                                style={{ borderTop: "1px solid var(--km-divider)" }}
                                className="flex flex-wrap items-center justify-between gap-3 pt-3.5"
                            >
                                <span className="text-[13px] text-[var(--km-text-muted)]">
                                    Guía, novedades y descargas
                                </span>
                                <button
                                    type="button"
                                    disabled={openingLink === "website"}
                                    onClick={() => void handleOpenExternal("website", PROJECT_LINKS.website)}
                                    className="matte-surface matte-surface-interactive matte-press flex cursor-pointer items-center gap-2 rounded-full bg-[var(--km-accent)] px-4 py-2 text-[13.5px] font-medium text-[var(--km-accent-fg)] hover:bg-[var(--km-accent-hover)] disabled:opacity-50"
                                >
                                    <span>Web oficial</span>
                                    <ExternalLinkIcon />
                                </button>
                            </div>
                        </SurfaceCard>

                        <SurfaceCard
                            interactive
                            staggerIndex={2}
                            className="flex flex-1 flex-col justify-between gap-4 p-[clamp(1.1rem,1.55vw,1.6rem)]"
                        >
                            <div className="flex flex-col gap-1.5">
                                <h2 className="text-[16.5px] font-medium text-[var(--km-text-heading)]">
                                    Proyecto abierto
                                </h2>
                                <p className="text-[14px] leading-relaxed text-[var(--km-text-secondary)]">
                                    Software libre bajo licencia MIT mantenido por{" "}
                                    <span className="font-medium text-[var(--km-text-primary)]">
                                        {PROJECT_LINKS.attribution}
                                    </span>
                                    . El código fuente, las versiones oficiales y el seguimiento de incidencias son
                                    públicos en GitHub.
                                </p>
                            </div>

                            <div className="flex flex-wrap items-center gap-2.5 pt-1">
                                <button
                                    type="button"
                                    disabled={openingLink === "github"}
                                    onClick={() => void handleOpenExternal("github", PROJECT_LINKS.githubRepo)}
                                    className="matte-surface matte-surface-interactive matte-press flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-full bg-[var(--km-surface-elevated)] px-4 py-2.5 text-[13.5px] font-medium whitespace-nowrap text-[var(--km-text-primary)] hover:bg-[var(--km-surface-hover)] disabled:opacity-50"
                                >
                                    <span>Código en GitHub</span>
                                    <ExternalLinkIcon />
                                </button>

                                <button
                                    type="button"
                                    disabled={openingLink === "issues"}
                                    onClick={() => void handleOpenExternal("issues", PROJECT_LINKS.githubIssues)}
                                    className="matte-surface matte-surface-interactive matte-press flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-full bg-[var(--km-surface-elevated)] px-4 py-2.5 text-[13.5px] font-medium whitespace-nowrap text-[var(--km-text-secondary)] hover:bg-[var(--km-surface-hover)] hover:text-[var(--km-text-primary)] disabled:opacity-50"
                                >
                                    <span>Reportar un fallo</span>
                                    <ExternalLinkIcon />
                                </button>
                            </div>
                        </SurfaceCard>
                    </div>
                </div>
            ) : null}
        </ScrollableView>
    );
}
