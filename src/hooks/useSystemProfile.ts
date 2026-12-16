import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useCallback, useEffect, useState } from "react";
import type { SystemProfile } from "../types/system";

function isInTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function useSystemProfile() {
  const [profile, setProfile] = useState<SystemProfile | null>(null);
  const [profileLoaded, setProfileLoaded] = useState(false);

  const refreshProfile = useCallback(async () => {
    if (!isInTauri()) {
      setProfileLoaded(true);
      return null;
    }
    try {
      const data = await invoke<SystemProfile>("get_system_profile");
      setProfile(data);
      setProfileLoaded(true);
      return data;
    } catch (err) {
      console.error("Error obteniendo perfil del sistema:", err);
      setProfileLoaded(true);
      return null;
    }
  }, []);

  useEffect(() => {
    let active = true;
    let unlisten: UnlistenFn | null = null;

    void refreshProfile();

    if (isInTauri()) {
      void listen<SystemProfile>("klementine://capabilities-changed", (event) => {
        if (!active) return;
        setProfile(event.payload);
        setProfileLoaded(true);
      })
        .then((fn) => {
          if (active) {
            unlisten = fn;
          } else {
            fn();
          }
        })
        .catch(() => {});
    }

    return () => {
      active = false;
      unlisten?.();
    };
  }, [refreshProfile]);

  return { profile, profileLoaded, setProfile, refreshProfile };
}
