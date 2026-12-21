<div align="center">

<img src="docs/assets/klementine-icon.png" alt="Klementine" width="108" height="108" />

# Klementine

**Centro de control nativo, ligero y térmicamente seguro para Linux**

<sub>v1.3.0 · Portátiles y sobremesa · Wayland y X11 · Rust + Tauri 2 · Licencia MIT</sub>

<p>
  <a href="README.md">English</a> · <strong>Español</strong>
</p>

<p>
  <a href="https://github.com/giomarhuacho150/klementine/releases/latest"><strong>Descargar v1.3.0</strong></a> ·
  <a href="#características"><strong>Características</strong></a> ·
  <a href="#instalación"><strong>Instalación</strong></a> ·
  <a href="#seguridad-térmica"><strong>Seguridad térmica</strong></a> ·
  <a href="#ayuda-a-añadir-tu-portátil"><strong>Soporte de portátiles</strong></a>
</p>

</div>

---
<p align="center">
  <img src="docs/preview.png" alt="Klementine desktop preview" width="900" />
</p>

<p align="center">
  <img src="docs/fans-curve.png" alt="Editor de curva térmica de Klementine" width="900" />
</p>

Klementine es un centro de control de hardware y escritorio para Linux rápido, silencioso y sin sobrecarga, construido con **Rust**, **Tauri 2** y **React**. Nacido en el Acer Nitro V15 y diseñado para adaptarse de forma universal a portátiles y ordenadores de sobremesa Linux, reúne control térmico seguro, perfiles de energía, telemetría en vivo, controles de música/audio y repetición instantánea en segundo plano sobre tu propio fondo de pantalla, manteniendo un **0% de CPU en reposo desde la bandeja del sistema**.

## Características

- **Motor térmico seguro y curvas personalizadas**
  - Control directo en modos `Auto`, `Curva`, `Manual` y `Max Fan`, con editor interactivo de curva térmica y prueba rápida segura de 10 segundos.
  - Garantías térmicas integradas: `fan-auto` con histéresis basada en `coretemp`, bloqueo de `0,0` en `ANV15` / `nitro_v4`, `km-thermal-watchdog` y pisos automáticos de emergencia (`≥85 °C` / `≥92 °C`) aplicados en el backend y el asistente.
- **Compatibilidad universal de hardware Linux**
  - Detecta y se adapta automáticamente a portátiles y sobremesa: `linuwu_sense` (Acer Predator/Nitro), `asusctl` (ASUS ROG/TUF), `thinkpad_acpi` (ThinkPad), `dell-smm-hwmon` (Dell), controladores PWM genéricos `hwmon`, límites de CPU Intel/AMD y límite de carga de batería al 80% del kernel.
  - Las escrituras privilegiadas pasan por un asistente mínimo auditado mediante Polkit (`klementine-helper`): la interfaz nunca se ejecuta como `root`.
- **Interfaz Liquid Glass estática con 0% de CPU en reposo**
  - Lienzo de fondo de pantalla local de borde a borde con tarjetas adaptativas en estilo cristal, ahumado o mate, **sin `backdrop-filter: blur` en vivo** y **sin animaciones infinitas a 60 FPS**, manteniendo el consumo en reposo de WebKitGTK por debajo del 1–3% (y 0% en la bandeja).
  - Widgets arrastrables y escalables: **CPU**, **GPU** (respeta el reposo profundo `D3cold` en gráficas híbridas), **Ventiladores**, **Sistema**, **Reloj**, **Música** (MPRIS), **Audio** (salida y volumen PipeWire/PulseAudio) y **Apps abiertas**.
  - Modo **Fondo limpio (`Z`)** y **Modo Píldora** flotante compacto.
- **Bandeja inteligente y automatizaciones**
  - Información al vuelo en la bandeja con temperaturas y perfil activo, cambio rápido de perfil, guardado de clip en 1 clic e inicio minimizado opcional.
  - **Ahorro automático al desconectar el cargador** (CA/Batería) y **perfiles automáticos por aplicación** al abrir tus juegos o programas.
