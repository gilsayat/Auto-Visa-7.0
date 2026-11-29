import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MEDIAPIPE_MODEL_PATH,
  DEFAULT_MEDIAPIPE_WASM_BASE,
  extractRequiredImglyChunks,
  resolveAiAssetPaths,
  type ElectronDesktopBridge,
  type ImglyResourceMap,
} from './runtimeAssets';

test('resolveAiAssetPaths returns web CDN paths when not running in Electron', () => {
  const paths = resolveAiAssetPaths(null);
  assert.equal(paths.isBundledOffline, false);
  assert.equal(paths.imglyPublicPath, undefined);
  assert.equal(paths.mediapipeWasmBase, DEFAULT_MEDIAPIPE_WASM_BASE);
  assert.equal(paths.mediapipeModelPath, DEFAULT_MEDIAPIPE_MODEL_PATH);
});

test('resolveAiAssetPaths returns local app:// bundled paths inside Electron .exe', () => {
  const mockBridge: ElectronDesktopBridge = {
    isElectron: true,
    modelsBaseUrl: 'app://local/models',
    appVersion: '1.0.0',
    openPortraitDialog: async () => ({ cancelled: true }),
    savePrintDialog: async () => ({ cancelled: true }),
    openInExplorer: async () => true,
  };

  const paths = resolveAiAssetPaths(mockBridge);
  assert.equal(paths.isBundledOffline, true);
  assert.equal(paths.imglyPublicPath, 'app://local/models/imgly/');
  assert.equal(paths.mediapipeWasmBase, 'app://local/models/mediapipe/wasm');
  assert.equal(paths.mediapipeModelPath, 'app://local/models/mediapipe/face_landmarker.task');
});

test('extractRequiredImglyChunks parses exact chunk names and expected sizes', () => {
  const manifest: ImglyResourceMap = {
    '/models/isnet_fp16': {
      size: 600,
      chunks: [
        { name: 'hash_a', offsets: [0, 400] },
        { name: 'hash_b', offsets: [400, 600] },
      ],
    },
    '/onnxruntime-web/ort-wasm-simd-threaded.wasm': {
      size: 250,
      chunks: [{ name: 'hash_wasm', offsets: [0, 250] }],
    },
  };

  const chunks = extractRequiredImglyChunks(manifest, [
    '/models/isnet_fp16',
    '/onnxruntime-web/ort-wasm-simd-threaded.wasm',
  ]);

  assert.equal(chunks.length, 3);
  assert.deepEqual(
    chunks.map((c) => [c.name, c.expectedBytes]),
    [
      ['hash_a', 400],
      ['hash_b', 200],
      ['hash_wasm', 250],
    ]
  );
});

test('extractRequiredImglyChunks throws if a required resource key is missing', () => {
  assert.throws(
    () => extractRequiredImglyChunks({}, ['/models/isnet_fp16']),
    /Missing required resource entry/
  );
});

test('selectRequiredMediaPipeWasmFiles keeps only SIMD runtime files and drops unused duplicates', async () => {
  const { selectRequiredMediaPipeWasmFiles } = await import('./runtimeAssets');
  const selected = selectRequiredMediaPipeWasmFiles([
    'vision_wasm_internal.js',
    'vision_wasm_internal.wasm',
    'vision_wasm_module_internal.js',
    'vision_wasm_module_internal.wasm',
    'vision_wasm_nosimd_internal.js',
    'vision_wasm_nosimd_internal.wasm',
  ]);
  assert.deepEqual(selected, ['vision_wasm_internal.js', 'vision_wasm_internal.wasm']);
  assert.throws(
    () => selectRequiredMediaPipeWasmFiles(['vision_wasm_internal.js']),
    /Missing required MediaPipe WASM file/
  );
});

