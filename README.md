<div align="center">

<img src="docs/assets/klementine-icon.png" alt="Klementine" width="108" height="108" />

# Klementine

**Lightweight native hardware, thermal & desktop control center for Linux**

<sub>v1.3.5 · Laptops & Desktops · Wayland & X11 · Rust + Tauri 2 · MIT License</sub>

<p>
  <strong>English</strong> · <a href="README.es.md">Español</a>
</p>

<p>
  <a href="https://github.com/giomarhuacho150/klementine/releases/latest"><strong>Download v1.3.0</strong></a> ·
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

Klementine is a fast, quiet, zero-bloat Linux desktop control center built with **Rust**, **Tauri 2**, and **React**. Born on the Acer Nitro V15 and expanding universally across Linux laptops and desktops, it puts thermal-safe fan control, power profiles, live telemetry, media & audio controls, and passive background instant replay on top of your own wallpaper—while idling at **0% CPU in the system tray**.

## Features

- **Thermal-Safe Fan Engine & Custom Curves**
  - Direct `Auto`, `Curve`, `Manual`, and `Max Fan` control with a smooth interactive curve editor and safe 10-second live speed preview.
  - Built-in thermal safety guarantees: `fan-auto` with `coretemp` hysteresis, hardware `0,0` stall protection on `ANV15` / `nitro_v4`, `km-thermal-watchdog`, and automatic emergency fan floors (`≥85 °C` / `≥92 °C`) enforced in the backend and helper.
- **Universal Linux Hardware Backends**
  - Auto-detects and adapts cleanly to laptops and desktops: `linuwu_sense` (Acer Predator/Nitro), `asusctl` (ASUS ROG/TUF), `thinkpad_acpi` (ThinkPad), `dell-smm-hwmon` (Dell), generic `hwmon` PWM controllers, Intel/AMD CPU limits, and kernel 80% battery charge thresholds.
  - Privileged writes go through a minimal audited Polkit helper (`klementine-helper`)—the UI never runs as `root`.
- **0%-Idle-CPU Static Liquid Glass UI**
  - Edge-to-edge local wallpaper canvas with adaptive smoked/crystal/matte cards, **zero live CSS `backdrop-filter: blur`** and **zero infinite 60 FPS animations**, keeping WebKitGTK idle CPU under 1–3% (and 0% when minimized to tray).
  - Drag, resize, and toggle desktop widgets: **CPU**, **GPU** (respects hybrid `D3cold` sleep), **Fans**, **System**, **Clock**, **Music** (MPRIS), **Audio** (PipeWire/PulseAudio sink & volume), and **Open apps**.
  - **Clean background (`Z`)** mode and compact floating **Pill mode**.
- **Smart System Tray & Automation**
  - Dynamic tray tooltip with live temperatures and active profile, instant profile switching, 1-click clip saving, and optional autostart minimized.
  - **Automatic power saving on unplug** (AC/Battery switching) and **per-app automatic profiles** that apply your chosen preset when a game or app launches.
- **Passive Background Instant Replay (`30 s · 3 min · 5 min`)**
  - Powered by `gpu-screen-recorder`, keeps recent moments in memory without filling your disk.
  - Starts silently when enabled, automatically yields during full screen recordings and resumes afterward, and exposes a clean 1-click **Save clip (`30 s` / `3 min` / `5 min`)** button from the dock, Pill mode, and system tray.
- **Native Bilingual UI (`EN / ES`)**
  - Auto-detects your system locale (`LANG` / `LC_ALL`) with instant live switching in **Settings → General**, including the system tray menu.

---

## Installation

### Quick install (AppImage — all distros)

Installs the latest release to `$HOME/.local/bin/Klementine.AppImage`, extracts the icon, and adds a desktop launcher:

```bash
curl -fsSL https://raw.githubusercontent.com/giomarhuacho150/klementine/master/scripts/install.sh | bash
```

### Debian, Ubuntu & derivatives (`.deb`)

Download `Klementine_1.3.0_amd64.deb` from [GitHub Releases](https://github.com/giomarhuacho150/klementine/releases/latest) and install it (includes the Polkit helper and rules):

```bash
sudo apt install ./Klementine_1.3.0_amd64.deb
```

### Arch Linux, CachyOS & derivatives (AUR)

Once published to the AUR, install with your favorite helper:

```bash
paru -S klementine-bin
# or
yay -S klementine-bin
```

> Packaging maintainers can use [`packaging/aur/PKGBUILD.template`](packaging/aur/PKGBUILD.template) to generate the `klementine-bin` PKGBUILD for each release.

### Manual AppImage

Download `Klementine_1.3.0_amd64.AppImage` from [GitHub Releases](https://github.com/giomarhuacho150/klementine/releases/latest):

```bash
chmod +x Klementine_1.3.0_amd64.AppImage
./Klementine_1.3.0_amd64.AppImage
```

---

## Thermal Safety

Hardware fan control on Linux laptops is serious business. Klementine enforces multiple independent safety layers:

1. **No zero-RPM traps:** Commands that write `0,0` fan targets on `ANV15` / `nitro_v4` (`linuwu_sense`) are explicitly blocked in both the Rust arbiter and `klementine-helper`.
2. **Hysteresis-driven `fan-auto`:** Uses real `coretemp` package readings with thermal hysteresis to avoid oscillation.
3. **Hard emergency floors:** If CPU temperature reaches `≥85 °C` or `≥92 °C`, Klementine automatically overrides custom or low manual speeds with safe minimum airflow floors.
4. **Watchdog fail-safe (`km-thermal-watchdog`):** If the UI crashes or exits unexpectedly while a manual/curve override is active, hardware fan control automatically returns to safe thermal management.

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
