<div align="center">

<img src="docs/assets/klementine-icon.png" alt="Klementine" width="108" height="108" />

# Klementine

**Centro de control nativo, ligero y térmicamente seguro para Linux**

<sub>v1.3.5 · Portátiles y sobremesa · Wayland y X11 · Rust + Tauri 2 · Licencia MIT</sub>

<p>
  <a href="README.md">English</a> · <strong>Español</strong>
</p>

<p>
  <a href="https://github.com/giomarhuacho150/klementine/releases/latest"><strong>Última versión</strong></a> ·
  <a href="#características"><strong>Características</strong></a> ·
  <a href="#instalación"><strong>Instalación</strong></a> ·
  <a href="#seguridad-térmica"><strong>Seguridad térmica</strong></a> ·
  <a href="#ayuda-a-añadir-tu-portátil"><strong>Soporte de portátiles</strong></a>
</p>

</div>

---

<p align="center">
  <img src="docs/preview.png" alt="Vista previa de escritorio de Klementine" width="900" />
</p>

<p align="center">
  <img src="docs/fans-curve.png" alt="Editor de curva térmica de Klementine" width="900" />
</p>

Klementine es un centro de control de hardware y escritorio para Linux rápido y silencioso, construido con **Rust**, **Tauri 2** y **React**. Desarrollado originalmente en el Acer Nitro V15 y ampliado para portátiles y ordenadores de sobremesa Linux, reúne control térmico seguro, perfiles de energía, telemetría en vivo, controles de música/audio y repetición instantánea en segundo plano sobre tu propio fondo de pantalla, manteniendo un **0% de CPU en reposo desde la bandeja del sistema**.

## Características

- **Motor unificado de curvas térmicas**
  - El árbitro en Rust actúa como única fuente de verdad para `Auto`, `Curva`, `Manual` y `Max Fan`, con editor interactivo de curva térmica y prueba rápida segura de 10 segundos.
  - Comportamiento térmico predecible: suavizado de 7 s, histéresis descendente de 5 °C, banda muerta del 5%, respuesta inmediata ante cambios explícitos del usuario y visualización transparente del mínimo de hardware (por ejemplo, `25%` en EC `nitro_v4` / `ANV15`).
- **Modo `Auto` fiable y caché EC de bajo consumo**
  - Restauración segura mediante `klementine-helper fan-auto` en `nitro_v4` (`linuwu_sense`) sin bloqueos por escritura `0,0`.
  - Lecturas cacheadas de EC/sysfs (caché *write-through* de `5 s`, caché de capacidades con `OnceLock` y estado en tmpfs `/run/klementine/fan_mode`) para evitar sondeos innecesarios al EC y prevenir tics de audio.
- **Compatibilidad universal de hardware Linux**
  - Detecta automáticamente portátiles y sobremesa: `linuwu_sense` (Acer Predator/Nitro), `asusctl` (ASUS ROG/TUF), `thinkpad_acpi` (ThinkPad), `dell-smm-hwmon` (Dell), controladores PWM genéricos `hwmon`, límites de CPU Intel/AMD y límite de carga de batería al 80% del kernel.
  - Las escrituras privilegiadas pasan por un asistente mínimo auditado mediante Polkit (`klementine-helper`): la interfaz nunca se ejecuta como `root`.
- **Interfaz Liquid Glass estática (0% CPU en bandeja)**
  - Lienzo de fondo de pantalla local de borde a borde con tarjetas adaptativas en estilo cristal, ahumado o mate, **sin `backdrop-filter: blur` en vivo** y **sin animaciones infinitas a 60 FPS**, manteniendo el consumo en reposo de WebKitGTK en torno al 1–3% (y 0% en la bandeja).
  - Widgets arrastrables y escalables: **CPU**, **GPU** (respeta el reposo profundo `D3cold` en gráficas híbridas), **Ventiladores**, **Sistema**, **Reloj**, **Música** (MPRIS), **Audio** (salida y volumen PipeWire/PulseAudio) y **Apps abiertas**, además de **Fondo limpio (`Z`)** y **Modo Píldora** flotante compacto.
