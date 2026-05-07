# Icons required for build

Place these files here before running `npm run build`:

- `icon.png` — 256×256 PNG (used for Linux AppImage + deb)
- `icon.ico` — Windows ICO with 16/32/48/256px sizes (used for Windows NSIS installer)

If you only have a PNG, convert to ICO with:
  https://convertico.com  or  `magick icon.png -resize 256x256 icon.ico`

If no icons are provided, electron-builder will use its default Electron icon.
