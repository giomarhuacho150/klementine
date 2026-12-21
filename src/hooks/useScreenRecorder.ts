import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  RecorderFinishedEvent,
  RecorderStatus,
  RecordingMode,
  ReplayDurationSecs,
} from "../types/system";
import { useI18n } from "../i18n";

function isInTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

const DEFAULT_STATUS: RecorderStatus = {
  phase: "idle",
  mode: null,
  elapsedSecs: 0,
  outputPath: null,
  lastSavedPath: null,
  recordingsDir: "~/Videos/Klementine",
  gsrBackend: null,
  hasFfmpeg: false,
  hasSpectacle: false,
  replayActive: false,
  replaySaving: false,
  replayDurationSecs: 30,
};

export function formatRecordingDuration(totalSecs: number): string {
  const safe = Math.max(0, Math.floor(totalSecs));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const mm = String(mins).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  if (hrs > 0) {
    return `${String(hrs).padStart(2, "0")}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export function useScreenRecorder(
  onErrorNotice: (message: string | null) => void,
  windowHidden = false,
) {
  const { t } = useI18n();
  const [status, setStatus] = useState<RecorderStatus>(DEFAULT_STATUS);
  const [liveElapsedSecs, setLiveElapsedSecs] = useState(0);
  const [lastFinished, setLastFinished] =
    useState<RecorderFinishedEvent | null>(null);
  const [missingComponentMsg, setMissingComponentMsg] = useState<string | null>(
    null,
  );

  const finishTimerRef = useRef<number | null>(null);

  const refreshStatus = useCallback(async () => {
    if (!isInTauri()) return;
    try {
      const s = await invoke<RecorderStatus>("get_recorder_status");
      setStatus(s);
      setLiveElapsedSecs(s.elapsedSecs);
    } catch {
      // Ignore outside desktop runtime
    }
  }, []);

  useEffect(() => {
    if (!isInTauri()) return;
    let cancelled = false;
    const unlisteners: UnlistenFn[] = [];

    void refreshStatus();

    const setup = async () => {
      try {
        unlisteners.push(
          await listen<RecorderStatus>("klementine://recorder-state", (e) => {
            if (cancelled) return;
            setStatus(e.payload);
            setLiveElapsedSecs(e.payload.elapsedSecs);
          }),
        );
        unlisteners.push(
          await listen<RecorderFinishedEvent>(
            "klementine://recorder-finished",
            (e) => {
              if (cancelled) return;
              setLastFinished(e.payload);
              if (finishTimerRef.current !== null) {
                window.clearTimeout(finishTimerRef.current);
              }
              finishTimerRef.current = window.setTimeout(() => {
                setLastFinished(null);
                finishTimerRef.current = null;
              }, 12000);
            },
          ),
        );
        unlisteners.push(
          await listen("klementine://capabilities-changed", () => {
            if (!cancelled) {
              void refreshStatus();
            }
          }),
        );
      } catch {
        // Ignore
      }
    };

    void setup();

    return () => {
      cancelled = true;
      for (const fn of unlisteners) fn();
      if (finishTimerRef.current !== null) {
        window.clearTimeout(finishTimerRef.current);
      }
    };
  }, [refreshStatus]);

  // Cronómetro en vivo mientras está grabando (se pausa en UI si la ventana está oculta y resincroniza al volver)
  useEffect(() => {
    if (status.phase !== "recording" || windowHidden) return;
    const interval = window.setInterval(() => {
      setLiveElapsedSecs((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(interval);
  }, [status.phase, windowHidden]);

  useEffect(() => {
    if (!windowHidden && status.phase === "recording") {
      void refreshStatus();
    }
  }, [refreshStatus, status.phase, windowHidden]);

  const startRecording = useCallback(
    async (mode: RecordingMode) => {
      setLastFinished(null);
      setMissingComponentMsg(null);
      if (!isInTauri()) {
        onErrorNotice(t("rec.errDesktopOnly"));
        return;
      }
      try {
        const next = await invoke<RecorderStatus>("start_screen_recording", {
          mode,
        });
        setStatus(next);
        setLiveElapsedSecs(next.elapsedSecs);
      } catch (err) {
        const msg =
          typeof err === "string"
            ? err
            : err instanceof Error
              ? err.message
              : t("rec.errStart");
        if (msg.startsWith("MISSING_COMPONENT:")) {
          setMissingComponentMsg(msg.replace("MISSING_COMPONENT:", "").trim());
        } else {
          onErrorNotice(msg);
        }
      }
    },
    [onErrorNotice, t],
  );

  const togglePause = useCallback(async () => {
    if (!isInTauri()) return;
    try {
      const next = await invoke<RecorderStatus>("toggle_pause_recording");
      setStatus(next);
      setLiveElapsedSecs(next.elapsedSecs);
    } catch (err) {
      const msg = typeof err === "string" ? err : t("rec.errPause");
      onErrorNotice(msg);
    }
  }, [onErrorNotice, t]);

  const stopRecording = useCallback(async () => {
    if (!isInTauri()) return;
    try {
      const next = await invoke<RecorderStatus>("stop_screen_recording");
      setStatus(next);
    } catch (err) {
      const msg = typeof err === "string" ? err : t("rec.errStop");
      onErrorNotice(msg);
    }
  }, [onErrorNotice, t]);

  const configurePassiveReplay = useCallback(
    async (enabled: boolean, durationSecs: ReplayDurationSecs) => {
      setMissingComponentMsg(null);
      if (!isInTauri()) {
        setStatus((prev) => ({
          ...prev,
          replayActive: enabled,
          replayDurationSecs: durationSecs,
        }));
        return true;
      }
      try {
        const next = await invoke<RecorderStatus>("set_passive_replay_config", {
          enabled,
          durationSecs,
        });
        setStatus(next);
        return true;
      } catch (err) {
        const msg =
          typeof err === "string"
            ? err
            : err instanceof Error
              ? err.message
              : t("rec.errConfigReplay");
        if (msg.startsWith("MISSING_COMPONENT:")) {
          setMissingComponentMsg(msg.replace("MISSING_COMPONENT:", "").trim());
        } else {
          onErrorNotice(msg);
        }
        return false;
      }
    },
    [onErrorNotice, t],
  );

  const saveReplayClip = useCallback(async () => {
    if (!isInTauri()) return;
    try {
      const next = await invoke<RecorderStatus>("save_replay_clip");
      setStatus(next);
    } catch (err) {
      const msg = typeof err === "string" ? err : t("rec.errSaveClip");
      onErrorNotice(msg);
    }
  }, [onErrorNotice, t]);

  const launchSpectacle = useCallback(async () => {
    if (!isInTauri()) return;
    try {
      await invoke("launch_spectacle");
    } catch (err) {
      const msg = typeof err === "string" ? err : t("rec.errSpectacle");
      onErrorNotice(msg);
    }
  }, [onErrorNotice, t]);

  const openRecordingsFolder = useCallback(async () => {
    if (!isInTauri()) return;
    try {
      await invoke("open_recordings_folder");
    } catch (err) {
      const msg = typeof err === "string" ? err : t("rec.errOpenFolder");
      onErrorNotice(msg);
    }
  }, [onErrorNotice, t]);

  const openRecordingFile = useCallback(
    async (path: string) => {
      if (!isInTauri()) return;
      try {
        await invoke("open_recording_file", { path });
      } catch (err) {
        const msg = typeof err === "string" ? err : t("rec.errOpenFile");
        onErrorNotice(msg);
      }
    },
    [onErrorNotice, t],
  );

  const dismissFinished = useCallback(() => {
    if (finishTimerRef.current !== null) {
      window.clearTimeout(finishTimerRef.current);
      finishTimerRef.current = null;
    }
    setLastFinished(null);
  }, []);

  const dismissMissing = useCallback(() => {
    setMissingComponentMsg(null);
  }, []);

  return {
    status,
    liveElapsedSecs,
    lastFinished,
    missingComponentMsg,
    refreshStatus,
    startRecording,
    togglePause,
    stopRecording,
    configurePassiveReplay,
    saveReplayClip,
    launchSpectacle,
    openRecordingsFolder,
    openRecordingFile,
    dismissFinished,
    dismissMissing,
  };
}
