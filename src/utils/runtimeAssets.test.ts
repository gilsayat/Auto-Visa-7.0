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

test('createTauriDesktopBridge routes models to http://models.localhost and round-trips binary IPC safely', async () => {
  const { base64ToBytes, bytesToBase64, createTauriDesktopBridge, resolveAiAssetPaths } =
    await import('./runtimeAssets');

  // Verify chunked Base64 round-trip on payload > 32 KB (exceeds single chunk boundary)
  const sample = new Uint8Array(70_000);
  for (let i = 0; i < sample.length; i++) {
    sample[i] = (i * 31) & 0xff;
  }
  const decoded = base64ToBytes(bytesToBase64(sample));
  assert.equal(decoded.length, sample.length);
  assert.equal(decoded[0], sample[0]);
  assert.equal(decoded[69_999], sample[69_999]);

  const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  const mockInvoke = async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
    calls.push({ cmd, args });
    if (cmd === 'open_portrait_dialog') {
      return {
        cancelled: false,
        name: 'subject.png',
        mimeType: 'image/png',
        dataBase64: bytesToBase64(new Uint8Array([137, 80, 78, 71])),
      } as T;
    }
    if (cmd === 'save_print_dialog') {
      return { cancelled: false, filePath: 'C:\\Users\\Gil\\Pictures\\VisaReady.jpg' } as T;
    }
    return true as T;
  };

  const bridge = createTauriDesktopBridge(mockInvoke, true);
  const paths = resolveAiAssetPaths(bridge);
  assert.equal(paths.isBundledOffline, true);
  assert.equal(paths.imglyPublicPath, 'http://models.localhost/imgly/');
  assert.equal(paths.mediapipeWasmBase, 'http://models.localhost/mediapipe/wasm');
  assert.equal(paths.mediapipeModelPath, 'http://models.localhost/mediapipe/face_landmarker.task');

  const opened = await bridge.openPortraitDialog();
  assert.equal(opened.cancelled, false);
  assert.equal(opened.name, 'subject.png');
  assert.deepEqual(Array.from(opened.bytes ?? []), [137, 80, 78, 71]);

  const saved = await bridge.savePrintDialog('VisaReady.jpg', new Uint8Array([255, 216, 255]));
  assert.equal(saved.cancelled, false);
  assert.equal(saved.filePath, 'C:\\Users\\Gil\\Pictures\\VisaReady.jpg');

  const revealed = await bridge.openInExplorer('C:\\Users\\Gil\\Pictures\\VisaReady.jpg');
  assert.equal(revealed, true);
  assert.deepEqual(
    calls.map((c) => c.cmd),
    ['open_portrait_dialog', 'save_print_dialog', 'open_in_explorer']
  );
});

test('isExcludedDesktopWebAsset strips duplicate ONNX WASM and web-only PWA files while keeping app bundles', async () => {
  const { isExcludedDesktopWebAsset } = await import('./runtimeAssets');
  assert.equal(isExcludedDesktopWebAsset('assets/ort-wasm-simd-threaded.jsep-D5Jk56-t.wasm'), true);
  assert.equal(isExcludedDesktopWebAsset('assets/aistudio/image_123.png'), true);
  assert.equal(isExcludedDesktopWebAsset('sw.js'), true);
  assert.equal(isExcludedDesktopWebAsset('workbox-835c8c05.js'), true);
  assert.equal(isExcludedDesktopWebAsset('manifest.webmanifest'), true);
  assert.equal(isExcludedDesktopWebAsset('index.html'), false);
  assert.equal(isExcludedDesktopWebAsset('assets/index-xo7erQCx.js'), false);
  assert.equal(isExcludedDesktopWebAsset('assets/ort.bundle.min-DnfmZ1Xa.js'), false);
});

test('isSupportedPortraitFile accepts image MIME types and Windows empty-MIME extensions, rejecting non-images', async () => {
  const { isSupportedPortraitFile } = await import('./runtimeAssets');
  assert.equal(isSupportedPortraitFile({ name: 'photo.jpg', type: 'image/jpeg' }), true);
  assert.equal(isSupportedPortraitFile({ name: 'portrait.PNG', type: '' }), true);
  assert.equal(isSupportedPortraitFile({ name: 'headshot.webp', type: '' }), true);
  assert.equal(isSupportedPortraitFile({ name: 'camera_upload.jfif', type: '' }), true);
  assert.equal(isSupportedPortraitFile({ name: 'document.pdf', type: 'application/pdf' }), false);
  assert.equal(isSupportedPortraitFile({ name: 'notes.txt', type: '' }), false);
  assert.equal(isSupportedPortraitFile(null), false);
});

test('isExternalFileDrag distinguishes OS file drags from internal text drags', async () => {
  const { isExternalFileDrag } = await import('./runtimeAssets');
  assert.equal(isExternalFileDrag({ types: ['Files'], files: [] }), true);
  assert.equal(isExternalFileDrag({ types: [], files: [{ name: 'a.jpg' }] }), true);
  assert.equal(isExternalFileDrag({ types: ['text/plain'], files: [] }), false);
  assert.equal(isExternalFileDrag(null), false);
});

test('pickDroppedPortraitFile prefers the first supported image when multiple files are dropped', async () => {
  const { pickDroppedPortraitFile } = await import('./runtimeAssets');
  const mixed = [
    { name: 'readme.txt', type: 'text/plain' },
    { name: 'visa_portrait.jpg', type: '' },
    { name: 'second.png', type: 'image/png' },
  ];
  assert.equal(pickDroppedPortraitFile(mixed)?.name, 'visa_portrait.jpg');

  const unsupportedOnly = [{ name: 'application.pdf', type: 'application/pdf' }];
  assert.equal(pickDroppedPortraitFile(unsupportedOnly)?.name, 'application.pdf');
  assert.equal(pickDroppedPortraitFile([]), undefined);
});



