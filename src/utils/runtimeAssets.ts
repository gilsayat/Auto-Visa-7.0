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

export interface TauriInvokeFn {
  <T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
}

interface TauriGlobalRuntime {
  core?: {
    invoke?: TauriInvokeFn;
  };
}

interface TauriOpenPortraitResponse {
  cancelled: boolean;
  name?: string | null;
  mimeType?: string | null;
  dataBase64?: string | null;
}

interface TauriSavePrintResponse {
  cancelled: boolean;
  filePath?: string | null;
}

/**
 * Chunk-safe Uint8Array -> Base64 encoder (handles multi-megabyte 600 DPI JPEGs without call-stack overflow).
 */
export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.length));
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

/**
 * Base64 -> Uint8Array decoder for native desktop file IPC responses.
 */
export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function createTauriDesktopBridge(
  invoke: TauriInvokeFn,
  isWindows = true
): ElectronDesktopBridge {
  return {
    isElectron: true,
    modelsBaseUrl: isWindows ? 'http://models.localhost' : 'models://localhost',
    appVersion: '1.0.0',
    async openPortraitDialog(): Promise<ElectronOpenPortraitResult> {
      const res = await invoke<TauriOpenPortraitResponse>('open_portrait_dialog');
      if (res.cancelled || !res.dataBase64 || !res.name) {
        return { cancelled: true };
      }
      return {
        cancelled: false,
        name: res.name,
        mimeType: res.mimeType ?? 'image/jpeg',
        bytes: base64ToBytes(res.dataBase64),
      };
    },
    async savePrintDialog(
      suggestedName: string,
      bytes: Uint8Array
    ): Promise<ElectronSavePrintResult> {
      const res = await invoke<TauriSavePrintResponse>('save_print_dialog', {
        suggestedName,
        dataBase64: bytesToBase64(bytes),
      });
      return {
        cancelled: res.cancelled,
        filePath: res.filePath ?? undefined,
      };
    },
    async openInExplorer(filePath: string): Promise<boolean> {
      return await invoke<boolean>('open_in_explorer', { filePath });
    },
  };
}

let cachedTauriBridge: ElectronDesktopBridge | null = null;

export function getElectronDesktopBridge(): ElectronDesktopBridge | null {
  if (typeof window === 'undefined') return null;

  const win = window as unknown as {
    electronDesktop?: ElectronDesktopBridge;
    __TAURI__?: TauriGlobalRuntime;
  };

  if (win.electronDesktop?.isElectron) {
    return win.electronDesktop;
  }

  const tauriInvoke = win.__TAURI__?.core?.invoke;
  if (typeof tauriInvoke === 'function') {
    if (!cachedTauriBridge) {
      const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
      const isWindows = !ua || /windows/i.test(ua);
      cachedTauriBridge = createTauriDesktopBridge(tauriInvoke, isWindows);
    }
    return cachedTauriBridge;
  }

  return null;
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
 * Selects only the SIMD MediaPipe WASM files loaded by Windows desktop WebView2 / Chromium x64,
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

const EXCLUDED_DESKTOP_WEB_EXACT = new Set([
  'sw.js',
  'manifest.webmanifest',
  'apple-touch-icon.png',
]);

/**
 * Matches duplicate/web-only assets stripped from desktop web-dist before Tauri embedding
 * (notably Vite's duplicate 23 MB ort-wasm-*.wasm, which desktop loads from offline-models/imgly/).
 */
export function isExcludedDesktopWebAsset(relPosixPath: string): boolean {
  if (EXCLUDED_DESKTOP_WEB_EXACT.has(relPosixPath)) return true;
  if (/^workbox-.*\.js$/i.test(relPosixPath)) return true;
  if (/^pwa-.*\.png$/i.test(relPosixPath)) return true;
  if (relPosixPath.startsWith('assets/aistudio/')) return true;
  if (/^assets\/ort-wasm-.*\.wasm$/i.test(relPosixPath)) return true;
  return false;
}

const SUPPORTED_PORTRAIT_EXTENSIONS = /\.(jpe?g|jfif|png|webp|bmp|gif|avif)$/i;

/**
 * Validates whether a dropped or selected file is a supported portrait image.
 * Falls back to filename extension because Windows Explorer / WebView2 drops
 * can occasionally supply an empty MIME type string.
 */
export function isSupportedPortraitFile(
  file: { name?: string; type?: string } | null | undefined
): boolean {
  if (!file) return false;
  const mime = (file.type ?? '').trim().toLowerCase();
  if (mime.startsWith('image/')) return true;
  const name = (file.name ?? '').trim();
  return SUPPORTED_PORTRAIT_EXTENSIONS.test(name);
}

/**
 * Detects whether a browser DragEvent carries external OS files rather than
 * internal text selection or UI element drags.
 */
export function isExternalFileDrag(
  dataTransfer:
    | {
        types?: ArrayLike<string> | null;
        files?: ArrayLike<unknown> | null;
      }
    | null
    | undefined
): boolean {
  if (!dataTransfer) return false;
  if (dataTransfer.files && dataTransfer.files.length > 0) return true;
  const types = dataTransfer.types;
  if (!types) return false;
  for (let i = 0; i < types.length; i++) {
    if (types[i] === 'Files') return true;
  }
  return false;
}

/**
 * Picks the best portrait file from a dropped FileList, preferring the first
 * supported image file when multiple files are dropped, or returning the first
 * file so the UI can report an unsupported-file error.
 */
export function pickDroppedPortraitFile<T extends { name?: string; type?: string }>(
  files: ArrayLike<T> | null | undefined
): T | undefined {
  if (!files || files.length === 0) return undefined;
  for (let i = 0; i < files.length; i++) {
    const candidate = files[i];
    if (isSupportedPortraitFile(candidate)) {
      return candidate;
    }
  }
  return files[0];
}