- **Bandeja para Wayland / KDE Plasma 6 y automatizaciones**
  - Información al vuelo en la bandeja con temperaturas y perfil activo, cambio rápido de perfil, guardado de clip en 1 clic e inicio minimizado opcional.
  - Cierre no bloqueante desde la bandeja con desmontaje acotado (`<= 1.6 s`) que detiene limpiamente la grabación en segundo plano y restaura el control seguro `fan-auto` al salir desde una curva personalizada.
  - **Ahorro automático al desconectar el cargador** (CA/Batería) y **perfiles automáticos por aplicación** al abrir tus juegos o programas.
- **Repetición instantánea pasiva en segundo plano (`30 s · 3 min · 5 min`)**
  - Impulsada por `gpu-screen-recorder`, mantiene los últimos momentos en memoria sin llenar el disco.
  - Arranca en silencio cuando está activada, cede durante grabaciones completas y se reanuda al terminar, con un botón de 1 clic **Guardar clip (`30 s` / `3 min` / `5 min`)** en la barra inferior, el Modo Píldora y la bandeja del sistema.
- **Interfaz bilingüe nativa (`ES / EN`)**
  - Detección automática del idioma del sistema (`LANG` / `LC_ALL`) y cambio en vivo desde **Ajustes → General**, incluyendo el menú de la bandeja del sistema.

---

## Instalación

### Instalación rápida en 1 paso (AppImage — todas las distros)

Instala la última versión en `$HOME/.local/bin/Klementine.AppImage`, extrae el icono y crea el acceso directo en el menú de aplicaciones:

```bash
curl -fsSL https://raw.githubusercontent.com/giomarhuacho150/klementine/master/scripts/install.sh | bash
```

### Debian, Ubuntu y derivados (`.deb`)

Descarga `Klementine_*_amd64.deb` desde [GitHub Releases](https://github.com/giomarhuacho150/klementine/releases/latest) e instálalo (incluye el asistente y las reglas Polkit):

```bash
sudo apt install ./Klementine_*_amd64.deb
```

### Arch Linux, CachyOS y derivados (plantilla AUR)

El paquete `klementine-bin` está preparado en [`packaging/aur/PKGBUILD.template`](packaging/aur/PKGBUILD.template) (aún no publicado en AUR). Mientras se publica, usa el instalador rápido de AppImage o compila el paquete localmente desde la plantilla:

```bash
cp packaging/aur/PKGBUILD.template PKGBUILD
# Sustituye 'SKIP' en sha256sums_x86_64 por el SHA-256 del .deb de la release (o ejecuta updpkgsums)
makepkg -si
```

### AppImage manual

Descarga `Klementine_*_amd64.AppImage` desde [GitHub Releases](https://github.com/giomarhuacho150/klementine/releases/latest):

```bash
chmod +x Klementine_*_amd64.AppImage
./Klementine_*_amd64.AppImage
```

---

## Seguridad térmica

El control de ventiladores en portátiles Linux exige protecciones estrictas. Klementine aplica varias capas independientes de seguridad:

1. **Sin bloqueos a 0 RPM:** Las escrituras de objetivos `0,0` en `ANV15` / `nitro_v4` (`linuwu_sense`) están bloqueadas explícitamente tanto en el árbitro Rust como en `klementine-helper`, y los mínimos de hardware (por ejemplo, `25%`) se aplican y muestran en la interfaz.
2. **`fan-auto` seguro e histéresis:** Volver a `Auto` pasa por `klementine-helper fan-auto` usando lecturas del paquete `coretemp` con histéresis térmica, evitando paradas en `0,0` y registrando el estado activo en `/run/klementine/fan_mode`.
3. **Pisos de emergencia rígidos (`≥85 °C` / `≥92 °C`):** Aplicados directamente en el árbitro Rust sin importar la curva o velocidad manual: impone al menos `85%` de ventilación a `≥85 °C` y `100%` inmediato (omitiendo el suavizado) a `≥92 °C`.
4. **Vigilante ante paradas (`km-thermal-watchdog`) y salida acotada:** Si los ventiladores marcan `0 RPM` bajo carga (`>78 °C` en CPU o `>75 °C` en GPU activa), el vigilante aplica pisos seguros (`50%` / `75%`); al salir desde una curva personalizada, el desmontaje acotado (`<= 1.6 s`) restaura el control seguro `fan-auto`.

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
