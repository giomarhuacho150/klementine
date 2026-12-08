# Klementine

**v1.1.1** · Centro de control térmico, monitor de hardware y grabador de pantalla para Linux.

![Icono de Klementine](docs/assets/klementine-icon.png)

Klementine ofrece métricas en vivo de CPU, GPU, ventiladores, memoria, disco y batería en una aplicación de escritorio para Wayland y X11.

## Instalación en 1 paso

Copia este comando. Descarga la última versión AppImage, la instala en `$HOME/.local/bin/Klementine.AppImage`, extrae su icono y crea el acceso en el menú de aplicaciones:

```bash
curl -fsSL https://raw.githubusercontent.com/giomarhuacho150/klementine/master/scripts/install.sh | bash
```

**Ubuntu, Debian y Linux Mint:** descarga el paquete `.deb` desde [GitHub Releases](https://github.com/giomarhuacho150/klementine/releases/latest) y ábrelo con el instalador de paquetes del sistema.

Las funciones opcionales de hardware (`linuwu_sense`, helper Polkit y grabador GPU) se activan desde **Ajustes → Componentes**. También puedes instalarlas manualmente si lo prefieres.

## Capturas

![Portada de Klementine](docs/screenshots/portada.png)

[Ventiladores](docs/screenshots/ventiladores.png) · [CPU](docs/screenshots/cpu.png) · [GPU](docs/screenshots/gpu.png) · [Consejos](docs/screenshots/diagnostico.png)

## Licencia

[MIT](LICENSE).
