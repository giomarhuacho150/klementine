# Arquitectura técnica de Klementine

Este documento describe la arquitectura interna de **Klementine v1.1.1**, sus módulos frontend y backend, el pipeline de telemetría de hardware, el modelo de separación de privilegios con Polkit, el comprobador de actualizaciones y el motor de temas mate/adaptativo.

---

## Visión general

Klementine sigue una arquitectura híbrida ligera sobre **Tauri v2**:

- **Frontend (`src/`)**: React 19 + TypeScript + Tailwind CSS v4. Renderiza la ventana sin bordes nativos (`decorations: false`), gestiona estado de UI, preferencias persistidas en `localStorage`, galería local y extracción de paleta adaptativa.
- **Backend (`src-tauri/src/`)**: Rust nativo compilado. Se encarga de la detección de hardware, muestreo de sensores (`sysfs`, `hwmon`, RAPL, PCI PM, `nvidia-smi`), listado seguro de carpetas de imágenes, apertura de enlaces externos, envío de sugerencias y delegación privilegiada vía `pkexec`.
- **Capa privilegiada (`scripts/`)**: `klementine-helper` (POSIX `sh`) + política/regla Polkit instaladas en el sistema.

```mermaid
flowchart LR
    UI["Frontend React / TypeScript\n(6 vistas + Motor de temas)"]
    IPC["Tauri v2 IPC\n(invoke)"]
    RUST["Backend Rust\n(profile, metrics, hardware,\ndiagnostics, updater, wallpapers, feedback)"]
    SYSFS_R["Lectura sin root\n(/sys, /proc, hwmon,\nRAPL, lspci, nvidia-smi)"]
    PKEXEC["pkexec + Polkit\n(wheel / sudo)"]
    HELPER["/usr/local/bin/klementine-helper\n(validación estricta)"]
    SYSFS_W["Escritura sysfs\n(intel_pstate, cpufreq,\nlinuwu_sense)"]

    UI <--> IPC
    IPC <--> RUST
    RUST --> SYSFS_R
    RUST --> PKEXEC
    PKEXEC --> HELPER
    HELPER --> SYSFS_W
```

---

## Estructura del proyecto

```text
klementine/
├── scripts/
│   ├── klementine-helper           # Escritor privilegiado POSIX sh con validación estricta
│   ├── org.cachyos.klementine.policy # Acción Polkit vinculada al path exacto del helper
│   ├── 50-klementine.rules         # Regla Polkit para sesiones locales activas (wheel / sudo)
│   ├── install-helper.sh           # Instalador multi-distro
│   └── uninstall-helper.sh         # Desinstalador limpio
├── src/
│   ├── App.tsx                     # Orquestador de vistas, SplashScreen y estado global
│   ├── App.css                     # Tokens CSS semánticos (3 temas), microanimaciones y scrollbars
│   ├── config/appLinks.ts          # Constantes centralizadas (GitHub, Web3Forms)
│   ├── hooks/
│   │   ├── useAdaptiveTheme.ts     # Extracción de color dominante y paleta mate adaptativa
│   │   ├── useAppSettings.ts       # Preferencias persistidas en localStorage
│   │   ├── useSystemMetrics.ts     # Polling desacoplado de sensores (Rápida / Normal / Suave)
│   │   ├── useSystemProfile.ts     # Perfil de hardware inicial
│   │   ├── useUpdateChecker.ts     # Estado reactivo de comprobación de actualizaciones
│   │   ├── useUserPresets.ts       # Presets combinados personalizados (CPU + Ventiladores)
│   │   └── useWallpapers.ts        # Galería personal local elegida por el usuario
│   ├── components/
│   │   ├── TopBar.tsx              # Barra superior arrastrable, píldora deslizante y controles
│   │   ├── WallpaperPanel.tsx      # Galería personal + halo adaptativo
│   │   ├── HardwarePanel.tsx       # Panel derecho de Portada con controles rápidos
│   │   ├── SplashScreen.tsx        # Pantalla de bienvenida con espera y transición suave
│   │   ├── CommandPalette.tsx      # Buscador rápido de acciones (Ctrl+K)
│   │   ├── MiniPillView.tsx        # Modo Mini-Píldora flotante compacto
│   │   ├── ui/                     # Primitivos mate (SurfaceCard, SegmentedControl, MatteSwitch...)
│   │   └── views/                  # FansView, CpuView, GpuView, TipsView, SettingsView
│   └── types/system.ts             # Contratos TypeScript alineados con serde camelCase
└── src-tauri/src/
    ├── lib.rs                      # Registro de plugins, System Tray, ventana GTK y comandos IPC
    ├── autostart.rs                # Gestión nativa de ~/.config/autostart/klementine.desktop
    ├── diagnostics.rs              # Motor de diagnóstico profundo multi-muestra en 5 áreas
    ├── profile.rs                  # Detección DMI, distro, PCI GPUs, backend térmico y permisos
    ├── metrics.rs                  # Recolección en vivo (sysinfo, hwmon, RAPL, PCI PM, nvidia-smi)
    ├── hardware.rs                 # Lectura de estado y puente hacia pkexec/klementine-helper
    ├── updater.rs                  # Comprobador semántico de versiones contra GitHub Releases
    ├── wallpapers.rs               # Escaneo local y registro dinámico en asset_protocol_scope
    └── feedback.rs                 # Validación y envío JSON a Web3Forms sin bloqueos CORS
```

