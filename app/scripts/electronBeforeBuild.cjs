// electron-builder beforeBuild hook. Returning false tells electron-builder
// that node_modules handling is done outside it: the renderer is the static
// dist/ build and the main process is bundled into dist-electron/main.js, so
// no package.json production dependency is loaded at runtime and none should
// be copied into app.asar.

module.exports = async function beforeBuild() {
  return false
}
