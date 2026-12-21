import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { APP_VERSION, PROJECT_LINKS } from "../../config/appLinks";
import { useI18n } from "../../i18n";
import type {
  AppSettings,
  AutostartStatus,
  LanguagePreference,
  RecorderStatus,
  ReplayDurationSecs,
  SystemMetrics,
  SystemProfile,
  UpdateCheckResult,
  UpdateInstallResult,
  UpdateProgressEvent,
} from "../../types/system";
import { formatInvokeError } from "../../utils/errors";
import { MarkdownView } from "../ui/MarkdownView";
import { MatteSwitch } from "../ui/MatteSwitch";
import { SegmentedControl, type SegmentedOption } from "../ui/SegmentedControl";

interface GeneralSectionProps {
  metrics: SystemMetrics;
  profile: SystemProfile | null;
  settings: AppSettings;
  autostart: AutostartStatus;
  autostartBusy: boolean;
  recorderStatus: RecorderStatus;
  updateInfo: UpdateCheckResult | null;
  checkingUpdates: boolean;
  installingUpdate: boolean;
  updateProgress: UpdateProgressEvent | null;
  installResult: UpdateInstallResult | null;
  installError: string | null;
  onToggleAutostart: (enabled: boolean) => void;
  onToggleStartMinimized: (startMinimized: boolean) => void;
  onToggleMinimizeToTray: (enabled: boolean) => void;
  onToggleAutoBatterySaver: (enabled: boolean) => void;
  onToggleReplayEnabled: (enabled: boolean) => Promise<void>;
  onChangeReplayDuration: (durationSecs: ReplayDurationSecs) => Promise<void>;
  onChangeLanguage: (language: LanguagePreference) => void;
  onOpenFeedback: () => void;
  onCheckForUpdates: (manual?: boolean) => Promise<void>;
  onInstallUpdate: () => Promise<void>;
  onRestartApp: () => Promise<void>;
  onOpenRecordingsFolder: () => Promise<void>;
  onResetWidgetLayout: () => void;
  onHardwareNotice: (message: string | null) => void;
}

type ReplayDurationOptionId = "30" | "180" | "300";

const REPLAY_DURATION_OPTIONS: SegmentedOption<ReplayDurationOptionId>[] = [
  { id: "30", label: "30 s" },
  { id: "180", label: "3 min" },
  { id: "300", label: "5 min" },
];

function isInTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function GeneralSection({
  metrics,
  profile,
  settings,
  autostart,
  autostartBusy,
  recorderStatus,
  updateInfo,
  checkingUpdates,
  installingUpdate,
  updateProgress,
  installResult,
  installError,
  onToggleAutostart,
  onToggleStartMinimized,
  onToggleMinimizeToTray,
  onToggleAutoBatterySaver,
  onToggleReplayEnabled,
  onChangeReplayDuration,
  onChangeLanguage,
  onOpenFeedback,
  onCheckForUpdates,
  onInstallUpdate,
  onRestartApp,
  onOpenRecordingsFolder,
  onResetWidgetLayout,
  onHardwareNotice,
}: GeneralSectionProps) {
  const { lang, t } = useI18n();
  const currentVersion = profile?.appVersion || APP_VERSION;
  const hasBattery = Boolean(
    metrics.hasBattery ??
      metrics.hardware.hasBattery ??
      profile?.capabilities.hasBattery ??
      (metrics.batteryPercent > 0 || metrics.batteryStatus !== null),
  );
  const gsrAvailable = Boolean(recorderStatus.gsrBackend);
  const [replayBusy, setReplayBusy] = useState(false);
  const [copiedSpecs, setCopiedSpecs] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [layoutResetDone, setLayoutResetDone] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const resetConfirmTimerRef = useRef<number | null>(null);
  const resetDoneTimerRef = useRef<number | null>(null);

  const languageOptions: SegmentedOption<LanguagePreference>[] = [
    { id: "auto", label: t("general.langAuto") },
    { id: "es", label: t("general.langEs") },
    { id: "en", label: t("general.langEn") },
  ];

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (resetConfirmTimerRef.current !== null) {
        window.clearTimeout(resetConfirmTimerRef.current);
      }
      if (resetDoneTimerRef.current !== null) {
        window.clearTimeout(resetDoneTimerRef.current);
      }
    };
  }, []);

  const openUrl = async (url: string) => {
    try {
      if (isInTauri()) {
        await invoke("open_external_url", { url });
      } else {
        window.open(url, "_blank", "noopener,noreferrer");
      }
    } catch (err) {
      onHardwareNotice(formatInvokeError(err, lang));
    }
  };

  const handleToggleReplay = async () => {
    if (replayBusy || !gsrAvailable) return;
    setReplayBusy(true);
    try {
      await onToggleReplayEnabled(!settings.replayEnabled);
    } finally {
      setReplayBusy(false);
    }
  };

  const handleSelectReplayDuration = async (val: ReplayDurationOptionId) => {
    const secs = Number(val) as ReplayDurationSecs;
    if (replayBusy || secs === settings.replayDurationSecs) return;
    setReplayBusy(true);
    try {
      await onChangeReplayDuration(secs);
    } finally {
      setReplayBusy(false);
    }
  };

  const handleCopySummary = async () => {
    const model =
      profile?.modelName || metrics.productName || t("common.linuxDevice");
    const osParts = [
      profile?.distroName || "Linux",
      profile?.desktopEnv || null,
    ].filter(Boolean);
    const cpu =
      metrics.cpuDetail.modelName ||
      profile?.cpuModel ||
      t("general.summaryCpuUnknown");
    const dgpu = metrics.gpuDetail.dedicated?.name;
    const igpu = metrics.gpuDetail.integrated?.name;
    const gpu =
      dgpu && igpu
        ? `${dgpu} + ${igpu}`
        : dgpu || igpu || t("general.summaryGpuFallback");
    const ram =
      metrics.ramTotalGb > 0
        ? `${Math.round(metrics.ramTotalGb)} GB`
        : t("general.summaryRamUnknown");

    const summary = [
      `${t("general.summaryDevice")}: ${model}`,
      `${t("general.summarySystem")}: ${osParts.join(" · ")}`,
      `CPU: ${cpu}`,
      `GPU: ${gpu}`,
      `${t("general.summaryRam")}: ${ram}`,
      `Klementine: v${currentVersion}`,
    ].join("\n");

    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(summary);
      } else {
        const area = document.createElement("textarea");
        area.value = summary;
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        document.execCommand("copy");
        document.body.removeChild(area);
      }
      setCopiedSpecs(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedSpecs(false);
        copyTimerRef.current = null;
      }, 2200);
    } catch {
      onHardwareNotice(t("general.copySpecsErr"));
    }
  };

  const handleResetLayoutClick = () => {
    if (!confirmReset) {
      setConfirmReset(true);
      if (resetConfirmTimerRef.current !== null) {
        window.clearTimeout(resetConfirmTimerRef.current);
      }
      resetConfirmTimerRef.current = window.setTimeout(() => {
        setConfirmReset(false);
        resetConfirmTimerRef.current = null;
      }, 4500);
      return;
    }

    if (resetConfirmTimerRef.current !== null) {
      window.clearTimeout(resetConfirmTimerRef.current);
      resetConfirmTimerRef.current = null;
    }
    setConfirmReset(false);
    onResetWidgetLayout();
    setLayoutResetDone(true);
    if (resetDoneTimerRef.current !== null) {
      window.clearTimeout(resetDoneTimerRef.current);
    }
    resetDoneTimerRef.current = window.setTimeout(() => {
      setLayoutResetDone(false);
      resetDoneTimerRef.current = null;
    }, 2400);
  };

  const replayDurationValue = String(
    settings.replayDurationSecs,
  ) as ReplayDurationOptionId;

  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
        {/* Columna izquierda: Idioma, Repetición en segundo plano, Inicio y bandeja */}
        <div className="flex flex-col gap-4.5">
          {/* Idioma */}
          <div className="km-glass-card flex flex-col gap-2.5 p-5">
            <h3 className="m-0 text-[15.5px] font-semibold text-[var(--km-text-heading)]">
              {t("general.languageTitle")}
            </h3>
            <SegmentedControl
              size="sm"
              ariaLabel={t("general.languageAria")}
              options={languageOptions}
              value={settings.language}
              onChange={onChangeLanguage}
            />
          </div>

          {/* Repetición en segundo plano (30 s · 3 min · 5 min) */}
          <div className="km-glass-card flex flex-col gap-3 p-5">
            <MatteSwitch
              label={t("general.replayTitle")}
              subtitle={
                gsrAvailable
                  ? t("general.replaySubtitle")
                  : t("general.replayUnavailable")
              }
              title={t("general.replaySubtitle")}
              enabled={gsrAvailable && settings.replayEnabled}
              disabled={!gsrAvailable || replayBusy}
              onToggle={() => void handleToggleReplay()}
            />

            {gsrAvailable && settings.replayEnabled ? (
              <div className="km-reveal-in pt-0.5">
                <SegmentedControl
                  size="sm"
                  ariaLabel={t("general.replayDurationAria")}
                  disabled={replayBusy}
                  options={REPLAY_DURATION_OPTIONS}
                  value={replayDurationValue}
                  onChange={(val) => void handleSelectReplayDuration(val)}
                />
              </div>
            ) : null}
          </div>

          {/* Inicio y bandeja */}
          <div className="km-glass-card flex flex-col gap-2.5 p-5">
            <h3 className="m-0 pb-1 text-[15.5px] font-semibold text-[var(--km-text-heading)]">
              {t("general.startupAndTray")}
            </h3>

            <MatteSwitch
              label={t("general.startWithSystem")}
              title={t("general.startWithSystemTip")}
              enabled={autostart.enabled}
              disabled={autostartBusy}
              onToggle={() => onToggleAutostart(!autostart.enabled)}
            />

            <MatteSwitch
              label={t("general.minimizeToTray")}
              title={t("general.minimizeToTrayTip")}
              enabled={settings.minimizeToTrayOnClose}
              onToggle={() =>
                onToggleMinimizeToTray(!settings.minimizeToTrayOnClose)
              }
            />

            <MatteSwitch
              label={t("general.startMinimized")}
              title={t("general.startMinimizedTip")}
              enabled={autostart.enabled && autostart.startMinimized}
              disabled={autostartBusy || !autostart.enabled}
              onToggle={() => onToggleStartMinimized(!autostart.startMinimized)}
            />

            {hasBattery ? (
              <MatteSwitch
                label={t("general.autoBatterySaver")}
                subtitle={t("general.autoBatterySaverSub")}
                title={t("general.autoBatterySaverTip")}
                enabled={settings.autoBatterySaver}
                onToggle={() =>
                  onToggleAutoBatterySaver(!settings.autoBatterySaver)
                }
              />
            ) : null}
          </div>
        </div>

        {/* Columna derecha: Acciones, Actualizaciones y enlaces de Klementine */}
        <div className="flex flex-col gap-4.5">
          {/* Acciones amplias y legibles */}
          <div className="km-glass-card flex flex-col gap-2.5 p-5">
            <h3 className="m-0 pb-1 text-[15.5px] font-semibold text-[var(--km-text-heading)]">
              {t("general.actionsTitle")}
            </h3>

            <button
              type="button"
              onClick={onOpenFeedback}
              className="km-subcard matte-press-sm flex w-full cursor-pointer items-center justify-between gap-3 rounded-[14px] px-4 py-3 text-left transition-colors hover:border-[var(--km-border-hover)] hover:bg-[var(--km-subcard-hover)]"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="km-chip flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-[10px] text-[var(--km-accent)]">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <rect
                      x="3"
                      y="5.5"
                      width="18"
                      height="13"
                      rx="2.5"
                      stroke="currentColor"
                      strokeWidth="1.7"
                    />
                    <path
                      d="M4.5 7.5L12 13L19.5 7.5"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </span>
                <span className="text-[13.5px] font-semibold text-[var(--km-text-heading)]">
                  {t("general.sendFeedback")}
                </span>
              </div>
              <span className="shrink-0 text-[12px] font-medium text-[var(--km-text-muted)]">
                {t("general.feedbackTag")}
              </span>
            </button>

            <button
              type="button"
              onClick={() => void onOpenRecordingsFolder()}
              className="km-subcard matte-press-sm flex w-full cursor-pointer items-center justify-between gap-3 rounded-[14px] px-4 py-3 text-left transition-colors hover:border-[var(--km-border-hover)] hover:bg-[var(--km-subcard-hover)]"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="km-chip flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-[10px] text-[var(--km-accent)]">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path
                      d="M3.5 7.5A2.5 2.5 0 0 1 6 5h4l2 2.5h6A2.5 2.5 0 0 1 20.5 10v7.5A2.5 2.5 0 0 1 18 20H6a2.5 2.5 0 0 1-2.5-2.5V7.5Z"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinejoin="round"
                    />
                  </svg>
                </span>
                <span className="text-[13.5px] font-semibold text-[var(--km-text-heading)]">
                  {t("general.openRecordings")}
                </span>
              </div>
              <span className="shrink-0 text-[12px] font-medium text-[var(--km-text-muted)]">
                {t("general.videosAndGifs")}
              </span>
            </button>

            <button
              type="button"
              onClick={() => void handleCopySummary()}
              className={`matte-press-sm flex w-full cursor-pointer items-center justify-between gap-3 rounded-[14px] border px-4 py-3 text-left transition-colors ${
                copiedSpecs
                  ? "border-[var(--km-accent-border)] bg-[var(--km-accent-soft)]"
                  : "km-subcard hover:border-[var(--km-border-hover)] hover:bg-[var(--km-subcard-hover)]"
              }`}
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="km-chip flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-[10px] text-[var(--km-accent)]">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <rect x="9" y="9" width="11" height="11" rx="2" stroke="currentColor" strokeWidth="1.7" />
                    <path
                      d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                    />
                  </svg>
                </span>
                <span className="text-[13.5px] font-semibold text-[var(--km-text-heading)]">
                  {copiedSpecs
                    ? t("general.specsCopied")
                    : t("general.copySpecs")}
                </span>
              </div>
              <span className="shrink-0 text-[12px] font-medium text-[var(--km-text-muted)]">
                {copiedSpecs ? t("common.done") : t("general.textTag")}
              </span>
            </button>

            <button
              type="button"
              onClick={handleResetLayoutClick}
              className={`matte-press-sm flex w-full cursor-pointer items-center justify-between gap-3 rounded-[14px] border px-4 py-3 text-left transition-colors ${
                confirmReset
                  ? "border-[var(--km-danger-border)] bg-[var(--km-danger-soft)]"
                  : layoutResetDone
                    ? "border-[var(--km-accent-border)] bg-[var(--km-accent-soft)]"
                    : "km-subcard hover:border-[var(--km-border-hover)] hover:bg-[var(--km-subcard-hover)]"
              }`}
            >
              <div className="flex min-w-0 items-center gap-3">
                <span
                  className={`km-chip flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-[10px] ${
                    confirmReset
                      ? "text-[var(--km-danger)]"
                      : "text-[var(--km-accent)]"
                  }`}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path
                      d="M3 12a9 9 0 1 0 2.64-6.36L3 8.25"
                      stroke="currentColor"
                      strokeWidth="1.75"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <path
                      d="M3 3.75V8.25H7.5"
                      stroke="currentColor"
                      strokeWidth="1.75"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </span>
                <span
                  className={`text-[13.5px] font-semibold ${
                    confirmReset
                      ? "text-[var(--km-danger)]"
                      : "text-[var(--km-text-heading)]"
                  }`}
                >
                  {confirmReset
                    ? t("general.resetLayoutConfirm")
                    : layoutResetDone
                      ? t("general.resetLayoutDone")
                      : t("general.resetLayout")}
                </span>
              </div>
              {!confirmReset && !layoutResetDone ? (
                <span className="shrink-0 text-[12px] font-medium text-[var(--km-text-muted)]">
                  {t("common.default")}
                </span>
              ) : null}
            </button>
          </div>

          <div className="km-glass-card flex flex-col gap-4 p-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-2.5">
                  <h3 className="m-0 text-[17.5px] font-semibold tracking-[-0.02em] text-[var(--km-text-heading)]">
                    Klementine
                  </h3>
                  <span className="km-chip km-tabular rounded-full px-2.5 py-0.5 text-[12px] font-semibold text-[var(--km-accent-text)]">
                    v{currentVersion}
                  </span>
                </div>
                <p className="m-0 text-[13px] text-[var(--km-text-secondary)]">
                  {updateInfo?.message || t("general.checkUpdatesHint")}
                </p>
              </div>

              <button
                type="button"
                disabled={checkingUpdates || installingUpdate}
                onClick={() => void onCheckForUpdates(true)}
                className="km-active-pill matte-press-sm h-9 shrink-0 cursor-pointer rounded-full px-4 text-[13px] font-semibold whitespace-nowrap disabled:opacity-55"
              >
                {checkingUpdates
                  ? t("general.checking")
                  : t("general.checkNow")}
              </button>
            </div>

            {installingUpdate && updateProgress ? (
              <div className="km-subcard flex flex-col gap-2 rounded-[14px] p-3.5">
                <div className="flex items-center justify-between text-[13px]">
                  <span className="text-[var(--km-text-primary)]">
                    {updateProgress.message}
                  </span>
                  <span className="km-tabular font-semibold text-[var(--km-accent-text)]">
                    {updateProgress.progress}%
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--km-track)]">
                  <div
                    className="h-full rounded-full bg-[var(--km-accent)] transition-[width] duration-200"
                    style={{ width: `${updateProgress.progress}%` }}
                  />
                </div>
              </div>
            ) : null}

            {installError ? (
              <div className="rounded-[14px] border border-[var(--km-danger-border)] bg-[var(--km-danger-soft)] px-4 py-3 text-[13px] text-[var(--km-danger)]">
                {installError}
              </div>
            ) : null}

            {installResult?.requiresRestart ? (
              <div className="flex items-center justify-between gap-3 rounded-[14px] border border-[var(--km-accent-border)] bg-[var(--km-accent-soft)] px-4 py-3">
                <span className="text-[13.5px] text-[var(--km-accent-text)]">
                  {installResult.message}
                </span>
                <button
                  type="button"
                  onClick={() => void onRestartApp()}
                  className="km-active-pill matte-press-sm shrink-0 cursor-pointer rounded-full px-4 py-1.5 text-[13px] font-semibold"
                >
                  {t("general.restartNow")}
                </button>
              </div>
            ) : null}

            {updateInfo?.updateAvailable && !installingUpdate ? (
              <div className="km-subcard flex flex-col gap-3 rounded-[15px] border-[var(--km-accent-border)] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[14.5px] font-semibold text-[var(--km-text-heading)]">
                    {t("general.newVersionAvailable", {
                      version: updateInfo.latestVersion ?? "",
                    })}
                  </span>
                  <div className="flex items-center gap-2">
                    {updateInfo.canAutoUpdate ? (
                      <button
                        type="button"
                        onClick={() => void onInstallUpdate()}
                        className="km-active-pill matte-press-sm cursor-pointer rounded-full px-4 py-1.5 text-[13px] font-semibold"
                      >
                        {t("general.install")}
                      </button>
                    ) : null}
                    {updateInfo.releaseUrl ? (
                      <button
                        type="button"
                        onClick={() => void openUrl(updateInfo.releaseUrl!)}
                        className="km-chip matte-press-sm cursor-pointer rounded-full border border-[var(--km-border)] px-3.5 py-1.5 text-[13px] text-[var(--km-text-primary)]"
                      >
                        {t("general.viewChanges")}
                      </button>
                    ) : null}
                  </div>
                </div>

                {updateInfo.notes ? (
                  <div className="matte-scroll max-h-[170px] overflow-y-auto border-t border-[var(--km-divider)] pt-3 text-[13px] text-[var(--km-text-secondary)]">
                    <MarkdownView content={updateInfo.notes} />
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-2.5 border-t border-[var(--km-divider)] pt-3.5">
              <button
                type="button"
                onClick={() => void openUrl(PROJECT_LINKS.githubRepo)}
                className="km-chip matte-press-sm cursor-pointer rounded-full border border-[var(--km-border-soft)] px-4 py-1.5 text-[13px] font-medium text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)]"
              >
                {t("general.github")}
              </button>
              <button
                type="button"
                onClick={() => void openUrl(PROJECT_LINKS.githubIssues)}
                className="km-chip matte-press-sm cursor-pointer rounded-full border border-[var(--km-border-soft)] px-4 py-1.5 text-[13px] font-medium text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)]"
              >
                {t("general.reportIssue")}
              </button>
            </div>
          </div>

          {/* Enlace limpio a proyecto hermano */}
          <div className="km-glass-card flex items-center justify-between gap-4 p-5">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[15.5px] font-semibold text-[var(--km-text-heading)]">
                Clementine
              </span>
              <span className="text-[13px] text-[var(--km-text-secondary)]">
                {t("general.clementineSubtitle")}
              </span>
            </div>

            <button
              type="button"
              onClick={() => void openUrl(PROJECT_LINKS.clementineRepo)}
              className="km-chip matte-press-sm flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--km-border-soft)] px-4 py-2 text-[13px] font-semibold text-[var(--km-text-primary)] hover:border-[var(--km-border-hover)]"
            >
              <span>{t("general.viewProject")}</span>
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                <path
                  d="M4.5 2.5H9.5V7.5M9.25 2.75L2.75 9.25"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          </div>
        </div>
      </div>

      {/* Crédito discreto del fondo predeterminado */}
      <footer className="border-t border-[var(--km-divider)] pt-3.5 text-center text-[12px] font-medium text-[var(--km-text-muted)]">
        {t("general.wallpaperCredit")}
      </footer>
    </div>
  );
}
