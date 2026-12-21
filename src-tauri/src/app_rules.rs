use crate::hardware::{CpuLimitMode, FanModeId};
use serde::{Deserialize, Serialize};

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppProfileRule {
    pub id: String,
    pub app_name: String,
    pub match_key: String,
    pub preset_id: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedUserPreset {
    pub id: String,
    pub name: String,
    pub cpu_mode: CpuLimitMode,
    #[serde(default)]
    pub cpu_custom_pct: Option<u8>,
    pub fan_mode: FanModeId,
    pub fan_speed_pct: [u8; 2],
}

pub fn default_user_presets() -> Vec<PersistedUserPreset> {
    vec![
        PersistedUserPreset {
            id: "preset-gaming".to_string(),
            name: "Modo Juego".to_string(),
            cpu_mode: CpuLimitMode::Gaming,
            cpu_custom_pct: None,
            fan_mode: FanModeId::Breeze,
            fan_speed_pct: [55, 55],
        },
        PersistedUserPreset {
            id: "preset-night".to_string(),
            name: "Noche silenciosa".to_string(),
            cpu_mode: CpuLimitMode::Eco,
            cpu_custom_pct: None,
            fan_mode: FanModeId::Auto,
            fan_speed_pct: [0, 0],
        },
    ]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SavedPreRuleState {
    pub cpu_mode: CpuLimitMode,
    pub cpu_custom_pct: Option<u8>,
    pub fan_mode: FanModeId,
    pub fan_speed_pct: [u8; 2],
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunningAppCandidate {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AppRuleAction {
    ApplyPreset {
        rule_id: String,
        preset_id: String,
        matched_app_name: String,
    },
    RestorePrevious {
        state: SavedPreRuleState,
        previous_app_name: String,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppRuleChangedEvent {
    pub active_preset_id: Option<String>,
    pub active_rule_id: Option<String>,
    pub app_name: Option<String>,
    pub preset_name: Option<String>,
}

fn normalize_match_token(raw: &str) -> String {
    raw.trim().to_ascii_lowercase()
}

pub fn rule_matches_app(rule: &AppProfileRule, app: &RunningAppCandidate) -> bool {
    if !rule.enabled {
        return false;
    }

    let key = normalize_match_token(&rule.match_key);
    let rule_name = normalize_match_token(&rule.app_name);
    let app_id = normalize_match_token(&app.id);
    let app_name = normalize_match_token(&app.name);

    let matches_token = |needle: &str| -> bool {
        if needle.len() < 2 {
            return false;
        }
        if app_id == needle || app_name == needle {
            return true;
        }
        // Coincidencia por último segmento de desktop ID (ej. org.blender.Blender -> blender)
        if let Some(last_seg) = app_id.rsplit('.').next() {
            if last_seg == needle {
                return true;
            }
        }
        if needle.len() >= 3 && (app_name.contains(needle) || app_id.contains(needle)) {
            return true;
        }
        false
    };

    matches_token(&key) || (!rule_name.is_empty() && matches_token(&rule_name))
}

#[derive(Debug, Clone, Default)]
pub struct AppProfileEngine {
    active_rule_id: Option<String>,
    active_preset_id: Option<String>,
    active_app_name: Option<String>,
    saved_pre_rule_state: Option<SavedPreRuleState>,
}

impl AppProfileEngine {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_active(&self) -> bool {
        self.active_rule_id.is_some()
    }

    #[allow(dead_code)]
    pub fn active_preset_id(&self) -> Option<&str> {
        self.active_preset_id.as_deref()
    }

    pub fn evaluate(
        &mut self,
        rules: &[AppProfileRule],
        running_apps: &[RunningAppCandidate],
        current_state: SavedPreRuleState,
    ) -> Option<AppRuleAction> {
        let matched = rules.iter().filter(|r| r.enabled).find_map(|rule| {
            running_apps
                .iter()
                .find(|app| rule_matches_app(rule, app))
                .map(|app| (rule, app))
        });

        match matched {
            Some((rule, app)) => {
                if self.active_rule_id.as_deref() == Some(rule.id.as_str())
                    && self.active_preset_id.as_deref() == Some(rule.preset_id.as_str())
                {
                    return None;
                }

                if self.saved_pre_rule_state.is_none() {
                    self.saved_pre_rule_state = Some(current_state);
                }

                let display_app = if app.name.trim().is_empty() {
                    rule.app_name.clone()
                } else {
                    app.name.clone()
                };

                self.active_rule_id = Some(rule.id.clone());
                self.active_preset_id = Some(rule.preset_id.clone());
                self.active_app_name = Some(display_app.clone());

                Some(AppRuleAction::ApplyPreset {
                    rule_id: rule.id.clone(),
                    preset_id: rule.preset_id.clone(),
                    matched_app_name: display_app,
                })
            }
            None => {
                if self.active_rule_id.is_none() {
                    return None;
                }
                let prev_app = self
                    .active_app_name
                    .take()
                    .unwrap_or_else(|| "la app".to_string());
                self.active_rule_id = None;
                self.active_preset_id = None;
                let saved = self.saved_pre_rule_state.take()?;
                Some(AppRuleAction::RestorePrevious {
                    state: saved,
                    previous_app_name: prev_app,
                })
            }
        }
    }
}

pub fn resolve_preset_by_id<'a>(
    presets: &'a [PersistedUserPreset],
    preset_id: &str,
) -> Option<PersistedUserPreset> {
    if let Some(found) = presets.iter().find(|p| p.id == preset_id) {
        return Some(found.clone());
    }
    default_user_presets()
        .into_iter()
        .find(|p| p.id == preset_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_rule(id: &str, app_name: &str, match_key: &str, preset_id: &str) -> AppProfileRule {
        AppProfileRule {
            id: id.to_string(),
            app_name: app_name.to_string(),
            match_key: match_key.to_string(),
            preset_id: preset_id.to_string(),
            enabled: true,
        }
    }

    fn balanced_auto_state() -> SavedPreRuleState {
        SavedPreRuleState {
            cpu_mode: CpuLimitMode::Gaming,
            cpu_custom_pct: None,
            fan_mode: FanModeId::Auto,
            fan_speed_pct: [0, 0],
        }
    }

    #[test]
    fn matches_running_apps_by_id_name_or_substring_and_ignores_disabled() {
        let mut rule = sample_rule("r1", "Dota 2", "dota 2", "preset-gaming");
        let dota = RunningAppCandidate {
            id: "steam_app_570".to_string(),
            name: "Dota 2".to_string(),
        };
        let firefox = RunningAppCandidate {
            id: "firefox".to_string(),
            name: "Firefox".to_string(),
        };

        assert!(rule_matches_app(&rule, &dota));
        assert!(!rule_matches_app(&rule, &firefox));

        rule.enabled = false;
        assert!(!rule_matches_app(&rule, &dota));

        let blender_rule = sample_rule("r2", "Blender", "blender", "preset-gaming");
        let blender_flatpak = RunningAppCandidate {
            id: "org.blender.Blender".to_string(),
            name: "Blender 4.3".to_string(),
        };
        assert!(rule_matches_app(&blender_rule, &blender_flatpak));
    }

    #[test]
    fn app_profile_engine_applies_on_launch_and_restores_when_all_matched_apps_close() {
        let mut engine = AppProfileEngine::new();
        let rules = vec![
            sample_rule("r1", "Dota 2", "dota 2", "preset-gaming"),
            sample_rule("r2", "Blender", "blender", "preset-night"),
        ];
        let initial_state = balanced_auto_state();

        // Sin apps coincidentes: no hace nada
        let firefox = vec![RunningAppCandidate {
            id: "firefox".to_string(),
            name: "Firefox".to_string(),
        }];
        assert_eq!(engine.evaluate(&rules, &firefox, initial_state), None);
        assert!(!engine.is_active());

        // Se abre Dota 2 -> aplica preset-gaming y guarda el estado previo
        let with_dota = vec![
            RunningAppCandidate {
                id: "firefox".to_string(),
                name: "Firefox".to_string(),
            },
            RunningAppCandidate {
                id: "steam_app_570".to_string(),
                name: "Dota 2".to_string(),
            },
        ];
        assert_eq!(
            engine.evaluate(&rules, &with_dota, initial_state),
            Some(AppRuleAction::ApplyPreset {
                rule_id: "r1".to_string(),
                preset_id: "preset-gaming".to_string(),
                matched_app_name: "Dota 2".to_string(),
            })
        );
        assert!(engine.is_active());

        // Mientras Dota 2 sigue abierto: no repite la aplicación
        let active_gaming_state = SavedPreRuleState {
            cpu_mode: CpuLimitMode::Turbo,
            cpu_custom_pct: None,
            fan_mode: FanModeId::Breeze,
            fan_speed_pct: [55, 55],
        };
        assert_eq!(
            engine.evaluate(&rules, &with_dota, active_gaming_state),
            None
        );

        // Si Dota 2 cierra pero Blender está abierto: cambia a la regla de Blender sin perder el estado pre-regla original
        let with_blender = vec![RunningAppCandidate {
            id: "org.blender.Blender".to_string(),
            name: "Blender".to_string(),
        }];
        assert_eq!(
            engine.evaluate(&rules, &with_blender, active_gaming_state),
            Some(AppRuleAction::ApplyPreset {
                rule_id: "r2".to_string(),
                preset_id: "preset-night".to_string(),
                matched_app_name: "Blender".to_string(),
            })
        );

        // Cuando TODAS las apps con regla cierran -> restaura el estado previo original (initial_state)
        assert_eq!(
            engine.evaluate(&rules, &firefox, active_gaming_state),
            Some(AppRuleAction::RestorePrevious {
                state: initial_state,
                previous_app_name: "Blender".to_string(),
            })
        );
        assert!(!engine.is_active());

        // Siguiente tick sin apps: nada que restaurar
        assert_eq!(engine.evaluate(&rules, &firefox, initial_state), None);
    }
}
