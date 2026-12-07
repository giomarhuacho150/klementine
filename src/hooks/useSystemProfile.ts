import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { SystemProfile } from "../types/system";

export function useSystemProfile() {
  const [profile, setProfile] = useState<SystemProfile | null>(null);
  const [profileLoaded, setProfileLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    invoke<SystemProfile>("get_system_profile")
      .then((data) => {
        if (active) {
          setProfile(data);
          setProfileLoaded(true);
        }
      })
      .catch((err) => {
        if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
          console.error("Error obteniendo perfil del sistema:", err);
        }
        if (active) {
          setProfileLoaded(true);
        }
      });

    return () => {
      active = false;
    };
  }, []);

  return { profile, profileLoaded };
}