- **Repetición instantánea pasiva en segundo plano (`30 s · 3 min · 5 min`)**
  - Impulsada por `gpu-screen-recorder`, mantiene los últimos momentos en memoria sin llenar el disco.
  - Arranca en silencio al iniciar la app si está activada, cede automáticamente al iniciar una grabación completa y se reanuda al terminar, ofreciendo un botón directo **Guardar clip (`30 s` / `3 min` / `5 min`)** en la barra inferior, el Modo Píldora y la bandeja del sistema.
- **Interfaz bilingüe nativa (`ES / EN`)**
  - Detección automática del idioma del sistema (`LANG` / `LC_ALL`) y cambio en tiempo real desde **Ajustes → General**, incluyendo el menú de la bandeja del sistema.

---

## Instalación

### Instalación rápida en 1 paso (AppImage — todas las distros)

Instala la última versión en `$HOME/.local/bin/Klementine.AppImage`, extrae el icono y crea el acceso directo en el menú de aplicaciones:

```bash
curl -fsSL https://raw.githubusercontent.com/giomarhuacho150/klementine/master/scripts/install.sh | bash
```

### Debian, Ubuntu y derivados (`.deb`)

Descarga `Klementine_1.3.0_amd64.deb` desde [GitHub Releases](https://github.com/giomarhuacho150/klementine/releases/latest) e instálalo (incluye el asistente y las reglas Polkit):

```bash
sudo apt install ./Klementine_1.3.0_amd64.deb
```

### Arch Linux, CachyOS y derivados (AUR)

Una vez publicado en AUR, instálalo con tu asistente habitual:

```bash
paru -S klementine-bin
# o
yay -S klementine-bin
```

> Los mantenedores del paquete pueden usar [`packaging/aur/PKGBUILD.template`](packaging/aur/PKGBUILD.template) para generar el `PKGBUILD` de `klementine-bin` en cada versión.

### AppImage manual

Descarga `Klementine_1.3.0_amd64.AppImage` desde [GitHub Releases](https://github.com/giomarhuacho150/klementine/releases/latest):

```bash
chmod +x Klementine_1.3.0_amd64.AppImage
./Klementine_1.3.0_amd64.AppImage
```

---

## Seguridad térmica

El control de ventiladores en portátiles Linux exige protecciones estrictas. Klementine aplica varias capas independientes de seguridad:

1. **Sin bloqueos a 0 RPM:** Las órdenes que intentan escribir `0,0` en `ANV15` / `nitro_v4` (`linuwu_sense`) están bloqueadas explícitamente tanto en el árbitro Rust como en `klementine-helper`.
2. **`fan-auto` con histéresis:** Usa lecturas reales del paquete `coretemp` con histéresis térmica para evitar oscilaciones.
3. **Pisos de emergencia rígidos:** Si la CPU alcanza `≥85 °C` o `≥92 °C`, Klementine anula automáticamente cualquier velocidad baja manual o curva para garantizar un flujo mínimo seguro.
4. **Vigilante de respaldo (`km-thermal-watchdog`):** Si la interfaz se cierra inesperadamente con un ajuste manual o curva activa, el control de ventiladores vuelve automáticamente a un estado térmico seguro.

---

## Ayuda a añadir tu portátil

¿Quieres soporte completo de ventiladores, perfiles de energía o límite de carga al 80% para tu modelo?

1. Abre **Ajustes → Mi equipo**.
2. Pulsa **Ayuda a añadir mi portátil**.
3. Klementine genera un **informe de hardware saneado** (modelo, módulos del kernel y capacidades `hwmon` / `platform_profile` / batería, sin archivos personales, usuarios ni números de serie).
4. Revisa el texto exacto en la ventana integrada y pulsa **Enviar** en 1 clic (o **Copiar texto** si prefieres abrir un issue en GitHub).

---

## Compilar desde el código fuente

Requisitos: Rust estable, Node.js 20+, `pnpm` y los [requisitos previos de Tauri v2 para Linux](https://v2.tauri.app/start/prerequisites/).

```bash
pnpm install
pnpm tauri build
```

---

## Créditos y licencia

- **Ilustración del fondo predeterminado:** **Red velvet bunny**
- **Licencia:** [MIT](LICENSE)
