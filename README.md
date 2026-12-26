<div align="center">

<img src="docs/assets/klementine-icon.png" alt="Klementine" width="108" height="108" />

# Klementine

**Lightweight native hardware, thermal & desktop control center for Linux**

<sub>v1.3.5 · Laptops & Desktops · Wayland & X11 · Rust + Tauri 2 · MIT License</sub>

<p>
  <strong>English</strong> · <a href="README.es.md">Español</a>
</p>

<p>
  <a href="https://github.com/giomarhuacho150/klementine/releases/latest"><strong>Latest Release</strong></a> ·
  <a href="#features"><strong>Features</strong></a> ·
  <a href="#installation"><strong>Installation</strong></a> ·
  <a href="#thermal-safety"><strong>Thermal Safety</strong></a> ·
  <a href="#help-add-your-laptop"><strong>Hardware Support</strong></a>
</p>

</div>

---

<p align="center">
  <img src="docs/preview.png" alt="Klementine desktop preview" width="900" />
</p>

<p align="center">
  <img src="docs/fans-curve.png" alt="Klementine thermal fan curve editor" width="900" />
</p>

Klementine is a fast, quiet Linux desktop control center built with **Rust**, **Tauri 2**, and **React**. Originally developed on the Acer Nitro V15 and expanding across Linux laptops and desktops, it brings thermal-safe fan control, power profiles, live telemetry, media & audio controls, and passive background instant replay onto your own wallpaper—while idling at **0% CPU in the system tray**.

## Features

- **Unified Fan Curve Engine**
  - Backend Rust arbiter acts as the single source of truth across `Auto`, `Curve`, `Manual`, and `Max Fan`, with an interactive curve editor and safe 10-second live speed preview.
  - Predictable thermal behavior: 7 s smoothing, 5 °C downward hysteresis, 5% deadband, immediate response on explicit user changes, and transparent hardware minimum floor display (e.g., `25%` on `nitro_v4` / `ANV15` ECs).
- **Reliable `Auto` Mode & Low-Overhead EC Caching**
  - Safe `klementine-helper fan-auto` restoration on `nitro_v4` (`linuwu_sense`) without `0,0` stall traps.
  - Cached EC/sysfs reads (`5 s` write-through cache, `OnceLock` capability caching, and `/run/klementine/fan_mode` tmpfs state) avoid unnecessary EC polling and prevent audio glitches.
- **Universal Linux Hardware Backends**
  - Auto-detects laptops and desktops: `linuwu_sense` (Acer Predator/Nitro), `asusctl` (ASUS ROG/TUF), `thinkpad_acpi` (ThinkPad), `dell-smm-hwmon` (Dell), generic `hwmon` PWM controllers, Intel/AMD CPU limits, and kernel 80% battery charge thresholds.
  - Privileged writes go through a minimal audited Polkit helper (`klementine-helper`)—the UI never runs as `root`.
- **Static Liquid Glass UI (0% Tray Idle CPU)**
  - Edge-to-edge local wallpaper canvas with adaptive smoked/crystal/matte cards, **zero live CSS `backdrop-filter: blur`** and **zero infinite 60 FPS animations**, keeping WebKitGTK idle CPU around 1–3% (and 0% when minimized to tray).
  - Drag, resize, and toggle desktop widgets: **CPU**, **GPU** (respects hybrid `D3cold` sleep), **Fans**, **System**, **Clock**, **Music** (MPRIS), **Audio** (PipeWire/PulseAudio sink & volume), and **Open apps**, plus **Clean background (`Z`)** and compact floating **Pill mode**.
- **Wayland / KDE Plasma 6 System Tray & Automation**
  - Dynamic tray tooltip with live temperatures and active profile, instant profile switching, 1-click clip saving, and optional autostart minimized.
  - Non-blocking tray shutdown with bounded exit teardown (`<= 1.6 s`) that cleanly stops background recording and restores safe `fan-auto` control when exiting from a custom curve.
  - **Automatic power saving on unplug** (AC/Battery switching) and **per-app automatic profiles** that apply your chosen preset when a game or app launches.
