import React, { useCallback, useEffect, useRef, useState } from 'react';
import { InstallGuideDialog, ShortcutsDialog } from './components/DesktopDialogs';
import { OfflineIndicator } from './components/OfflineIndicator';
import { VisaBlueprintOverlay } from './components/VisaBlueprintOverlay';
import { WindowsStatusBar } from './components/WindowsStatusBar';
import { WindowsTitleBar } from './components/WindowsTitleBar';
import { useOfflineModels } from './hooks/useOfflineModels';
import { extractBackground } from './services/backgroundRemoval';
import { detectFaceMetrics } from './services/faceLandmarks';
import {
  acquireNativeSaveHandle,
  pickPortraitNative,
  registerLaunchFileHandler,
  revealSavedFileInExplorer,
  writeOrDownloadPrint,
} from './services/nativeFiles';
import { VisaPhotoProcessor } from './services/visaPhotoProcessor';
import {
  BackgroundColorOption,
  PrintLayout,
  type ComplianceReport,
  type ProcessingRequest,
} from './types/visa';
import { clamp } from './utils/visaMath';

const PREF_LAYOUT_KEY = 'usvisa_pref_layout_v1';
const PREF_BG_KEY = 'usvisa_pref_bg_v1';
const PREF_BLUEPRINT_KEY = 'usvisa_pref_blueprint_v1';

function loadSavedLayout(): PrintLayout {
  try {
    const val = localStorage.getItem(PREF_LAYOUT_KEY);
    if (val && Object.values(PrintLayout).includes(val as PrintLayout)) {
      return val as PrintLayout;
    }
  } catch {
    // Ignore storage errors
  }
  return PrintLayout.Print4x6;
}

function loadSavedBg(): BackgroundColorOption {
  try {
    const val = localStorage.getItem(PREF_BG_KEY);
    if (val && Object.values(BackgroundColorOption).includes(val as BackgroundColorOption)) {
      return val as BackgroundColorOption;
    }
  } catch {
    // Ignore storage errors
  }
  return BackgroundColorOption.White;
}

function loadSavedBlueprint(): boolean {
  try {
    const val = localStorage.getItem(PREF_BLUEPRINT_KEY);
    if (val === 'false') return false;
  } catch {
    // Ignore
  }
  return true;
}

function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not decode image file.'));
    };
    img.src = url;
  });
}

function stripExtension(filename: string): string {
  const dot = filename.lastIndexOf('.');
  return dot > 0 ? filename.substring(0, dot) : filename;
}