---

## Backend Rust y pipeline de telemetría

### 1. Perfil y capacidades (`profile.rs`)

Al arrancar, `MetricsState::new()` ejecuta `collect_system_profile()` una sola vez para cachear información estática:

- **Distribución y kernel**: parsea `/etc/os-release` (`PRETTY_NAME` / `NAME`) y `/proc/sys/kernel/osrelease`.
- **Identidad DMI**: lee `/sys/class/dmi/id/{sys_vendor,product_family,product_name,board_name}` filtrando placeholders del fabricante.
- **Topología gráfica PCI**: recorre `/sys/bus/pci/devices` filtrando clase `0x03*`, lee `vendor`, `uevent` (`DRIVER=`) y `boot_vga`, y enriquece los nombres comerciales con `lspci`.
- **Backend térmico y capacidades**: detecta `/sys/devices/platform/acer-wmi/{nitro_sense,predator_sense}` (`linuwu-sense`), `asus-nb-wmi` (`asus`), `/sys/firmware/acpi/platform_profile` (`acpi`) o fallback `universal`.
- **Diagnóstico técnico (`get_system_diagnostics`)**: comprueba `/sys/module/linuwu_sense`, permisos de `/usr/local/bin/klementine-helper`, presencia de la política Polkit y estado real de autorización con `pkcheck`.

### 2. Muestreo en tiempo real (`metrics.rs`)

El comando `get_system_metrics` combina `sysinfo` (estado compartido en `Mutex<System>`) con lecturas en un hilo bloqueante (`spawn_blocking`) para no congelar el loop de eventos:

- **CPU y frecuencias**: uso global y por hilo vía `sysinfo`, temperatura priorizando sensores `coretemp` / `k10temp` / `zenpower` (`Package` / `Tctl` / `Tdie`) sobre `hwmon`, y pico de frecuencia escaneando `/sys/devices/system/cpu/cpu*/cpufreq/scaling_cur_freq`.
- **Potencia de paquete (RAPL)**: calcula vatios por diferencia temporal sobre `/sys/class/powercap/intel-rapl:0/energy_uj`, manejando desbordamientos con `max_energy_range_uj`.
- **GPU híbrida y respeto estricto a D3cold**:
    - Antes de consultar una dGPU NVIDIA, lee `/sys/bus/pci/devices/<slot>/power/runtime_status`.
    - Si el estado es `suspended`, **omite por completo** la llamada a `nvidia-smi` y reporta `0.0 W` y estado `suspended`, evitando despertar la tarjeta dedicada y preservando la batería.
    - Cuando está `active`, ejecuta una sola consulta CSV a `nvidia-smi` para uso, temperatura, potencia, límites TDP, VRAM y relojes.
    - Para la iGPU, consulta `/sys/class/drm/card*/gt_act_freq_mhz` y `gt_max_freq_mhz`.
- **Turbinas, disco y batería**: lee `fan*_input` en `/sys/class/hwmon/hwmon*`, espacio del punto de montaje `/` y `/sys/class/power_supply/BAT*/capacity`.

