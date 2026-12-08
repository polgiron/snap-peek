# Snap Peek

Snappier screenshots for GNOME Shell.

![Floating thumbnail in the bottom-right corner](docs/thumbnail.webp)

![Quick area selection with Ctrl+Shift+4](docs/area-selection.webp)

- **Floating thumbnail** — after every screenshot (Print, Shift+Print, Alt+Print, or the quick area shortcut), a small thumbnail slides into the bottom-right corner.
  - **Drag** it into any app (chat, browser, file manager…) to drop the image.
  - **Click** to open it, **right-click** to dismiss it.
  - It hides itself after a few seconds; the timer pauses while you hover it.
  - It appears the instant you capture, even before GNOME has finished saving the PNG.
- **Quick area screenshot** — press **Ctrl+Shift+4** (configurable), drag a selection, and the screenshot is taken as soon as you release. No preset rectangle, no toolbar, no shutter button.
- **Quieter** — optionally hides GNOME's “Screenshot Captured” notification (on by default; screen recording notifications are kept).

Screenshots are still saved to `~/Pictures/Screenshots` and copied to the clipboard exactly as GNOME normally does.

## Requirements

GNOME Shell **51** (Wayland). The extension uses internal parts of GNOME Shell's screenshot UI, so each new GNOME version needs to be checked before it is added to `shell-version`.

`gjs` (always present with GNOME Shell) runs the bundled helper script.

## Install

From [extensions.gnome.org](https://extensions.gnome.org/) (once published), or from source:

```bash
git clone https://github.com/polgiron/snap-peek.git
cd snap-peek
make install
```

On Wayland, log out and back in once, then enable it:

```bash
gnome-extensions enable snap-peek@polgiron.github.io
```

Settings: `gnome-extensions prefs snap-peek@polgiron.github.io` (or the Extensions app).

## How it works

GNOME Shell can't start a drag-and-drop into applications from its own UI, so the thumbnail is split in two:

1. **The visible thumbnail is drawn by GNOME Shell** (`src/thumbnail.js`) from the captured image, the moment the screenshot is taken. All visuals and animations live here.
2. **A tiny, effectively invisible helper window** (`src/thumb.js`, a GJS/GTK 4 script started once per session) is placed exactly over the thumbnail as soon as the PNG file exists. It handles hover, clicks and drag-and-drop of the file, and reports those events to the extension over its stdout. It is kept out of Alt+Tab and the dock.

Two GNOME quirks worth knowing if you hack on this:

- GNOME writes the screenshot PNG but never closes the file, so the usual “file done” notification arrives seconds late. The extension instead watches the folder and checks for the PNG end marker (`IEND`).
- A Wayland window that draws nothing is never mapped, so the helper window paints at 1/255 opacity instead of fully transparent.

## Development

```bash
make pack       # builds dist/snap-peek@polgiron.github.io.shell-extension.zip
make install    # installs it for your user
make lint       # validates the GSettings schema
```

Logs: `journalctl --user -f -o cat /usr/bin/gnome-shell`.

Changes to the extension's shell code only load after logging out and back in (Wayland). Changes to `src/thumb.js` load when the helper restarts: `pkill -f snap-peek@polgiron.github.io/thumb.js`.

## License

GPL-2.0-or-later. See [LICENSE](LICENSE).