export function App() {
  const processorRef = useRef<VisaPhotoProcessor>(new VisaPhotoProcessor());
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasBoxRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [layout, setLayout] = useState<PrintLayout>(loadSavedLayout);
  const [bgColor, setBgColor] = useState<BackgroundColorOption>(loadSavedBg);
  const [showBlueprint, setShowBlueprint] = useState<boolean>(loadSavedBlueprint);

  const [hasImage, setHasImage] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const {
    cacheState: offlineCacheState,
    progressText: offlineProgressText,
    swReady,
    isBundledElectron,
    cacheModelsForOffline,
    markReady: markOfflineModelsReady,
  } = useOfflineModels();

  const [lastFileName, setLastFileName] = useState<string>('portrait');
  const [lastDownloadUrl, setLastDownloadUrl] = useState<string | null>(null);
  const [lastDownloadName, setLastDownloadName] = useState<string>('VisaReady.jpg');
  const [lastSavedFilePath, setLastSavedFilePath] = useState<string | null>(null);

  const [showInstallGuide, setShowInstallGuide] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);

  const [statusMessage, setStatusMessage] = useState(() =>
    isBundledElectron ? 'Offline Desktop Engine Active.' : 'WebGPU Engine Active & Offline-Capable.'
  );
  const [statusColor, setStatusColor] = useState('#00FF7F');
  const [compliance, setCompliance] = useState<ComplianceReport | null>(null);
  const [displayZoom, setDisplayZoom] = useState(0);
  const [displayTilt, setDisplayTilt] = useState(0);

  const panXRef = useRef(0);
  const panYRef = useRef(0);
  const zoomScaleRef = useRef(0);
  const tiltAngleRef = useRef(0);
  const isDraggingRef = useRef(false);
  const dragStartRef = useRef({ x: 0, y: 0 });
  const isShiftDownRef = useRef(false);

  const layoutRef = useRef(layout);
  const bgColorRef = useRef(bgColor);
  layoutRef.current = layout;
  bgColorRef.current = bgColor;

  // Persist user preferences like a native Windows app
  useEffect(() => {
    try {
      localStorage.setItem(PREF_LAYOUT_KEY, layout);
    } catch {
      // Ignore
    }
  }, [layout]);

  useEffect(() => {
    try {
      localStorage.setItem(PREF_BG_KEY, bgColor);
    } catch {
      // Ignore
    }
  }, [bgColor]);

  useEffect(() => {
    try {
      localStorage.setItem(PREF_BLUEPRINT_KEY, String(showBlueprint));
    } catch {
      // Ignore
    }
  }, [showBlueprint]);

  // Mirror offline model caching progress to the status bar text
  useEffect(() => {
    if (offlineCacheState === 'caching' && offlineProgressText) {
      setStatusMessage(offlineProgressText);
      setStatusColor('#FFD700');
    } else if (offlineCacheState === 'ready' && offlineProgressText) {
      setStatusMessage(offlineProgressText);
      setStatusColor('#00FF7F');
    } else if (offlineCacheState === 'error' && offlineProgressText) {
      setStatusMessage(offlineProgressText);
      setStatusColor('#F59E0B');
    }
  }, [offlineCacheState, offlineProgressText]);

  const getCurrentRequest = useCallback((): ProcessingRequest => {
    return {
      layout: layoutRef.current,
      bgColor: bgColorRef.current,
      tilt: tiltAngleRef.current,
      zoomOffset: zoomScaleRef.current,
      panX: panXRef.current,
      panY: panYRef.current,
    };
  }, []);

  const triggerLiveRender = useCallback(() => {
    const proc = processorRef.current;
    const canvas = previewCanvasRef.current;
    if (!proc.isInitialized() || !canvas) return;

    const req = getCurrentRequest();
    proc.renderToCanvas(canvas, req, true);
    setCompliance(proc.computeCompliance(req));
    setDisplayZoom(zoomScaleRef.current);
    setDisplayTilt(tiltAngleRef.current);
  }, [getCurrentRequest]);

  useEffect(() => {
    if (hasImage) {
      triggerLiveRender();
    }
  }, [bgColor, layout, hasImage, triggerLiveRender]);

  useEffect(() => {
    return () => {
      if (lastDownloadUrl) URL.revokeObjectURL(lastDownloadUrl);
    };
  }, [lastDownloadUrl]);

  const resetManualOffsets = useCallback(() => {
    panXRef.current = 0;
    panYRef.current = 0;
    zoomScaleRef.current = 0;
    tiltAngleRef.current = 0;
    triggerLiveRender();
  }, [triggerLiveRender]);

  const adjustZoom = useCallback(
    (delta: number) => {
      if (!processorRef.current.isInitialized()) return;
      zoomScaleRef.current = clamp(zoomScaleRef.current + delta, -20, 40);
      triggerLiveRender();
    },
    [triggerLiveRender]
  );

  const adjustTilt = useCallback(
    (delta: number) => {
      if (!processorRef.current.isInitialized()) return;
      tiltAngleRef.current = clamp(tiltAngleRef.current + delta, -25, 25);
      triggerLiveRender();
    },
    [triggerLiveRender]
  );

  const handleFileSelection = useCallback(
    async (file: File | undefined) => {
      if (!file || !file.type.startsWith('image/')) return;

      setLastFileName(stripExtension(file.name));
      setLastSavedFilePath(null);
      if (lastDownloadUrl) {
        URL.revokeObjectURL(lastDownloadUrl);
        setLastDownloadUrl(null);
      }

      panXRef.current = 0;
      panYRef.current = 0;
      zoomScaleRef.current = 0;
      tiltAngleRef.current = 0;
      setDisplayZoom(0);
      setDisplayTilt(0);

      setIsProcessing(true);
      setHasImage(false);
      setCompliance(null);
      setStatusMessage('WebGPU Interop: Running Vision Transformer...');
      setStatusColor('#FFD700');

      try {
        const originalImg = await loadImageFromFile(file);

        const [extraction, faceMetrics] = await Promise.all([
          extractBackground(file, originalImg, (msg) => {
            setStatusMessage(msg);
            setStatusColor('#FFD700');
          }),
          detectFaceMetrics(originalImg),
        ]);

        if (!extraction.usedFallback) {
          markOfflineModelsReady();
        }

        processorRef.current.initializeMasterFile(originalImg, extraction.canvas, faceMetrics);

        setHasImage(true);
        setStatusMessage(
          extraction.usedFallback
            ? 'Ready (Offline Matte). Drag to Pan, Scroll to Zoom.'
            : 'Ready. Drag to Pan, Scroll to Zoom.'
        );
        setStatusColor('#00FF7F');

        requestAnimationFrame(() => {
          triggerLiveRender();
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unknown extraction error';
        setStatusMessage(`Extraction Failed: ${message}`);
        setStatusColor('#FF5C5C');
        setHasImage(false);
      } finally {
        setIsProcessing(false);
      }
    },
    [lastDownloadUrl, markOfflineModelsReady, triggerLiveRender]
  );

  // Register Windows "Open With" file handler when launched as an installed PWA
  useEffect(() => {
    registerLaunchFileHandler((file) => {
      void handleFileSelection(file);
    });
  }, [handleFileSelection]);

  const handleOpenPortrait = useCallback(async () => {
    if (isProcessing) return;
    const picked = await pickPortraitNative();
    if (picked === 'cancelled') return;
    if (picked === 'fallback') {
      fileInputRef.current?.click();
      return;
    }
    void handleFileSelection(picked);
  }, [handleFileSelection, isProcessing]);

  const triggerFallbackDownload = (url: string, filename: string) => {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleGeneratePrint = useCallback(async () => {
    if (!hasImage || isProcessing) return;

    const filename = `${lastFileName}_VisaReady.jpg`;
    const pickedHandle = await acquireNativeSaveHandle(filename);
    if (pickedHandle === 'cancelled') {
      setStatusMessage('Save cancelled.');
      setStatusColor('#88888D');
      return;
    }

    setIsProcessing(true);
    setStatusMessage('Compiling 600 DPI Studio Output...');
    setStatusColor('#0066FF');

    try {
      const req = getCurrentRequest();
      const blob = await processorRef.current.generateHighResPrint(req);

      const outcome = await writeOrDownloadPrint({
        handle: pickedHandle === 'fallback' ? null : pickedHandle,
        suggestedName: filename,
        blob,
      });

      if (outcome.status === 'cancelled') {
        setStatusMessage('Save cancelled.');
        setStatusColor('#88888D');
        return;
      }

      if (outcome.status === 'saved-electron') {
        if (lastDownloadUrl) {
          URL.revokeObjectURL(lastDownloadUrl);
          setLastDownloadUrl(null);
        }
        setLastSavedFilePath(outcome.filePath ?? null);
        setStatusMessage('Saved to Disk (600 DPI)!');
        setStatusColor('#00AA00');
        return;
      }

      if (lastDownloadUrl) {
        URL.revokeObjectURL(lastDownloadUrl);
      }
      const url = URL.createObjectURL(blob);
      setLastDownloadUrl(url);
      setLastDownloadName(filename);

      setStatusMessage(
        outcome.status === 'saved-native' ? 'Saved to Disk (600 DPI)!' : 'Generation Complete!'
      );
      setStatusColor('#00AA00');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Export failed';
      setStatusMessage(`Error: ${message}`);
      setStatusColor('#FF0000');
    } finally {
      setIsProcessing(false);
    }
  }, [getCurrentRequest, hasImage, isProcessing, lastDownloadUrl, lastFileName]);

  const handleOpenOutputFolder = useCallback(() => {
    if (!lastSavedFilePath) return;
    void revealSavedFileInExplorer(lastSavedFilePath);
  }, [lastSavedFilePath]);

  // Windows desktop keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift') isShiftDownRef.current = true;

      const target = e.target as HTMLElement | null;
      const isFormField =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'SELECT' ||
          target.tagName === 'TEXTAREA');

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        void handleOpenPortrait();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleGeneratePrint();
        return;
      }
      if (isFormField || showInstallGuide || showShortcuts) return;

      const key = e.key.toLowerCase();
      if (key === 'g') {
        e.preventDefault();
        setShowBlueprint((prev) => !prev);
      } else if (key === 'r' && processorRef.current.isInitialized()) {
        e.preventDefault();
        resetManualOffsets();
      } else if ((e.key === '+' || e.key === '=') && processorRef.current.isInitialized()) {
        e.preventDefault();
        adjustZoom(2);
      } else if (e.key === '-' && processorRef.current.isInitialized()) {
        e.preventDefault();
        adjustZoom(-2);
      } else if (e.key === '[' && processorRef.current.isInitialized()) {
        e.preventDefault();
        adjustTilt(-0.5);
      } else if (e.key === ']' && processorRef.current.isInitialized()) {
        e.preventDefault();
        adjustTilt(0.5);
      } else if (
        ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key) &&
        processorRef.current.isInitialized()
      ) {
        e.preventDefault();
        const step = e.shiftKey ? 2.0 : 0.5;
        if (e.key === 'ArrowLeft') panXRef.current -= step;
        if (e.key === 'ArrowRight') panXRef.current += step;
        if (e.key === 'ArrowUp') panYRef.current -= step;
        if (e.key === 'ArrowDown') panYRef.current += step;
        triggerLiveRender();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') isShiftDownRef.current = false;
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [
    adjustTilt,
    adjustZoom,
    handleGeneratePrint,
    handleOpenPortrait,
    resetManualOffsets,
    showInstallGuide,
    showShortcuts,
    triggerLiveRender,
  ]);

  const onDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (!isDragOver) setIsDragOver(true);
  };

  const onDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void handleFileSelection(file);
    }
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!hasImage || e.button !== 0) return;
    isDraggingRef.current = true;
    dragStartRef.current = { x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current || !hasImage) return;
    const rect = canvasBoxRef.current?.getBoundingClientRect();
    const boxSize = rect ? rect.width : 600;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    panXRef.current += (dx / boxSize) * 100.0;
    panYRef.current += (dy / boxSize) * 100.0;
    dragStartRef.current = { x: e.clientX, y: e.clientY };
    triggerLiveRender();
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    triggerLiveRender();
  };

  useEffect(() => {
    const el = canvasBoxRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      if (!processorRef.current.isInitialized()) return;
      e.preventDefault();

      const scrollUp = e.deltaY < 0;

      if (e.shiftKey || isShiftDownRef.current) {
        tiltAngleRef.current = clamp(tiltAngleRef.current + (scrollUp ? 0.5 : -0.5), -25, 25);
      } else {
        const zoomDelta = scrollUp ? 2.0 : -2.0;
        zoomScaleRef.current = clamp(zoomScaleRef.current + zoomDelta, -20, 40);

        const rect = el.getBoundingClientRect();
        const cursorX = ((e.clientX - rect.left) / rect.width) * 600.0;
        const cursorY = ((e.clientY - rect.top) / rect.height) * 600.0;
        const cursorNormX = (cursorX - 300.0) / 600.0;
        const cursorNormY = (cursorY - 300.0) / 600.0;

        if (zoomDelta > 0) {
          panXRef.current -= cursorNormX * 2.0;
          panYRef.current -= cursorNormY * 2.0;
        } else {
          panXRef.current += cursorNormX * 2.0;
          panYRef.current += cursorNormY * 2.0;
        }
      }

      triggerLiveRender();
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [triggerLiveRender]);

  const canvasBgHex = bgColor === BackgroundColorOption.White ? '#FFFFFF' : '#F2F2F2';

  return (
    <div
      data-has-image={hasImage ? 'true' : 'false'}
      className="flex h-screen w-screen flex-col overflow-hidden bg-[#121214] text-white select-none"
    >
      {/* Hidden file input fallback */}
      <input
        ref={fileInputRef}
        data-testid="portrait-file-input"
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleFileSelection(file);
          e.target.value = '';
        }}
      />

      {/* WINDOWS DESKTOP TITLE BAR & MENU BAR */}
      <WindowsTitleBar
        hasImage={hasImage}
        isProcessing={isProcessing}
        showBlueprint={showBlueprint}
        bgColor={bgColor}
        offlineCacheState={offlineCacheState}
        offlineProgressText={offlineProgressText}
        isBundledElectron={isBundledElectron}
        hasSavedFile={!!lastSavedFilePath}
        onOpenPortrait={handleOpenPortrait}
        onExportPrint={handleGeneratePrint}
        onOpenOutputFolder={handleOpenOutputFolder}
        onCacheOfflineModels={cacheModelsForOffline}
        onOpenInstallGuide={() => setShowInstallGuide(true)}
        onOpenShortcuts={() => setShowShortcuts(true)}
        onSnapAuto={resetManualOffsets}
        onAdjustZoom={adjustZoom}
        onAdjustTilt={adjustTilt}
        onToggleBlueprint={() => setShowBlueprint((prev) => !prev)}
        onChangeBgColor={setBgColor}
      />

      {/* MAIN WORKSPACE */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* LEFT PANE */}
        <main className="relative flex flex-1 flex-col items-center justify-center bg-[#0A0A0C] p-6">
          {(isProcessing || offlineCacheState === 'caching') && (
            <div className="absolute top-0 right-0 left-0 h-1 overflow-hidden bg-transparent">
              <div className="animate-indeterminate h-full w-1/3 bg-[#1E90FF]" />
            </div>
          )}

          <p className="absolute top-[12px] text-center text-[11px] text-[#55555A]">
            Shift+Scroll: Tilt &nbsp;|&nbsp; Scroll: Zoom &nbsp;|&nbsp; Drag: Pan &nbsp;|&nbsp; G:
            Guide
          </p>

          <div
            ref={canvasBoxRef}
            data-testid="visa-canvas-container"
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            style={{
              backgroundColor: hasImage ? canvasBgHex : '#FFFFFF',
              borderColor: isDragOver ? '#1E90FF' : 'transparent',
            }}
            className="relative aspect-square w-full max-w-[600px] max-h-[calc(100vh-140px)] overflow-hidden rounded-[2px] border-2 cursor-grab active:cursor-grabbing"
          >
            {!hasImage && (
              <div className="flex h-full w-full flex-col items-center justify-center">
                <div className="mb-[15px] text-[56px] leading-none text-[#1E90FF]" aria-hidden="true">
                  📸
                </div>
                <p className="text-[18px] font-bold text-[#888890]">Drop Portrait Here</p>
                <button
                  type="button"
                  onClick={handleOpenPortrait}
                  disabled={isProcessing}
                  className="mt-[20px] h-[30px] w-[100px] cursor-pointer border border-[#333338] bg-[#1E1E22] text-[13px] text-white transition-colors hover:bg-[#2A2A30] disabled:opacity-50"
                >
                  Browse...
                </button>
              </div>
            )}

            <canvas
              ref={previewCanvasRef}
              data-testid="visa-preview-canvas"
              width={600}
              height={600}
              className={`pointer-events-none h-full w-full object-contain ${hasImage ? 'block' : 'hidden'}`}
            />

            {hasImage && showBlueprint && (
              <VisaBlueprintOverlay
                headHeightPass={compliance?.headHeight.pass}
                eyeLevelPass={compliance?.eyeLevel.pass}
              />
            )}
          </div>
        </main>

        {/* RIGHT PANE */}
        <aside className="flex w-[320px] shrink-0 flex-col justify-between overflow-y-auto border-l border-[#252528] bg-[#18181A] p-[24px]">
          <div>
            <h1 className="mb-[5px] text-[26px] leading-tight font-black tracking-tight text-white">
              AUTO ID
            </h1>
            <p className="mb-[24px] text-[11px] text-[#77777C]">WebGPU Transformer Engine</p>

            <p className="mb-[10px] text-[10px] font-bold tracking-wider text-[#66666B]">
              OUTPUT SETTINGS
            </p>

            <select
              aria-label="Print Layout"
              value={layout}
              onChange={(e) => setLayout(e.target.value as PrintLayout)}
              className="mb-[12px] h-[36px] w-full cursor-pointer border border-[#333338] bg-white px-[10px] text-[13px] text-black outline-none"
            >
              <option value={PrintLayout.Print4x6}>Print Sheet 4x6 (6 Photos)</option>
              <option value={PrintLayout.Print4x8}>Print Sheet 4x8 (8 Photos)</option>
              <option value={PrintLayout.Print5x10}>Print Sheet 5x10 (8 Photos)</option>
              <option value={PrintLayout.Digital2x2}>Digital Single (2x2)</option>
            </select>

            <select
              aria-label="Background Color"
              value={bgColor}
              onChange={(e) => setBgColor(e.target.value as BackgroundColorOption)}
              className="mb-[20px] h-[36px] w-full cursor-pointer border border-[#333338] bg-white px-[10px] text-[13px] text-black outline-none"
            >
              <option value={BackgroundColorOption.White}>Pure White Background</option>
              <option value={BackgroundColorOption.OffWhite}>Studio Off-White Background</option>
            </select>

            <div className="mb-[20px] rounded-[4px] border border-[#333338] bg-[#222226] p-[12px]">
              <p className="text-[12px] font-bold text-[#E4E4E7]">STUDIO HAIR EDGE REFINEMENT</p>
              <p className="mt-[5px] text-[11px] leading-snug text-[#9A9AA0]">
                RMBG-1.4 Transformer + guided strand locking &amp; halo color decontamination active.
              </p>
            </div>

            <div className="mb-[18px] flex gap-2">
              <button
                type="button"
                onClick={resetManualOffsets}
                disabled={!hasImage || isProcessing}
                className="h-[32px] flex-1 cursor-pointer border border-[#333338] bg-[#222226] text-[12px] text-[#EEEEEE] transition-colors hover:bg-[#2C2C32] disabled:cursor-not-allowed disabled:opacity-50"
              >
                ⟲ Snap to AI Crop
              </button>
              <button
                type="button"
                aria-pressed={showBlueprint}
                onClick={() => setShowBlueprint((prev) => !prev)}
                disabled={!hasImage}
                title="Toggle 1 to 1 3/8 inch (25-35mm) head size guide (G)"
                className={`h-[32px] cursor-pointer border px-2.5 text-[12px] transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                  showBlueprint
                    ? 'border-[#0066FF]/60 bg-[#0066FF]/15 text-[#60A5FA] hover:bg-[#0066FF]/25'
                    : 'border-[#333338] bg-[#222226] text-[#A1A1AA] hover:bg-[#2C2C32]'
                }`}
              >
                Guide
              </button>
              {hasImage && (
                <button
                  type="button"
                  onClick={handleOpenPortrait}
                  disabled={isProcessing}
                  title="Load a different portrait (Ctrl+O)"
                  className="h-[32px] cursor-pointer border border-[#333338] bg-[#222226] px-2.5 text-[12px] text-[#EEEEEE] transition-colors hover:bg-[#2C2C32] disabled:opacity-50"
                >
                  New
                </button>
              )}
            </div>

            {/* COMPLIANCE PANEL */}
            {hasImage && compliance && (
              <div
                data-testid="compliance-panel"
                className="rounded-[4px] border border-[#252528] bg-[#1C1C1F] p-[15px]"
              >
                <div className="mb-[12px] flex items-center justify-between">
                  <span className="text-[10px] font-bold text-[#66666B]">U.S. VISA COMPLIANCE</span>
                  <span
                    className="text-[11px] font-bold"
                    style={{ color: compliance.overallPass ? '#10B981' : '#F59E0B' }}
                  >
                    {compliance.overallPass ? 'PASS' : 'ADJUST'}
                  </span>
                </div>

                {[
                  compliance.headHeight,
                  compliance.eyeLevel,
                  compliance.centering,
                  compliance.headTilt,
                ].map((item, idx) => (
                  <div
                    key={item.label}
                    className={`flex items-center justify-between ${idx < 3 ? 'mb-[10px]' : ''}`}
                  >
                    <span className="text-[12px] text-[#9A9AA0]">{item.label}</span>
                    <div className="flex items-center">
                      <span className="mr-[15px] font-mono text-[11px] text-[#E4E4E7]">
                        {item.valueText}
                      </span>
                      <span
                        className="w-[42px] text-right text-[10px] font-semibold"
                        style={{ color: item.pass ? '#10B981' : '#F59E0B' }}
                      >
                        {item.pass ? 'PASS' : 'ADJUST'}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* EXPORT ACTION */}
          <div className="mt-5">
            <p className="mb-[10px] text-center text-[11px] text-balance" style={{ color: statusColor }}>
              {statusMessage}
            </p>

            <button
              type="button"
              onClick={handleGeneratePrint}
              disabled={!hasImage || isProcessing}
              className="h-[50px] w-full cursor-pointer rounded-[4px] bg-[#0066FF] text-[14px] font-bold text-white transition-colors hover:bg-[#0055DD] disabled:cursor-not-allowed disabled:opacity-45"
            >
              GENERATE PRINT
            </button>

            {isBundledElectron && lastSavedFilePath ? (
              <button
                type="button"
                onClick={handleOpenOutputFolder}
                className="mt-[10px] h-[30px] w-full cursor-pointer bg-transparent text-[12px] text-[#1E90FF] hover:underline"
              >
                Open Output Folder
              </button>
            ) : (
              lastDownloadUrl && (
                <button
                  type="button"
                  onClick={() => triggerFallbackDownload(lastDownloadUrl, lastDownloadName)}
                  className="mt-[10px] h-[30px] w-full cursor-pointer bg-transparent text-[12px] text-[#1E90FF] hover:underline"
                >
                  Download Saved Print ({lastDownloadName})
                </button>
              )
            )}

            <p className="mt-[16px] text-right text-[10px] italic text-[#444448]">Created by Gil</p>
          </div>
        </aside>
      </div>

      {/* WINDOWS DESKTOP BOTTOM STATUS BAR */}
      <WindowsStatusBar
        layout={layout}
        hasImage={hasImage}
        zoomOffset={displayZoom}
        tiltAngle={displayTilt}
        offlineCacheState={offlineCacheState}
        swReady={swReady}
        isBundledElectron={isBundledElectron}
      />

      {/* FLOATING OFFLINE TOAST (Web/PWA only) */}
      {!isBundledElectron && <OfflineIndicator />}

      {/* WINDOWS MODAL DIALOGS */}
      <InstallGuideDialog
        open={showInstallGuide}
        onClose={() => setShowInstallGuide(false)}
        onCacheModels={cacheModelsForOffline}
        offlineReady={offlineCacheState === 'ready'}
      />
      <ShortcutsDialog open={showShortcuts} onClose={() => setShowShortcuts(false)} />
    </div>
  );
}

export default App;