- **Passive Background Instant Replay (`30 s · 3 min · 5 min`)**
  - Powered by `gpu-screen-recorder`, keeps recent moments in memory without filling your disk.
  - Starts silently when enabled, yields during full screen recordings and resumes afterward, and provides 1-click **Save clip (`30 s` / `3 min` / `5 min`)** from the dock, Pill mode, and system tray.
- **Native Bilingual UI (`EN / ES`)**
  - Auto-detects your system locale (`LANG` / `LC_ALL`) with live switching in **Settings → General**, including the system tray menu.

---

## Installation

### Quick install (AppImage — all distros)

Installs the latest release to `$HOME/.local/bin/Klementine.AppImage`, extracts the icon, and adds a desktop launcher:

```bash
curl -fsSL https://raw.githubusercontent.com/giomarhuacho150/klementine/master/scripts/install.sh | bash
```

### Debian, Ubuntu & derivatives (`.deb`)

Download `Klementine_*_amd64.deb` from [GitHub Releases](https://github.com/giomarhuacho150/klementine/releases/latest) and install it (includes the Polkit helper and rules):

```bash
sudo apt install ./Klementine_*_amd64.deb
```

### Arch Linux, CachyOS & derivatives (AUR template)

The `klementine-bin` package is prepared in [`packaging/aur/PKGBUILD.template`](packaging/aur/PKGBUILD.template) (not yet published to the AUR). Until published, use the quick AppImage installer above or build locally from the template:

```bash
cp packaging/aur/PKGBUILD.template PKGBUILD
# Replace 'SKIP' in sha256sums_x86_64 with the release .deb SHA-256 (or run updpkgsums)
makepkg -si
```

### Manual AppImage

Download `Klementine_*_amd64.AppImage` from [GitHub Releases](https://github.com/giomarhuacho150/klementine/releases/latest):

```bash
chmod +x Klementine_*_amd64.AppImage
./Klementine_*_amd64.AppImage
```

---

## Thermal Safety

Hardware fan control on Linux laptops requires strict safeguards. Klementine enforces multiple independent safety layers:

1. **No zero-RPM traps:** Writes of `0,0` fan targets on `ANV15` / `nitro_v4` (`linuwu_sense`) are explicitly blocked in both the Rust arbiter and `klementine-helper`, and hardware minimum floors (e.g., `25%`) are enforced and shown in the UI.
2. **Safe `fan-auto` & hysteresis:** Returning to `Auto` routes through `klementine-helper fan-auto` using `coretemp` package readings with thermal hysteresis, avoiding `0,0` stalls and tracking active mode cleanly in `/run/klementine/fan_mode`.
3. **Hard emergency floors (`≥85 °C` / `≥92 °C`):** Enforced directly in the Rust arbiter regardless of custom curves or low manual speeds—forcing at least `85%` airflow at `≥85 °C` and immediate `100%` cooling (bypassing smoothing) at `≥92 °C`.
4. **Stall watchdog (`km-thermal-watchdog`) & bounded exit teardown:** If fans report `0 RPM` under load (`>78 °C` CPU or `>75 °C` active GPU), the watchdog forces safe fallback floors (`50%` / `75%`); exiting from a custom curve runs a bounded teardown (`<= 1.6 s`) that restores safe `fan-auto` control.

---

## Help Add Your Laptop

Want full fan, power profile, or battery charge-limit support for your laptop model?

1. Open **Settings → My device**.
2. Click **Help add my laptop**.
3. Klementine collects a **privacy-sanitized hardware report** (model name, kernel modules, `hwmon` / `platform_profile` / battery sysfs capabilities—zero personal files, usernames, or serial numbers).
4. Review the exact text in the built-in modal and press **Send** in 1 click (or **Copy text** to open a GitHub issue).

---

## Build from Source

Requires stable Rust, Node.js 20+, `pnpm`, and the [Tauri v2 Linux prerequisites](https://v2.tauri.app/start/prerequisites/).

```bash
pnpm install
pnpm tauri build
```

---

## Credits & License

- **Default wallpaper artwork:** **Red velvet bunny**
- **License:** [MIT](LICENSE)
