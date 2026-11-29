const fs = require('node:fs');
const path = require('node:path');

const KEEP_LOCALES = new Set(['en-US.pak']);

function getDirSizeBytes(dirPath) {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += getDirSizeBytes(fullPath);
    } else if (entry.isFile()) {
      total += fs.statSync(fullPath).size;
    }
  }
  return total;
}

/**
 * electron-builder afterPack hook:
 * - Strips unused Chromium locale packs (keeps en-US.pak only) to save ~35-40 MB
 *   without affecting UI, WebGPU, offline AI models, or Windows compatibility.
 * - Verifies no duplicate ONNX WASM was left inside resources/app-web/assets.
 */
exports.default = async function pruneElectronBundle(context) {
  const appOutDir = context.appOutDir;
  let savedBytes = 0;

  // 1. Prune unused Chromium locale .pak files
  const localesDir = path.join(appOutDir, 'locales');
  if (fs.existsSync(localesDir)) {
    for (const file of fs.readdirSync(localesDir)) {
      if (!KEEP_LOCALES.has(file)) {
        const target = path.join(localesDir, file);
        const stat = fs.statSync(target);
        if (stat.isFile()) {
          savedBytes += stat.size;
          fs.unlinkSync(target);
        }
      }
    }
  }

  // 2. Safety check: remove any duplicate ort-wasm-*.wasm inside app-web/assets
  //    (Electron always loads ONNX WASM from resources/offline-models/imgly/)
  const webAssetsDir = path.join(appOutDir, 'resources', 'app-web', 'assets');
  if (fs.existsSync(webAssetsDir)) {
    for (const file of fs.readdirSync(webAssetsDir)) {
      if (file.startsWith('ort-wasm-') && file.endsWith('.wasm')) {
        const target = path.join(webAssetsDir, file);
        const stat = fs.statSync(target);
        if (stat.isFile()) {
          savedBytes += stat.size;
          fs.unlinkSync(target);
        }
      }
    }
  }

  const finalMb = (getDirSizeBytes(appOutDir) / (1024 * 1024)).toFixed(1);
  const savedMb = (savedBytes / (1024 * 1024)).toFixed(1);
  console.log(
    `[prune-electron-bundle] Stripped ${savedMb} MB of unused locales/duplicates. Unpacked app size: ${finalMb} MB`
  );
};
