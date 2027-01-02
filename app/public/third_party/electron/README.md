# Electron desktop shell

The desktop installers are the same static app build in `dist/`, wrapped in an
Electron shell that serves it over the app:// protocol. The browser build
does not load any of this code; the desktop packages distribute it beside the
app.

## What is distributed

| Component | Version | License | Text |
| --- | --- | --- | --- |
| Electron | 45.8.3 | MIT | [LICENSE-electron.txt](LICENSE-electron.txt) |
| Chromium | 156.0.8078.159 | BSD-3-Clause | [LICENSE-chromium.txt](LICENSE-chromium.txt) |
| Node.js | 24.24.0 | MIT | [LICENSE-node.txt](LICENSE-node.txt) |
| esbuild (bundled into `dist-electron/main.js`) | 0.28.2 | MIT | [LICENSE-esbuild.txt](LICENSE-esbuild.txt) |

Electron bundles Chromium and Node.js into its binary. The Chromium and
Node.js versions above come from Electron 45.8.3's release metadata at
<https://releases.electronjs.org/releases.json>; the Electron and esbuild
versions match `app/package-lock.json`.

`electron-builder` prepares the installers at build time and is not shipped in
the package, so it is not listed here. The OpenCascade kernel, the Rust
solvers, the npm packages and the compiler runtimes listed in the other
directories in this folder ship in the desktop package exactly as they do in
the web build.

The app's own renderer needs no Node privileges: Electron runs it with context
isolation, the Chromium sandbox and no preload script or IPC.
