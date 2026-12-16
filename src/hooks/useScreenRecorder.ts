import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  RecorderFinishedEvent,
  RecorderStatus,
  RecordingMode,
} from "../types/system";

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
) {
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

  // Cronómetro en vivo mientras está grabando (se detiene al pausar)
  useEffect(() => {
    if (status.phase !== "recording") return;
    const interval = window.setInterval(() => {
      setLiveElapsedSecs((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(interval);
  }, [status.phase]);

  const startRecording = useCallback(
    async (mode: RecordingMode) => {
      setLastFinished(null);
      setMissingComponentMsg(null);
      if (!isInTauri()) {
        onErrorNotice(
          "La grabación de pantalla solo está disponible en la app de escritorio.",
        );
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
              : "No se pudo iniciar la grabación.";
        if (msg.startsWith("MISSING_COMPONENT:")) {
          setMissingComponentMsg(msg.replace("MISSING_COMPONENT:", "").trim());
        } else {
          onErrorNotice(msg);
        }
      }
    },
    [onErrorNotice],
  );

  const togglePause = useCallback(async () => {
    if (!isInTauri()) return;
    try {
      const next = await invoke<RecorderStatus>("toggle_pause_recording");
      setStatus(next);
      setLiveElapsedSecs(next.elapsedSecs);
    } catch (err) {
      const msg = typeof err === "string" ? err : "No se pudo pausar la grabación.";
      onErrorNotice(msg);
    }
  }, [onErrorNotice]);

  const stopRecording = useCallback(async () => {
    if (!isInTauri()) return;
    try {
      const next = await invoke<RecorderStatus>("stop_screen_recording");
      setStatus(next);
    } catch (err) {
      const msg = typeof err === "string" ? err : "No se pudo detener la grabación.";
      onErrorNotice(msg);
    }
  }, [onErrorNotice]);

  const launchSpectacle = useCallback(async () => {
    if (!isInTauri()) return;
    try {
      await invoke("launch_spectacle");
    } catch (err) {
      const msg = typeof err === "string" ? err : "No se pudo abrir Spectacle.";
      onErrorNotice(msg);
    }
  }, [onErrorNotice]);

  const openRecordingsFolder = useCallback(async () => {
    if (!isInTauri()) return;
    try {
      await invoke("open_recordings_folder");
    } catch (err) {
      const msg =
        typeof err === "string"
          ? err
          : "No se pudo abrir la carpeta de grabaciones.";
      onErrorNotice(msg);
    }
  }, [onErrorNotice]);

  const openRecordingFile = useCallback(
    async (path: string) => {
      if (!isInTauri()) return;
      try {
        await invoke("open_recording_file", { path });
      } catch (err) {
        const msg =
          typeof err === "string" ? err : "No se pudo abrir el vídeo guardado.";
        onErrorNotice(msg);
      }
    },
    [onErrorNotice],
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
    launchSpectacle,
    openRecordingsFolder,
    openRecordingFile,
    dismissFinished,
    dismissMissing,
  };
}