### 3. Separación de privilegios (`hardware.rs` + `scripts/`)

Todos los comandos mutadores (`set_power_mode`, `set_cpu_limit`, `set_fan_speeds`, `set_max_fan`, `set_battery_limiter`):

1. Validan rangos y disponibilidad de hardware en Rust antes de elevar privilegios.
2. Comprueban la existencia de `/usr/local/bin/klementine-helper`; si falta, devuelven un mensaje informativo no intrusivo sin lanzar ventanas emergentes de error.
3. Ejecutan `pkexec /usr/local/bin/klementine-helper <subcomando> ...`.
4. La regla `/etc/polkit-1/rules.d/50-klementine.rules` concede `polkit.Result.YES` únicamente si:
    - `action.id === "org.cachyos.klementine.helper"`
    - `subject.active === true && subject.local === true`
    - `subject.isInGroup("wheel") || subject.isInGroup("sudo")`
    - `program` coincide con `/usr/local/bin/klementine-helper` (cuando está presente en `pkexec`).

### 4. Buzón de sugerencias (`feedback.rs`)

Para evitar cualquier restricción de CORS o rechazo de cabecera `Origin` en WebKitGTK (`tauri://localhost`), `submit_feedback` valida localmente los campos (categoría permitida, longitud, formato opcional de correo y honeypot `botcheck`) y realiza un `POST` JSON a `https://api.web3forms.com/submit` pasando el cuerpo por `stdin` a `curl` (evitando exponer el contenido en los argumentos del proceso). En entornos web sin runtime Tauri o sin `curl`, el frontend dispone de respaldo directo con `fetch`.

---

## Motor de temas y estética mate

### Variables CSS semánticas (`src/App.css`)

Toda la interfaz se apoya en tokens semánticos (`--km-bg`, `--km-surface`, `--km-surface-elevated`, `--km-surface-subtle`, `--km-border`, `--km-text-*`, `--km-accent`, `--km-accent-fg`, `--km-track`, `--km-scroll-thumb`, etc.) conmutados mediante el atributo `data-theme` en `<html>`:

- **`dark` (Carbón mate)**: paleta oscura de bajo deslumbramiento (`#0E0E10`, tarjetas `#1E1E21` / `#212124`, acento blanco mate `#E6E6E8`).
- **`light` (Claro mate)**: alabastro mate (`#F3F3F5`, tarjetas `#FFFFFF` / `#FAFAFA`, bordes `rgba(0,0,0,0.08)`, texto `#141416`, secundario `#5C5C66` y acentos activos `#18181B` con texto claro `#FAFAFA`).
- **`adaptive` (Adaptativo)**: aplica dinámicamente un tinte derivado de la fotografía activa en Portada manteniendo la base oscura y transiciones suaves de `300ms`.

Un script síncrono mínimo en `index.html` lee `klementine.settings.v1` de `localStorage` antes del primer pintado para evitar parpadeos de tema al iniciar la ventana.

### Extracción de color adaptativo (`src/hooks/useAdaptiveTheme.ts`)

1. Carga la imagen activa (`fetch` → `Blob` URL para evitar tainting de canvas en `asset://`, con respaldo directo `crossOrigin="anonymous"`) y la reduce en memoria a un `<canvas>` de **48×48 píxeles** (sin dependencias externas).
2. Descarta píxeles casi negros (`L < 0.08`), casi blancos (`L > 0.94`) o acromáticos, y agrupa los tonos en **18 cubetas de matiz** (20° cada una) ponderadas por saturación y proximidad al tono medio.
3. Calcula el color ganador en HSL y acota estrictamente saturación y luminosidad:
    - Mezcla el tinte al **~6–8%** sobre el fondo carbón (`#0E0E10`) y superficies (`#1E1E21` / `#212124`).
    - Genera un halo difuso suave (`--km-photo-halo`) detrás del marco de la foto en `WallpaperPanel`.
    - Acota el acento (`--km-accent`) a luminosidad alta (`L = 0.85`) y saturación contenida (`S ≤ 0.30`), asegurando contraste alto tanto sobre superficies oscuras como bajo texto oscuro (`#141416`) en píldoras activas y botones.
4. Cachea los resultados por URL de imagen en memoria (hasta 40 entradas) para cambios instantáneos al navegar la galería.
