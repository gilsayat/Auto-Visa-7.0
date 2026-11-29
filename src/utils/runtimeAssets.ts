export interface ElectronOpenPortraitResult {
  cancelled: boolean;
  name?: string;
  mimeType?: string;
  bytes?: Uint8Array;
}

export interface ElectronSavePrintResult {
  cancelled: boolean;
  filePath?: string;
}

export interface ElectronDesktopBridge {
  isElectron: boolean;
  modelsBaseUrl: string;
  appVersion: string;
  openPortraitDialog: () => Promise<ElectronOpenPortraitResult>;
  savePrintDialog: (suggestedName: string, bytes: Uint8Array) => Promise<ElectronSavePrintResult>;
  openInExplorer: (filePath: string) => Promise<boolean>;
}

export interface ResolvedAiAssetPaths {
  imglyPublicPath: string | undefined;
  mediapipeWasmBase: string;
  mediapipeModelPath: string;
  isBundledOffline: boolean;
}

export interface ImglyResourceChunk {
  name: string;
  offsets: [number, number];
}

export interface ImglyResourceEntry {
  chunks: ImglyResourceChunk[];
  size: number;
  mime?: string;
}

export type ImglyResourceMap = Record<string, ImglyResourceEntry>;

export const DEFAULT_MEDIAPIPE_WASM_BASE =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22-rc.20250304/wasm';

export const DEFAULT_MEDIAPIPE_MODEL_PATH =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

export const REQUIRED_IMGLY_RESOURCE_KEYS = [
  '/models/isnet_fp16',
  '/onnxruntime-web/ort-wasm-simd-threaded.jsep.wasm',
  '/onnxruntime-web/ort-wasm-simd-threaded.wasm',
  '/onnxruntime-web/ort-wasm-simd-threaded.jsep.mjs',
  '/onnxruntime-web/ort-wasm-simd-threaded.mjs',
] as const;

export function getElectronDesktopBridge(): ElectronDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  const candidate = (window as unknown as { electronDesktop?: ElectronDesktopBridge })
    .electronDesktop;
  return candidate && candidate.isElectron ? candidate : null;
}

export function resolveAiAssetPaths(bridge: ElectronDesktopBridge | null): ResolvedAiAssetPaths {
  if (bridge?.isElectron && bridge.modelsBaseUrl) {
    const base = bridge.modelsBaseUrl.endsWith('/')
      ? bridge.modelsBaseUrl
      : `${bridge.modelsBaseUrl}/`;
    return {
      imglyPublicPath: `${base}imgly/`,
      mediapipeWasmBase: `${base}mediapipe/wasm`,
      mediapipeModelPath: `${base}mediapipe/face_landmarker.task`,
      isBundledOffline: true,
    };
  }

  return {
    imglyPublicPath: undefined,
    mediapipeWasmBase: DEFAULT_MEDIAPIPE_WASM_BASE,
    mediapipeModelPath: DEFAULT_MEDIAPIPE_MODEL_PATH,
    isBundledOffline: false,
  };
}

/**
 * Extracts the exact deduplicated chunk list and expected byte sizes from
 * @imgly/background-removal's resources.json for offline desktop bundling.
 */
export function extractRequiredImglyChunks(
  resourceMap: ImglyResourceMap,
  selectedKeys: readonly string[] = REQUIRED_IMGLY_RESOURCE_KEYS
): Array<{ name: string; expectedBytes: number; resourceKey: string }> {
  const seen = new Set<string>();
  const result: Array<{ name: string; expectedBytes: number; resourceKey: string }> = [];

  for (const key of selectedKeys) {
    const entry = resourceMap[key];
    if (!entry || !Array.isArray(entry.chunks)) {
      throw new Error(`Missing required resource entry in resources.json: ${key}`);
    }
    for (const chunk of entry.chunks) {
      if (!chunk.name || !Array.isArray(chunk.offsets) || chunk.offsets.length < 2) {
        throw new Error(`Malformed chunk metadata for ${key}`);
      }
      if (seen.has(chunk.name)) continue;
      seen.add(chunk.name);
      result.push({
        name: chunk.name,
        expectedBytes: chunk.offsets[1] - chunk.offsets[0],
        resourceKey: key,
      });
    }
  }

  return result;
}

export const REQUIRED_MEDIAPIPE_WASM_FILES = [
  'vision_wasm_internal.js',
  'vision_wasm_internal.wasm',
] as const;

/**
 * Selects only the SIMD MediaPipe WASM files loaded by Electron x64 (Chromium 134+),
 * excluding unused *_nosimd_* and *_module_* duplicates (~21.6 MB savings).
 */
export function selectRequiredMediaPipeWasmFiles(availableFiles: readonly string[]): string[] {
  const availableSet = new Set(availableFiles);
  for (const required of REQUIRED_MEDIAPIPE_WASM_FILES) {
    if (!availableSet.has(required)) {
      throw new Error(`Missing required MediaPipe WASM file: ${required}`);
    }
  }
  return [...REQUIRED_MEDIAPIPE_WASM_FILES];
}

