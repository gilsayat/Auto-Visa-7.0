import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const OUT_DIR = path.join(ROOT_DIR, 'src-tauri', 'web-dist');

const EXCLUDED_EXACT = new Set([
  'sw.js',
  'manifest.webmanifest',
  'apple-touch-icon.png',
]);

function isExcludedDesktopWebAsset(relPosixPath) {
  if (EXCLUDED_EXACT.has(relPosixPath)) return true;
  if (/^workbox-.*\.js$/i.test(relPosixPath)) return true;
  if (/^pwa-.*\.png$/i.test(relPosixPath)) return true;
  if (relPosixPath.startsWith('assets/aistudio/')) return true;
  if (/^assets\/ort-wasm-.*\.wasm$/i.test(relPosixPath)) return true;
  return false;
}

function copyFilteredDir(srcDir, dstDir, relPrefix = '') {
  let keptBytes = 0;
  let skippedBytes = 0;

  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;

    if (entry.isDirectory()) {
      if (relPosix === 'assets/aistudio') {
        skippedBytes += getDirSize(srcPath);
        continue;
      }
      const sub = copyFilteredDir(srcPath, dstPath, relPosix);
      keptBytes += sub.keptBytes;
      skippedBytes += sub.skippedBytes;
    } else if (entry.isFile()) {
      const size = fs.statSync(srcPath).size;
      if (isExcludedDesktopWebAsset(relPosix)) {
        skippedBytes += size;
        continue;
      }
      fs.copyFileSync(srcPath, dstPath);
      keptBytes += size;
    }
  }

  return { keptBytes, skippedBytes };
}

function getDirSize(dirPath) {
  let total = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += getDirSize(full);
    } else if (entry.isFile()) {
      total += fs.statSync(full).size;
    }
  }
  return total;
}

if (!fs.existsSync(DIST_DIR)) {
  console.error(`Build directory not found at ${DIST_DIR}. Run "npm run build" first.`);
  process.exit(1);
}

fs.rmSync(OUT_DIR, { recursive: true, force: true });
const { keptBytes, skippedBytes } = copyFilteredDir(DIST_DIR, OUT_DIR);
console.log(
  `[prepare-tauri-dist] Prepared src-tauri/web-dist (${(keptBytes / (1024 * 1024)).toFixed(2)} MB kept, ${(skippedBytes / (1024 * 1024)).toFixed(2)} MB dead weight stripped)`
);
