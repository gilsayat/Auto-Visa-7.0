import { getElectronDesktopBridge } from '../utils/runtimeAssets';

export interface NativeSaveHandle {
  createWritable: () => Promise<{
    write: (data: Blob) => Promise<void>;
    close: () => Promise<void>;
  }>;
}

interface FilePickerAcceptType {
  description?: string;
  accept: Record<string, string[]>;
}

interface WinFilePickerWindow extends Window {
  showOpenFilePicker?: (options?: {
    multiple?: boolean;
    types?: FilePickerAcceptType[];
  }) => Promise<Array<{ getFile: () => Promise<File> }>>;
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: FilePickerAcceptType[];
  }) => Promise<NativeSaveHandle>;
  launchQueue?: {
    setConsumer: (
      consumer: (launchParams: {
        files?: Array<{ getFile: () => Promise<File> }>;
      }) => void | Promise<void>
    ) => void;
  };
}

function isStandaloneDesktopApp(): boolean {
  try {
    return (
      window.self === window.top &&
      (window.matchMedia('(display-mode: standalone)').matches ||
        window.matchMedia('(display-mode: window-controls-overlay)').matches)
    );
  } catch {
    return false;
  }
}

export function isElectronDesktop(): boolean {
  return getElectronDesktopBridge() !== null;
}

/**
 * Opens a portrait file using Electron's native Windows File Explorer dialog,
 * the File System Access API in standalone PWA mode, or falls back to HTML file input.
 */
export async function pickPortraitNative(): Promise<File | 'fallback' | 'cancelled'> {
  const electron = getElectronDesktopBridge();
  if (electron) {
    const res = await electron.openPortraitDialog();
    if (res.cancelled || !res.bytes || !res.name) {
      return 'cancelled';
    }
    const copy = new Uint8Array(res.bytes);
    return new File([copy], res.name, { type: res.mimeType || 'image/jpeg' });
  }

  const win = window as WinFilePickerWindow;
  if (!win.showOpenFilePicker || !isStandaloneDesktopApp()) {
    return 'fallback';
  }

  try {
    const [handle] = await win.showOpenFilePicker({
      multiple: false,
      types: [
        {
          description: 'Portrait Images',
          accept: {
            'image/jpeg': ['.jpg', '.jpeg'],
            'image/png': ['.png'],
            'image/webp': ['.webp'],
          },
        },
      ],
    });
    if (!handle) return 'cancelled';
    return await handle.getFile();
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return 'cancelled';
    }
    return 'fallback';
  }
}

/**
 * Acquires a native Windows Save As file handle immediately inside the user click gesture
 * when running as an installed standalone Windows PWA.
 */
export async function acquireNativeSaveHandle(
  suggestedName: string
): Promise<NativeSaveHandle | 'electron' | 'fallback' | 'cancelled'> {
  if (getElectronDesktopBridge()) {
    return 'electron';
  }

  const win = window as WinFilePickerWindow;
  if (!win.showSaveFilePicker || !isStandaloneDesktopApp()) {
    return 'fallback';
  }

  try {
    return await win.showSaveFilePicker({
      suggestedName,
      types: [
        {
          description: 'JPEG Image (600 DPI)',
          accept: { 'image/jpeg': ['.jpg', '.jpeg'] },
        },
      ],
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return 'cancelled';
    }
    return 'fallback';
  }
}

/**
 * Writes the encoded 600 DPI JPEG via Electron native Save As dialog, a PWA File System Access handle,
 * or triggers a direct browser download.
 */
export async function writeOrDownloadPrint(options: {
  handle: NativeSaveHandle | 'electron' | null;
  suggestedName: string;
  blob: Blob;
}): Promise<{ status: 'saved-electron' | 'saved-native' | 'downloaded' | 'cancelled'; filePath?: string }> {
  const { handle, suggestedName, blob } = options;

  const electron = getElectronDesktopBridge();
  if (handle === 'electron' && electron) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const res = await electron.savePrintDialog(suggestedName, bytes);
    if (res.cancelled) {
      return { status: 'cancelled' };
    }
    return { status: 'saved-electron', filePath: res.filePath };
  }

  if (handle && handle !== 'electron') {
    const writable = await handle.createWritable();
    await writable.write(blob);
    await writable.close();
    return { status: 'saved-native' };
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = suggestedName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { status: 'downloaded' };
}

/**
 * Opens Windows File Explorer highlighting the exported 600 DPI JPEG (Electron desktop app only).
 */
export async function revealSavedFileInExplorer(filePath: string): Promise<boolean> {
  const electron = getElectronDesktopBridge();
  if (!electron) return false;
  return await electron.openInExplorer(filePath);
}

/**
 * Registers Windows PWA File Handling ("Open with US Visa Photo Automator" from File Explorer).
 */
export function registerLaunchFileHandler(onFile: (file: File) => void): void {
  const win = window as WinFilePickerWindow;
  if (!win.launchQueue?.setConsumer) return;

  win.launchQueue.setConsumer(async (launchParams) => {
    const firstHandle = launchParams.files?.[0];
    if (!firstHandle) return;
    try {
      const file = await firstHandle.getFile();
      onFile(file);
    } catch (err) {
      console.warn('Could not open file from OS launch queue:', err);
    }
  });
}
