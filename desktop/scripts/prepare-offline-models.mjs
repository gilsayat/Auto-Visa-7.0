import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DESKTOP_DIR = path.resolve(__dirname, '..');
const ROOT_DIR = path.resolve(__dirname, '../..');

function resolveOutDir() {
  const outIdx = process.argv.indexOf('--out');
  if (outIdx !== -1 && process.argv[outIdx + 1]) {
    return path.resolve(process.cwd(), process.argv[outIdx + 1]);
  }
  return path.join(DESKTOP_DIR, 'offline-models');
}

const OUT_DIR = resolveOutDir();
const IMGLY_OUT = path.join(OUT_DIR, 'imgly');
const MEDIAPIPE_OUT = path.join(OUT_DIR, 'mediapipe');
const MEDIAPIPE_WASM_OUT = path.join(MEDIAPIPE_OUT, 'wasm');

const IMGLY_BASE_URL = 'https://staticimgly.com/@imgly/background-removal-data/1.7.0/dist/';
const MEDIAPIPE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

const REQUIRED_IMGLY_KEYS = [
  '/models/isnet_fp16',
  '/onnxruntime-web/ort-wasm-simd-threaded.jsep.wasm',
  '/onnxruntime-web/ort-wasm-simd-threaded.wasm',
  '/onnxruntime-web/ort-wasm-simd-threaded.jsep.mjs',
  '/onnxruntime-web/ort-wasm-simd-threaded.mjs',
];

async function fetchWithRetry(url, attempts = 3) {
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      return res;
    } catch (err) {
      lastErr = err;
      console.warn(`Attempt ${i}/${attempts} failed for ${url}: ${err.message}`);
      if (i < attempts) {
        await new Promise((r) => setTimeout(r, 1500 * i));
      }
    }
  }
  throw lastErr;
}

async function downloadFile(url, destPath, expectedBytes) {
  if (fs.existsSync(destPath)) {
    const stat = fs.statSync(destPath);
    if (!expectedBytes || stat.size === expectedBytes) {
      return stat.size;
    }
  }

  const res = await fetchWithRetry(url);
  const buf = Buffer.from(await res.arrayBuffer());
  if (expectedBytes && buf.byteLength !== expectedBytes) {
    throw new Error(
      `Size mismatch for ${url}: expected ${expectedBytes} bytes, got ${buf.byteLength}`
    );
  }
  await fs.promises.writeFile(destPath, buf);
  return buf.byteLength;
}

async function prepareImglyModels() {
  fs.mkdirSync(IMGLY_OUT, { recursive: true });

  console.log(`Fetching @imgly/background-removal manifest from ${IMGLY_BASE_URL}resources.json ...`);
  const manifestRes = await fetchWithRetry(`${IMGLY_BASE_URL}resources.json`);
  const resourceMap = await manifestRes.json();

  const bundledManifest = {};
  const chunksToFetch = [];
  const seen = new Set();

  for (const key of REQUIRED_IMGLY_KEYS) {
    const entry = resourceMap[key];
    if (!entry || !Array.isArray(entry.chunks)) {
      throw new Error(`Missing required resource entry in resources.json: ${key}`);
    }
    bundledManifest[key] = entry;
    for (const chunk of entry.chunks) {
      if (seen.has(chunk.name)) continue;
      seen.add(chunk.name);
      chunksToFetch.push({
        name: chunk.name,
        expectedBytes: chunk.offsets[1] - chunk.offsets[0],
      });
    }
  }

  await fs.promises.writeFile(
    path.join(IMGLY_OUT, 'resources.json'),
    JSON.stringify(bundledManifest, null, 2),
    'utf8'
  );

  let totalBytes = 0;
  // Download chunks in small parallel batches for fast, reliable CI runs
  const concurrency = 4;
  for (let i = 0; i < chunksToFetch.length; i += concurrency) {
    const batch = chunksToFetch.slice(i, i + concurrency);
    const sizes = await Promise.all(
      batch.map((chunk) =>
        downloadFile(
          `${IMGLY_BASE_URL}${chunk.name}`,
          path.join(IMGLY_OUT, chunk.name),
          chunk.expectedBytes
        )
      )
    );
    totalBytes += sizes.reduce((acc, s) => acc + s, 0);
    console.log(
      `Downloaded ${Math.min(i + concurrency, chunksToFetch.length)}/${chunksToFetch.length} Vision Transformer & ORT chunks`
    );
  }

  return totalBytes;
}

const REQUIRED_MEDIAPIPE_WASM_FILES = [
  'vision_wasm_internal.js',
  'vision_wasm_internal.wasm',
];

async function prepareMediaPipeModels() {
  fs.mkdirSync(MEDIAPIPE_WASM_OUT, { recursive: true });

  const localWasmDir = path.join(ROOT_DIR, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
  if (!fs.existsSync(localWasmDir)) {
    throw new Error(
      `MediaPipe WASM directory not found at ${localWasmDir}. Run npm install in the project root first.`
    );
  }

  // Remove any stale unused WASM variants (e.g. *_nosimd_* or *_module_*) from previous runs
  const requiredSet = new Set(REQUIRED_MEDIAPIPE_WASM_FILES);
  for (const existing of fs.readdirSync(MEDIAPIPE_WASM_OUT)) {
    if (!requiredSet.has(existing)) {
      fs.rmSync(path.join(MEDIAPIPE_WASM_OUT, existing), { recursive: true, force: true });
    }
  }

  let totalBytes = 0;
  for (const fileName of REQUIRED_MEDIAPIPE_WASM_FILES) {
    const src = path.join(localWasmDir, fileName);
    const dst = path.join(MEDIAPIPE_WASM_OUT, fileName);
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) {
      throw new Error(`Required MediaPipe WASM file missing: ${src}`);
    }
    fs.copyFileSync(src, dst);
    totalBytes += fs.statSync(dst).size;
  }

  console.log('Downloading MediaPipe FaceLandmarker float16 model...');
  const modelDest = path.join(MEDIAPIPE_OUT, 'face_landmarker.task');
  const modelSize = await downloadFile(MEDIAPIPE_MODEL_URL, modelDest);
  if (modelSize < 1_000_000) {
    throw new Error(`Unexpectedly small face_landmarker.task (${modelSize} bytes)`);
  }
  totalBytes += modelSize;

  return totalBytes;
}

async function main() {
  console.log('=== Preparing 100% Offline AI Model Bundle for Windows .exe ===');
  const imglyBytes = await prepareImglyModels();
  const mediapipeBytes = await prepareMediaPipeModels();
  const totalMb = ((imglyBytes + mediapipeBytes) / (1024 * 1024)).toFixed(1);
  console.log(`Offline model bundle ready at ${OUT_DIR} (${totalMb} MB total)`);
}

main().catch((err) => {
  console.error('Failed to prepare offline models:', err);
  process.exit(1);
});
