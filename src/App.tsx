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
import { VisaPhotoProcessor, type InspectionViewMode } from './services/visaPhotoProcessor';
import {
  BackgroundColorOption,
  PrintLayout,
  type ComplianceReport,
  type ProcessingRequest,
} from './types/visa';
import type { HairBrushMode } from './utils/hairMattingRefiner';
import {
  isExternalFileDrag,
  isSupportedPortraitFile,
  pickDroppedPortraitFile,
} from './utils/runtimeAssets';
import { clamp } from './utils/visaMath';

const PREF_LAYOUT_KEY = 'usvisa_pref_layout_v1';
const PREF_BG_KEY = 'usvisa_pref_bg_v1';
const PREF_BLUEPRINT_KEY = 'usvisa_pref_blueprint_v1';
const PREF_HAIR_EDGE_KEY = 'usvisa_pref_hair_edge_v1';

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

function loadSavedHairEdge(): number {
  try {
    const raw = localStorage.getItem(PREF_HAIR_EDGE_KEY);
    if (raw !== null) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) return clamp(Math.round(parsed), 0, 100);
    }
  } catch {
    // Ignore
  }
  return 50;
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
  const hairEdgeRafRef = useRef<number | null>(null);
  const hairEdgeFlushTimerRef = useRef<number | null>(null);

  const [layout, setLayout] = useState<PrintLayout>(loadSavedLayout);
  const [bgColor, setBgColor] = useState<BackgroundColorOption>(loadSavedBg);
  const [showBlueprint, setShowBlueprint] = useState<boolean>(loadSavedBlueprint);
  const [hairEdgeLevel, setHairEdgeLevel] = useState<number>(loadSavedHairEdge);
  const [hairEdgeInput, setHairEdgeInput] = useState<string>(() => String(loadSavedHairEdge()));

  const [hasImage, setHasImage] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [isComparingOriginal, setIsComparingOriginal] = useState(false);

  const [activeTool, setActiveTool] = useState<'pan' | 'refine-hair'>('pan');
  const [brushMode, setBrushMode] = useState<HairBrushMode>('refine');
  const [brushSizePx, setBrushSizePx] = useState<number>(32);
  const [brushFeather, setBrushFeather] = useState<number>(60);
  const [brushStrength, setBrushStrength] = useState<number>(85);
  const [inspectionView, setInspectionView] = useState<InspectionViewMode>('visa');
  const [brushUndoCount, setBrushUndoCount] = useState<number>(0);
  const [brushRedoCount, setBrushRedoCount] = useState<number>(0);
  const [isAltDown, setIsAltDown] = useState<boolean>(false);
  const [brushCursor, setBrushCursor] = useState<{
    x: number;
    y: number;
    visible: boolean;
    boxSize: number;
  }>({ x: 0, y: 0, visible: false, boxSize: 600 });

  const {
    cacheState: offlineCacheState,
    progressText: offlineProgressText,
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

  const [statusMessage, setStatusMessage] = useState('');
  const [statusTone, setStatusTone] = useState<'neutral' | 'success' | 'warning' | 'error'>('neutral');
  const [compliance, setCompliance] = useState<ComplianceReport | null>(null);
  const [displayZoom, setDisplayZoom] = useState(0);
  const [displayTilt, setDisplayTilt] = useState(0);

  const panXRef = useRef(0);
  const panYRef = useRef(0);
  const zoomScaleRef = useRef(0);
  const tiltAngleRef = useRef(0);
  const isDraggingRef = useRef(false);
  const isRightPanningRef = useRef(false);
  const dragStartRef = useRef({ x: 0, y: 0 });
  const isShiftDownRef = useRef(false);
  const isAltDownRef = useRef(false);
  const isComparingRef = useRef(false);
  const hairEdgeRef = useRef(hairEdgeLevel);
  const activeToolRef = useRef(activeTool);
  const brushModeRef = useRef(brushMode);
  const brushSizeRef = useRef(brushSizePx);
  const brushFeatherRef = useRef(brushFeather);
  const brushStrengthRef = useRef(brushStrength);
  const inspectionViewRef = useRef<InspectionViewMode>(inspectionView);
  const isPaintingBrushRef = useRef(false);
  const lastBrushCanvasPtRef = useRef<{ cx: number; cy: number } | null>(null);
  const lastCommittedBrushPtRef = useRef<{ cx: number; cy: number } | null>(null);

  const layoutRef = useRef(layout);
  const bgColorRef = useRef(bgColor);
  const isProcessingRef = useRef(isProcessing);
  const dragDepthRef = useRef(0);
  layoutRef.current = layout;
  bgColorRef.current = bgColor;
  isProcessingRef.current = isProcessing;
  hairEdgeRef.current = hairEdgeLevel;
  activeToolRef.current = activeTool;
  brushModeRef.current = brushMode;
  brushSizeRef.current = brushSizePx;
  brushFeatherRef.current = brushFeather;
  brushStrengthRef.current = brushStrength;
  inspectionViewRef.current = inspectionView;

  // Persist user preferences locally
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

  const persistHairEdge = useCallback((value: number) => {
    try {
      localStorage.setItem(PREF_HAIR_EDGE_KEY, String(value));
    } catch {
      // Ignore
    }
  }, []);

  // Surface offline caching progress only while active or failed
  useEffect(() => {
    if (offlineCacheState === 'caching' && offlineProgressText) {
      setStatusMessage(offlineProgressText);
      setStatusTone('warning');
    } else if (offlineCacheState === 'ready' && offlineProgressText) {
      setStatusMessage(offlineProgressText);
      setStatusTone('success');
    } else if (offlineCacheState === 'error' && offlineProgressText) {
      setStatusMessage(offlineProgressText);
      setStatusTone('warning');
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
    proc.renderToCanvas(canvas, req, true, {
      showOriginal: isComparingRef.current,
      inspectionView: activeToolRef.current === 'refine-hair' ? inspectionViewRef.current : 'visa',
    });
    setCompliance(proc.computeCompliance(req));
    setDisplayZoom(zoomScaleRef.current);
    setDisplayTilt(tiltAngleRef.current);
  }, [getCurrentRequest]);

  const setComparing = useCallback(
    (active: boolean) => {
      if (isComparingRef.current === active) return;
      isComparingRef.current = active;
      setIsComparingOriginal(active);
      triggerLiveRender();
    },
    [triggerLiveRender]
  );

  useEffect(() => {
    if (hasImage) {
      triggerLiveRender();
    }
  }, [bgColor, layout, inspectionView, activeTool, hasImage, triggerLiveRender]);

  useEffect(() => {
    return () => {
      if (lastDownloadUrl) URL.revokeObjectURL(lastDownloadUrl);
      if (hairEdgeRafRef.current !== null) cancelAnimationFrame(hairEdgeRafRef.current);
      if (hairEdgeFlushTimerRef.current !== null) window.clearTimeout(hairEdgeFlushTimerRef.current);
    };
  }, [lastDownloadUrl]);

  const flushHairEdgeCommit = useCallback(() => {
    if (hairEdgeFlushTimerRef.current !== null) {
      window.clearTimeout(hairEdgeFlushTimerRef.current);
      hairEdgeFlushTimerRef.current = null;
    }
    persistHairEdge(hairEdgeRef.current);
    if (processorRef.current.isInitialized()) {
      processorRef.current.flushFullResHairRefinement();
    }
  }, [persistHairEdge]);

  const scheduleHairEdgePreview = useCallback(
    (clamped: number, previewOnly: boolean) => {
      if (!processorRef.current.isInitialized()) return;

      if (hairEdgeRafRef.current === null) {
        hairEdgeRafRef.current = requestAnimationFrame(() => {
          hairEdgeRafRef.current = null;
          const proc = processorRef.current;
          const canvas = previewCanvasRef.current;
          if (!proc.isInitialized() || !canvas) return;
          proc.reapplyHairRefinement(hairEdgeRef.current, { previewOnly });
          proc.renderToCanvas(canvas, getCurrentRequest(), true, {
            showOriginal: isComparingRef.current,
            inspectionView:
              activeToolRef.current === 'refine-hair' ? inspectionViewRef.current : 'visa',
          });
        });
      }

      if (hairEdgeFlushTimerRef.current !== null) {
        window.clearTimeout(hairEdgeFlushTimerRef.current);
      }
      hairEdgeFlushTimerRef.current = window.setTimeout(() => {
        hairEdgeFlushTimerRef.current = null;
        persistHairEdge(clamped);
        if (processorRef.current.isInitialized()) {
          processorRef.current.flushFullResHairRefinement();
        }
      }, 150);
    },
    [getCurrentRequest, persistHairEdge]
  );

  const handleHairEdgeChange = useCallback(
    (nextLevel: number, options?: { syncInput?: boolean; previewOnly?: boolean }) => {
      const clamped = clamp(Math.round(nextLevel), 0, 100);
      setHairEdgeLevel(clamped);
      hairEdgeRef.current = clamped;
      if (options?.syncInput !== false) {
        setHairEdgeInput(String(clamped));
      }
      scheduleHairEdgePreview(clamped, options?.previewOnly ?? true);
    },
    [scheduleHairEdgePreview]
  );

  const handleHairEdgeInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const digitsOnly = e.target.value.replace(/[^0-9]/g, '').slice(0, 3);
      setHairEdgeInput(digitsOnly);
      if (digitsOnly === '') return;
      const parsed = Number.parseInt(digitsOnly, 10);
      if (Number.isFinite(parsed)) {
        handleHairEdgeChange(parsed, { syncInput: false, previewOnly: true });
      }
    },
    [handleHairEdgeChange]
  );

  const commitHairEdgeInput = useCallback(() => {
    const trimmed = hairEdgeInput.trim();
    if (trimmed === '') {
      setHairEdgeInput(String(hairEdgeRef.current));
      flushHairEdgeCommit();
      return;
    }
    const parsed = Number.parseInt(trimmed, 10);
    const clamped = Number.isFinite(parsed) ? clamp(parsed, 0, 100) : hairEdgeRef.current;
    setHairEdgeLevel(clamped);
    hairEdgeRef.current = clamped;
    setHairEdgeInput(String(clamped));

    if (hairEdgeRafRef.current !== null) {
      cancelAnimationFrame(hairEdgeRafRef.current);
      hairEdgeRafRef.current = null;
    }
    if (processorRef.current.isInitialized()) {
      processorRef.current.reapplyHairRefinement(clamped, { previewOnly: false });
      const canvas = previewCanvasRef.current;
      if (canvas) {
        processorRef.current.renderToCanvas(canvas, getCurrentRequest(), true, {
          showOriginal: isComparingRef.current,
          inspectionView:
            activeToolRef.current === 'refine-hair' ? inspectionViewRef.current : 'visa',
        });
      }
    }
    flushHairEdgeCommit();
  }, [flushHairEdgeCommit, getCurrentRequest, hairEdgeInput]);

  const handleHairEdgeInputKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitHairEdgeInput();
        e.currentTarget.blur();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        setHairEdgeInput(String(hairEdgeRef.current));
        e.currentTarget.blur();
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const step = e.shiftKey ? 5 : 1;
        const delta = e.key === 'ArrowUp' ? step : -step;
        handleHairEdgeChange(hairEdgeRef.current + delta, { syncInput: true, previewOnly: true });
      }
    },
    [commitHairEdgeInput, handleHairEdgeChange]
  );

  const applyAutoSnap = useCallback(
    (announce = true) => {
      const proc = processorRef.current;
      if (!proc.isInitialized()) return;
      const snap = proc.computeAutoSnap();
      panXRef.current = snap.panX;
      panYRef.current = snap.panY;
      zoomScaleRef.current = snap.zoomOffset;
      tiltAngleRef.current = snap.tilt;
      setDisplayZoom(snap.zoomOffset);
      setDisplayTilt(snap.tilt);
      triggerLiveRender();
      if (announce) {
        setStatusMessage('Auto-snapped to U.S. Visa 2×2 spec.');
        setStatusTone('success');
      }
    },
    [triggerLiveRender]
  );

  const adjustZoom = useCallback(
    (delta: number) => {
      if (!processorRef.current.isInitialized()) return;
      zoomScaleRef.current = clamp(zoomScaleRef.current + delta, -40, 80);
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

  const exitRefineHairTool = useCallback(() => {
    activeToolRef.current = 'pan';
    inspectionViewRef.current = 'visa';
    setActiveTool('pan');
    setInspectionView('visa');
    setBrushCursor((c) => (c.visible ? { ...c, visible: false } : c));
    lastCommittedBrushPtRef.current = null;
  }, []);

  const toggleRefineHairTool = useCallback(() => {
    if (!processorRef.current.isInitialized()) return;
    if (activeToolRef.current === 'refine-hair') {
      exitRefineHairTool();
    } else {
      activeToolRef.current = 'refine-hair';
      setActiveTool('refine-hair');
    }
  }, [exitRefineHairTool]);

  const cycleInspectionView = useCallback(() => {
    setInspectionView((prev) => {
      const next: InspectionViewMode =
        prev === 'visa' ? 'dark' : prev === 'dark' ? 'overlay' : 'visa';
      inspectionViewRef.current = next;
      return next;
    });
  }, []);

  const handleUndoBrush = useCallback(() => {
    const proc = processorRef.current;
    if (!proc.isInitialized()) return;
    const history = proc.undoBrushStroke(hairEdgeRef.current);
    setBrushUndoCount(history.undoCount);
    setBrushRedoCount(history.redoCount);
    triggerLiveRender();
  }, [triggerLiveRender]);

  const handleRedoBrush = useCallback(() => {
    const proc = processorRef.current;
    if (!proc.isInitialized()) return;
    const history = proc.redoBrushStroke(hairEdgeRef.current);
    setBrushUndoCount(history.undoCount);
    setBrushRedoCount(history.redoCount);
    triggerLiveRender();
  }, [triggerLiveRender]);

  const handleResetBrush = useCallback(() => {
    const proc = processorRef.current;
    if (!proc.isInitialized()) return;
    const history = proc.resetBrushStrokes(hairEdgeRef.current);
    setBrushUndoCount(history.undoCount);
    setBrushRedoCount(history.redoCount);
    lastCommittedBrushPtRef.current = null;
    triggerLiveRender();
  }, [triggerLiveRender]);

  const handleFileSelection = useCallback(
    async (file: File | undefined) => {
      if (!file) return;
      if (!isSupportedPortraitFile(file)) {
        setStatusMessage('Unsupported file. Drop a JPEG, PNG, or WebP portrait.');
        setStatusTone('error');
        return;
      }

      setLastFileName(stripExtension(file.name));
      setLastSavedFilePath(null);
      setComparing(false);
      exitRefineHairTool();
      setBrushUndoCount(0);
      setBrushRedoCount(0);
      isPaintingBrushRef.current = false;
      isRightPanningRef.current = false;
      lastBrushCanvasPtRef.current = null;
      lastCommittedBrushPtRef.current = null;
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
      setStatusMessage('Removing background...');
      setStatusTone('warning');

      try {
        const originalImg = await loadImageFromFile(file);

        const faceMetricsPromise = detectFaceMetrics(originalImg);
        const [extraction, initialFaceMetrics] = await Promise.all([
          extractBackground(
            file,
            originalImg,
            (msg) => {
              setStatusMessage(msg);
              setStatusTone('warning');
            },
            hairEdgeRef.current,
            faceMetricsPromise
          ),
          faceMetricsPromise,
        ]);

        let faceMetrics = initialFaceMetrics;
        if (!faceMetrics.faceFound) {
          const retryMetrics = await detectFaceMetrics(extraction.canvas, { fillWhiteBg: true });
          if (retryMetrics.faceFound) {
            const origW = originalImg.naturalWidth || originalImg.width;
            const origH = originalImg.naturalHeight || originalImg.height;
            const extW = extraction.canvas.width || origW;
            const extH = extraction.canvas.height || origH;
            const invScaleX = extW > 0 ? origW / extW : 1;
            const invScaleY = extH > 0 ? origH / extH : 1;
            faceMetrics = {
              ...retryMetrics,
              eyeX: retryMetrics.eyeX * invScaleX,
              eyeY: retryMetrics.eyeY * invScaleY,
              chinY: retryMetrics.chinY * invScaleY,
              foreheadTopX:
                retryMetrics.foreheadTopX !== undefined
                  ? retryMetrics.foreheadTopX * invScaleX
                  : undefined,
              foreheadTopY:
                retryMetrics.foreheadTopY !== undefined
                  ? retryMetrics.foreheadTopY * invScaleY
                  : undefined,
              faceCenterX:
                retryMetrics.faceCenterX !== undefined
                  ? retryMetrics.faceCenterX * invScaleX
                  : undefined,
              faceWidth:
                retryMetrics.faceWidth !== undefined
                  ? retryMetrics.faceWidth * invScaleX
                  : undefined,
            };
          }
        }

        if (!extraction.usedFallback) {
          markOfflineModelsReady();
        }

        processorRef.current.initializeMasterFile(originalImg, extraction, faceMetrics);
        applyAutoSnap(false);

        setHasImage(true);
        setStatusMessage(
          faceMetrics.faceFound
            ? 'Auto-snapped. Drag to pan, scroll to zoom.'
            : 'Ready. Drag to pan, scroll to zoom.'
        );
        setStatusTone('success');

        requestAnimationFrame(() => {
          triggerLiveRender();
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Could not process portrait';
        setStatusMessage(`Processing failed: ${message}`);
        setStatusTone('error');
        setHasImage(false);
      } finally {
        setIsProcessing(false);
      }
    },
    [applyAutoSnap, exitRefineHairTool, lastDownloadUrl, markOfflineModelsReady, setComparing, triggerLiveRender]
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
      setStatusTone('neutral');
      return;
    }

    setIsProcessing(true);
    setStatusMessage('Exporting 600 DPI JPEG...');
    setStatusTone('neutral');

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
        setStatusTone('neutral');
        return;
      }

      if (outcome.status === 'saved-electron') {
        if (lastDownloadUrl) {
          URL.revokeObjectURL(lastDownloadUrl);
          setLastDownloadUrl(null);
        }
        setLastSavedFilePath(outcome.filePath ?? null);
        setStatusMessage('Saved 600 DPI print.');
        setStatusTone('success');
        return;
      }

      if (lastDownloadUrl) {
        URL.revokeObjectURL(lastDownloadUrl);
      }
      const url = URL.createObjectURL(blob);
      setLastDownloadUrl(url);
      setLastDownloadName(filename);

      setStatusMessage(outcome.status === 'saved-native' ? 'Saved 600 DPI print.' : 'Export complete.');
      setStatusTone('success');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Export failed';
      setStatusMessage(`Error: ${message}`);
      setStatusTone('error');
    } finally {
      setIsProcessing(false);
    }
  }, [getCurrentRequest, hasImage, isProcessing, lastDownloadUrl, lastFileName]);

  const handleOpenOutputFolder = useCallback(() => {
    if (!lastSavedFilePath) return;
    void revealSavedFileInExplorer(lastSavedFilePath);
  }, [lastSavedFilePath]);

  // Desktop keyboard shortcuts (including Hold Space compare & Photoshop brush controls)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift') isShiftDownRef.current = true;
      if (e.key === 'Alt') {
        isAltDownRef.current = true;
        setIsAltDown(true);
      }

      const target = e.target as HTMLElement | null;
      const isFormField =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'SELECT' ||
          target.tagName === 'TEXTAREA');

      const lowerKey = e.key.toLowerCase();

      if ((e.ctrlKey || e.metaKey) && lowerKey === 'o') {
        e.preventDefault();
        void handleOpenPortrait();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && lowerKey === 's') {
        e.preventDefault();
        void handleGeneratePrint();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && lowerKey === 'z' && !e.shiftKey) {
        if (
          !isFormField &&
          !showInstallGuide &&
          !showShortcuts &&
          processorRef.current.getBrushHistoryState().undoCount > 0
        ) {
          e.preventDefault();
          handleUndoBrush();
          return;
        }
      }
      if (
        (e.ctrlKey || e.metaKey) &&
        ((lowerKey === 'z' && e.shiftKey) || (lowerKey === 'y' && !e.shiftKey))
      ) {
        if (
          !isFormField &&
          !showInstallGuide &&
          !showShortcuts &&
          processorRef.current.getBrushHistoryState().redoCount > 0
        ) {
          e.preventDefault();
          handleRedoBrush();
          return;
        }
      }
      if (isFormField || showInstallGuide || showShortcuts) return;

      if (e.key === 'Escape' && activeToolRef.current === 'refine-hair') {
        e.preventDefault();
        exitRefineHairTool();
        return;
      }

      if (e.code === 'Space' && processorRef.current.isInitialized()) {
        e.preventDefault();
        if (!e.repeat) {
          setComparing(true);
        }
        return;
      }

      const isBracketLeft = e.code === 'BracketLeft' || e.key === '[' || e.key === '{';
      const isBracketRight = e.code === 'BracketRight' || e.key === ']' || e.key === '}';

      if (
        activeToolRef.current === 'refine-hair' &&
        processorRef.current.isInitialized() &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey
      ) {
        if (e.key === '1') {
          e.preventDefault();
          setBrushMode('refine');
          return;
        }
        if (e.key === '2') {
          e.preventDefault();
          setBrushMode('restore');
          return;
        }
        if (e.key === '3') {
          e.preventDefault();
          setBrushMode('erase');
          return;
        }
        if (lowerKey === 'v') {
          e.preventDefault();
          cycleInspectionView();
          return;
        }
      }

      if (lowerKey === 'b' && !e.ctrlKey && !e.metaKey && !e.altKey && processorRef.current.isInitialized()) {
        e.preventDefault();
        toggleRefineHairTool();
      } else if (lowerKey === 'g') {
        e.preventDefault();
        setShowBlueprint((prev) => !prev);
      } else if (lowerKey === 'r' && processorRef.current.isInitialized()) {
        e.preventDefault();
        applyAutoSnap();
      } else if ((e.key === '+' || e.key === '=') && processorRef.current.isInitialized()) {
        e.preventDefault();
        adjustZoom(2);
      } else if (e.key === '-' && processorRef.current.isInitialized()) {
        e.preventDefault();
        adjustZoom(-2);
      } else if (isBracketLeft && processorRef.current.isInitialized()) {
        e.preventDefault();
        if (activeToolRef.current === 'refine-hair') {
          if (e.shiftKey) {
            setBrushFeather((prev) => clamp(prev - 10, 0, 100));
          } else {
            setBrushSizePx((prev) => clamp(prev - 4, 6, 120));
          }
        } else {
          adjustTilt(-0.5);
        }
      } else if (isBracketRight && processorRef.current.isInitialized()) {
        e.preventDefault();
        if (activeToolRef.current === 'refine-hair') {
          if (e.shiftKey) {
            setBrushFeather((prev) => clamp(prev + 10, 0, 100));
          } else {
            setBrushSizePx((prev) => clamp(prev + 4, 6, 120));
          }
        } else {
          adjustTilt(0.5);
        }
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
      if (e.key === 'Alt') {
        isAltDownRef.current = false;
        setIsAltDown(false);
      }
      if (e.code === 'Space') {
        setComparing(false);
      }
    };

    const onBlur = () => {
      isShiftDownRef.current = false;
      isAltDownRef.current = false;
      setIsAltDown(false);
      setComparing(false);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [
    adjustTilt,
    adjustZoom,
    applyAutoSnap,
    cycleInspectionView,
    exitRefineHairTool,
    handleGeneratePrint,
    handleOpenPortrait,
    handleRedoBrush,
    handleUndoBrush,
    setComparing,
    showInstallGuide,
    showShortcuts,
    toggleRefineHairTool,
    triggerLiveRender,
  ]);

  // Full-window drag-and-drop so portraits can be dropped anywhere on the desktop/web app
  useEffect(() => {
    const handleWindowDragEnter = (e: DragEvent) => {
      if (!isExternalFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setIsDragOver(true);
    };

    const handleWindowDragOver = (e: DragEvent) => {
      if (!isExternalFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = isProcessingRef.current ? 'none' : 'copy';
      }
      setIsDragOver(true);
    };

    const handleWindowDragLeave = (e: DragEvent) => {
      if (!isExternalFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setIsDragOver(false);
      }
    };

    const handleWindowDrop = (e: DragEvent) => {
      const hasExternalFiles = isExternalFileDrag(e.dataTransfer);
      if (hasExternalFiles) {
        e.preventDefault();
      }
      dragDepthRef.current = 0;
      setIsDragOver(false);
      if (!hasExternalFiles || isProcessingRef.current) return;
      const dropped = pickDroppedPortraitFile(e.dataTransfer?.files);
      if (dropped) {
        void handleFileSelection(dropped);
      }
    };

    const handleWindowBlur = () => {
      dragDepthRef.current = 0;
      setIsDragOver(false);
    };

    window.addEventListener('dragenter', handleWindowDragEnter);
    window.addEventListener('dragover', handleWindowDragOver);
    window.addEventListener('dragleave', handleWindowDragLeave);
    window.addEventListener('drop', handleWindowDrop);
    window.addEventListener('blur', handleWindowBlur);

    return () => {
      window.removeEventListener('dragenter', handleWindowDragEnter);
      window.removeEventListener('dragover', handleWindowDragOver);
      window.removeEventListener('dragleave', handleWindowDragLeave);
      window.removeEventListener('drop', handleWindowDrop);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [handleFileSelection]);

  const getCanvasPointerMetrics = (clientX: number, clientY: number) => {
    const rect = canvasBoxRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    const localX = clientX - rect.left;
    const localY = clientY - rect.top;
    return {
      cx: (localX / rect.width) * 600,
      cy: (localY / rect.height) * 600,
      localX,
      localY,
      boxSize: rect.width,
    };
  };

  const renderPreviewFrameImmediate = () => {
    const proc = processorRef.current;
    const canvas = previewCanvasRef.current;
    if (!proc.isInitialized() || !canvas) return;
    proc.renderToCanvas(canvas, getCurrentRequest(), true, {
      showOriginal: isComparingRef.current,
      inspectionView: activeToolRef.current === 'refine-hair' ? inspectionViewRef.current : 'visa',
    });
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!hasImage) return;

    if (activeToolRef.current === 'refine-hair') {
      // Right-click or Middle-click drag temporarily pans while zoomed in during Brush Mode
      if (e.button === 1 || e.button === 2) {
        e.preventDefault();
        isDraggingRef.current = true;
        isRightPanningRef.current = true;
        dragStartRef.current = { x: e.clientX, y: e.clientY };
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }

      if (e.button !== 0 || isComparingRef.current) return;
      const pt = getCanvasPointerMetrics(e.clientX, e.clientY);
      if (!pt) return;
      const startPt =
        e.shiftKey && lastCommittedBrushPtRef.current
          ? lastCommittedBrushPtRef.current
          : { cx: pt.cx, cy: pt.cy };
      isPaintingBrushRef.current = true;
      lastBrushCanvasPtRef.current = { cx: pt.cx, cy: pt.cy };
      lastCommittedBrushPtRef.current = { cx: pt.cx, cy: pt.cy };
      setBrushCursor({ x: pt.localX, y: pt.localY, visible: true, boxSize: pt.boxSize });
      e.currentTarget.setPointerCapture(e.pointerId);

      processorRef.current.beginBrushStroke();
      processorRef.current.paintBrushSegment(
        getCurrentRequest(),
        startPt.cx,
        startPt.cy,
        pt.cx,
        pt.cy,
        brushSizeRef.current,
        {
          mode: brushModeRef.current,
          feather: brushFeatherRef.current,
          strength: brushStrengthRef.current,
          altInvert: e.altKey || isAltDownRef.current,
        },
        hairEdgeRef.current
      );
      renderPreviewFrameImmediate();
      return;
    }

    if (e.button !== 0) return;
    isDraggingRef.current = true;
    dragStartRef.current = { x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!hasImage) return;

    if (isRightPanningRef.current && isDraggingRef.current) {
      const rect = canvasBoxRef.current?.getBoundingClientRect();
      const boxSize = rect ? rect.width : 600;
      const dx = e.clientX - dragStartRef.current.x;
      const dy = e.clientY - dragStartRef.current.y;
      panXRef.current += (dx / boxSize) * 100.0;
      panYRef.current += (dy / boxSize) * 100.0;
      dragStartRef.current = { x: e.clientX, y: e.clientY };
      const pt = getCanvasPointerMetrics(e.clientX, e.clientY);
      if (pt) {
        setBrushCursor({ x: pt.localX, y: pt.localY, visible: true, boxSize: pt.boxSize });
      }
      triggerLiveRender();
      return;
    }

    if (activeToolRef.current === 'refine-hair') {
      const pt = getCanvasPointerMetrics(e.clientX, e.clientY);
      if (!pt) return;
      setBrushCursor({ x: pt.localX, y: pt.localY, visible: true, boxSize: pt.boxSize });

      if (!isPaintingBrushRef.current || isComparingRef.current) return;
      const prev = lastBrushCanvasPtRef.current ?? { cx: pt.cx, cy: pt.cy };
      lastBrushCanvasPtRef.current = { cx: pt.cx, cy: pt.cy };
      lastCommittedBrushPtRef.current = { cx: pt.cx, cy: pt.cy };

      const changed = processorRef.current.paintBrushSegment(
        getCurrentRequest(),
        prev.cx,
        prev.cy,
        pt.cx,
        pt.cy,
        brushSizeRef.current,
        {
          mode: brushModeRef.current,
          feather: brushFeatherRef.current,
          strength: brushStrengthRef.current,
          altInvert: e.altKey || isAltDownRef.current,
        },
        hairEdgeRef.current
      );
      if (changed) {
        renderPreviewFrameImmediate();
      }
      return;
    }

    if (!isDraggingRef.current) return;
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
    if (isRightPanningRef.current) {
      isRightPanningRef.current = false;
      isDraggingRef.current = false;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      triggerLiveRender();
      return;
    }

    if (isPaintingBrushRef.current) {
      isPaintingBrushRef.current = false;
      lastBrushCanvasPtRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      const history = processorRef.current.endBrushStroke(hairEdgeRef.current);
      setBrushUndoCount(history.undoCount);
      setBrushRedoCount(history.redoCount);
      renderPreviewFrameImmediate();
      return;
    }

    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    triggerLiveRender();
  };

  const onPointerLeave = () => {
    if (activeToolRef.current === 'refine-hair' && !isPaintingBrushRef.current) {
      setBrushCursor((c) => (c.visible ? { ...c, visible: false } : c));
    }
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
        zoomScaleRef.current = clamp(zoomScaleRef.current + zoomDelta, -40, 80);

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

  const canvasBgHex =
    activeTool === 'refine-hair' && (inspectionView === 'dark' || inspectionView === 'overlay')
      ? '#121216'
      : bgColor === BackgroundColorOption.White
        ? '#FFFFFF'
        : '#F2F2F2';
  const effectiveBrushAction: 'refine' | 'unrefine' | 'restore' | 'erase' =
    brushMode === 'refine'
      ? isAltDown
        ? 'unrefine'
        : 'refine'
      : brushMode === 'restore'
        ? isAltDown
          ? 'erase'
          : 'restore'
        : isAltDown
          ? 'restore'
          : 'erase';
  const featherCorePercent = Math.max(12, Math.round((1 - (brushFeather / 100) * 0.9) * 100));
  const statusToneClass =
    statusTone === 'success'
      ? 'text-[#34D399]'
      : statusTone === 'warning'
        ? 'text-[#FBBF24]'
        : statusTone === 'error'
          ? 'text-[#F87171]'
          : 'text-[#8E8E96]';

  return (
    <div
      data-has-image={hasImage ? 'true' : 'false'}
      className="relative flex h-screen w-screen flex-col overflow-hidden bg-[#121214] text-[#F4F4F5] select-none"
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

      {/* CLEAN MENU BAR */}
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
        onSnapAuto={() => applyAutoSnap()}
        onAdjustZoom={adjustZoom}
        onAdjustTilt={adjustTilt}
        onToggleBlueprint={() => setShowBlueprint((prev) => !prev)}
        onChangeBgColor={setBgColor}
      />

      {/* MAIN WORKSPACE */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* LEFT VIEWPORT */}
        <main className="relative flex flex-1 flex-col items-center justify-center bg-[#0B0B0D] p-6">
          {(isProcessing || offlineCacheState === 'caching') && (
            <div className="absolute top-0 right-0 left-0 h-[2px] overflow-hidden bg-transparent">
              <div className="animate-indeterminate h-full w-1/3 bg-[#0066FF]" />
            </div>
          )}

          {hasImage && (
            <p className="absolute top-[12px] text-center text-[11px] text-[#66666E]">
              {activeTool === 'refine-hair'
                ? 'Drag: Brush · Alt: Invert · Shift+Click: Line · Right-Drag: Pan · [ / ]: Size · V: View'
                : 'Drag: Pan · Scroll: Zoom · Shift+Scroll: Tilt · Space: Compare · B: Refine Hair'}
            </p>
          )}

          <div
            ref={canvasBoxRef}
            data-testid="visa-canvas-container"
            onContextMenu={(e) => {
              if (activeToolRef.current === 'refine-hair') {
                e.preventDefault();
              }
            }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onPointerLeave={onPointerLeave}
            style={{
              backgroundColor: hasImage ? canvasBgHex : '#141418',
              borderColor: isDragOver ? '#0066FF' : hasImage ? 'transparent' : '#26262C',
            }}
            className={`relative aspect-square w-full max-w-[600px] max-h-[calc(100vh-132px)] overflow-hidden rounded-[3px] border transition-colors ${
              hasImage
                ? activeTool === 'refine-hair'
                  ? 'cursor-none'
                  : 'cursor-grab active:cursor-grabbing'
                : 'border-dashed'
            }`}
          >
            {!hasImage && (
              <div className="flex h-full w-full flex-col items-center justify-center px-6 text-center">
                <svg
                  width="44"
                  height="44"
                  viewBox="0 0 44 44"
                  fill="none"
                  aria-hidden="true"
                  className="mb-4 text-[#6B6B76]"
                >
                  <rect
                    x="5"
                    y="5"
                    width="34"
                    height="34"
                    rx="4"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  />
                  <circle cx="22" cy="18" r="5.5" stroke="currentColor" strokeWidth="1.5" />
                  <path
                    d="M12.5 34.5C14.2 29.8 17.7 27.5 22 27.5C26.3 27.5 29.8 29.8 31.5 34.5"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                  />
                </svg>
                <p className="text-[15px] font-medium text-[#D4D4D8]">Drop portrait here</p>
                <p className="mt-1 text-[12px] text-[#787882]">JPEG, PNG, or WebP</p>
                <button
                  type="button"
                  onClick={handleOpenPortrait}
                  disabled={isProcessing}
                  className="mt-5 h-[34px] cursor-pointer rounded-[4px] border border-[#32323A] bg-[#1E1E23] px-4 text-[12px] font-medium text-[#F4F4F5] transition-colors hover:bg-[#282830] disabled:opacity-50"
                >
                  Open Portrait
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

            {hasImage && isComparingOriginal && (
              <div
                data-testid="compare-original-indicator"
                className="pointer-events-none absolute top-3 left-3 rounded-[3px] bg-black/75 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-xs"
              >
                Original
              </div>
            )}

            {hasImage && showBlueprint && !isComparingOriginal && (
              <VisaBlueprintOverlay
                headHeightPass={compliance?.headHeight.pass}
                eyeLevelPass={compliance?.eyeLevel.pass}
              />
            )}

            {hasImage &&
              activeTool === 'refine-hair' &&
              !isComparingOriginal &&
              brushCursor.visible && (
                <div
                  data-testid="brush-reticle"
                  data-effective-mode={effectiveBrushAction}
                  style={{
                    left: `${brushCursor.x}px`,
                    top: `${brushCursor.y}px`,
                    width: `${Math.max(8, brushSizePx * (brushCursor.boxSize / 600))}px`,
                    height: `${Math.max(8, brushSizePx * (brushCursor.boxSize / 600))}px`,
                  }}
                  className={`pointer-events-none absolute flex -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border shadow-[0_0_0_1px_rgba(0,0,0,0.85),inset_0_0_0_1px_rgba(0,0,0,0.55)] ${
                    effectiveBrushAction === 'restore'
                      ? 'border-[#6EE7B7]'
                      : effectiveBrushAction === 'erase'
                        ? 'border-[#FCA5A5]'
                        : effectiveBrushAction === 'unrefine'
                          ? 'border-[#FCD34D]'
                          : 'border-white/95'
                  }`}
                >
                  <div
                    style={{
                      width: `${featherCorePercent}%`,
                      height: `${featherCorePercent}%`,
                    }}
                    className="rounded-full border border-dashed border-white/60 shadow-[0_0_0_1px_rgba(0,0,0,0.4)]"
                  />
                  <span className="absolute font-mono text-[10px] leading-none font-bold text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.95)]">
                    {effectiveBrushAction === 'restore'
                      ? '+'
                      : effectiveBrushAction === 'erase'
                        ? '−'
                        : effectiveBrushAction === 'unrefine'
                          ? '↺'
                          : '·'}
                  </span>
                </div>
              )}
          </div>
        </main>

        {/* RIGHT STUDIO SIDEBAR */}
        <aside className="flex w-[304px] shrink-0 flex-col overflow-hidden border-l border-[#232327] bg-[#161619]">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
            <div>
              <h1 className="text-[15px] font-semibold tracking-tight text-[#F4F4F5]">
                Photo Settings
              </h1>
            </div>

            {/* OUTPUT CONTROLS */}
            <div className="space-y-3">
              <div>
                <label
                  htmlFor="print-layout-select"
                  className="mb-1.5 block text-[11px] font-medium text-[#9A9AA3]"
                >
                  Print Layout
                </label>
                <select
                  id="print-layout-select"
                  aria-label="Print Layout"
                  value={layout}
                  onChange={(e) => setLayout(e.target.value as PrintLayout)}
                  className="h-[34px] w-full cursor-pointer rounded-[4px] border border-[#2E2E35] bg-[#1F1F24] px-2.5 text-[12.5px] text-[#F4F4F5] outline-none transition-colors hover:border-[#3E3E48] focus:border-[#0066FF]"
                >
                  <option value={PrintLayout.Print4x6}>4×6 Print Sheet (6 Photos)</option>
                  <option value={PrintLayout.Print4x8}>4×8 Print Sheet (8 Photos)</option>
                  <option value={PrintLayout.Print5x10}>5×10 Print Sheet (8 Photos)</option>
                  <option value={PrintLayout.Digital2x2}>Digital Single (2×2&quot;)</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="bg-color-select"
                  className="mb-1.5 block text-[11px] font-medium text-[#9A9AA3]"
                >
                  Background
                </label>
                <select
                  id="bg-color-select"
                  aria-label="Background Color"
                  value={bgColor}
                  onChange={(e) => setBgColor(e.target.value as BackgroundColorOption)}
                  className="h-[34px] w-full cursor-pointer rounded-[4px] border border-[#2E2E35] bg-[#1F1F24] px-2.5 text-[12.5px] text-[#F4F4F5] outline-none transition-colors hover:border-[#3E3E48] focus:border-[#0066FF]"
                >
                  <option value={BackgroundColorOption.White}>Pure White</option>
                  <option value={BackgroundColorOption.OffWhite}>Studio Off-White</option>
                </select>
              </div>

              {/* COMPACT HAIR EDGE SLIDER + EDITABLE PERCENTAGE */}
              <div className="pt-0.5">
                <div className="mb-1.5 flex items-center justify-between">
                  <label
                    htmlFor="hair-edge-slider"
                    className="text-[11px] font-medium text-[#9A9AA3]"
                  >
                    Hair Edge
                  </label>
                  <div
                    data-testid="hair-edge-value"
                    className={`flex items-center rounded-[3px] border bg-[#1F1F24] px-1.5 py-0.5 transition-colors ${
                      !hasImage || isProcessing
                        ? 'border-[#27272D] opacity-40'
                        : 'border-[#2E2E35] hover:border-[#3E3E48] focus-within:border-[#0066FF]'
                    }`}
                  >
                    <input
                      id="hair-edge-input"
                      data-testid="hair-edge-input"
                      aria-label="Hair Edge Percentage"
                      type="text"
                      inputMode="numeric"
                      value={hairEdgeInput}
                      disabled={!hasImage || isProcessing}
                      onFocus={(e) => e.currentTarget.select()}
                      onChange={handleHairEdgeInputChange}
                      onBlur={commitHairEdgeInput}
                      onKeyDown={handleHairEdgeInputKeyDown}
                      className="w-[26px] bg-transparent text-right font-mono text-[11px] tabular-nums text-[#E4E4E7] outline-none select-text disabled:cursor-not-allowed"
                    />
                    <span className="ml-0.5 font-mono text-[11px] text-[#787882] select-none">
                      %
                    </span>
                  </div>
                </div>
                <input
                  id="hair-edge-slider"
                  data-testid="hair-edge-slider"
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={hairEdgeLevel}
                  disabled={!hasImage || isProcessing}
                  onChange={(e) =>
                    handleHairEdgeChange(Number(e.target.value), {
                      syncInput: true,
                      previewOnly: true,
                    })
                  }
                  onPointerUp={flushHairEdgeCommit}
                  onKeyUp={flushHairEdgeCommit}
                  onBlur={flushHairEdgeCommit}
                  className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-[#2A2A31] accent-[#0066FF] focus:outline-none focus-visible:ring-1 focus-visible:ring-[#0066FF]/70 disabled:cursor-not-allowed disabled:opacity-40"
                />
                <div className="mt-1 flex justify-between text-[10px] text-[#6B6B74]">
                  <span>Crisp</span>
                  <span>Balanced</span>
                  <span>Soft</span>
                </div>

                {/* REFINE HAIR BRUSH TOGGLE & INLINE STRIP */}
                <div className="mt-3 border-t border-[#232328] pt-3">
                  <button
                    type="button"
                    data-testid="refine-hair-toggle"
                    aria-pressed={activeTool === 'refine-hair'}
                    onClick={toggleRefineHairTool}
                    disabled={!hasImage || isProcessing}
                    title="Swipe over hair gaps to clear trapped background without erasing strands (B)"
                    className={`flex h-[32px] w-full cursor-pointer items-center justify-between rounded-[4px] border px-2.5 text-[12px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap ${
                      activeTool === 'refine-hair'
                        ? 'border-[#0066FF] bg-[#0066FF]/15 text-[#93C5FD]'
                        : 'border-[#2E2E35] bg-[#1F1F24] text-[#E4E4E7] hover:bg-[#282830]'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <svg
                        width="13"
                        height="13"
                        viewBox="0 0 16 16"
                        fill="none"
                        aria-hidden="true"
                      >
                        <path
                          d="M11.8 2.2a1.4 1.4 0 0 1 2 2l-5.7 5.7a2.5 2.5 0 0 1-1.2.67l-1.9.48.48-1.9a2.5 2.5 0 0 1 .67-1.2l5.65-5.75Z"
                          stroke="currentColor"
                          strokeWidth="1.35"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                        <path
                          d="M2.5 13.5c1.2 0 2.1-.6 2.5-1.5"
                          stroke="currentColor"
                          strokeWidth="1.35"
                          strokeLinecap="round"
                        />
                      </svg>
                      <span>{activeTool === 'refine-hair' ? 'Refine Hair: Active' : 'Refine Hair Brush'}</span>
                    </span>
                    <span className="font-mono text-[10px] text-[#787882]">B</span>
                  </button>

                  {activeTool === 'refine-hair' && hasImage && (
                    <div
                      data-testid="refine-hair-panel"
                      className="mt-2.5 space-y-2.5 border-t border-[#232328] pt-2.5"
                    >
                      {/* MODE SEGMENTED CONTROL */}
                      <div className="grid grid-cols-3 gap-1">
                        <button
                          type="button"
                          data-testid="brush-mode-refine"
                          aria-pressed={brushMode === 'refine'}
                          onClick={() => setBrushMode('refine')}
                          title="Smart Refine Edge matting solver for wispy hair and gaps (1 · Alt to un-refine)"
                          className={`h-[28px] cursor-pointer rounded-[4px] border text-[11px] font-medium transition-colors whitespace-nowrap ${
                            brushMode === 'refine'
                              ? 'border-[#0066FF] bg-[#0066FF]/20 text-[#93C5FD]'
                              : 'border-[#2E2E35] bg-[#1F1F24] text-[#A1A1AA] hover:bg-[#282830]'
                          }`}
                        >
                          Refine
                        </button>
                        <button
                          type="button"
                          data-testid="brush-mode-restore"
                          aria-pressed={brushMode === 'restore'}
                          onClick={() => setBrushMode('restore')}
                          title="Paint original hair or foreground back (2 · Alt to erase)"
                          className={`h-[28px] cursor-pointer rounded-[4px] border text-[11px] font-medium transition-colors whitespace-nowrap ${
                            brushMode === 'restore'
                              ? 'border-[#10B981]/80 bg-[#10B981]/15 text-[#6EE7B7]'
                              : 'border-[#2E2E35] bg-[#1F1F24] text-[#A1A1AA] hover:bg-[#282830]'
                          }`}
                        >
                          Restore
                        </button>
                        <button
                          type="button"
                          data-testid="brush-mode-erase"
                          aria-pressed={brushMode === 'erase'}
                          onClick={() => setBrushMode('erase')}
                          title="Erase stubborn background or stray artifacts (3 · Alt to restore)"
                          className={`h-[28px] cursor-pointer rounded-[4px] border text-[11px] font-medium transition-colors whitespace-nowrap ${
                            brushMode === 'erase'
                              ? 'border-[#EF4444]/80 bg-[#EF4444]/15 text-[#FCA5A5]'
                              : 'border-[#2E2E35] bg-[#1F1F24] text-[#A1A1AA] hover:bg-[#282830]'
                          }`}
                        >
                          Erase
                        </button>
                      </div>

                      {/* BRUSH PARAMETERS */}
                      <div className="space-y-2">
                        <div>
                          <div className="mb-1 flex items-center justify-between">
                            <label
                              htmlFor="brush-size-slider"
                              className="text-[11px] font-medium text-[#9A9AA3]"
                            >
                              Size
                            </label>
                            <span
                              data-testid="brush-size-value"
                              className="font-mono text-[11px] tabular-nums text-[#E4E4E7]"
                            >
                              {brushSizePx}px
                            </span>
                          </div>
                          <input
                            id="brush-size-slider"
                            data-testid="brush-size-slider"
                            type="range"
                            min={6}
                            max={120}
                            step={1}
                            value={brushSizePx}
                            onChange={(e) => setBrushSizePx(clamp(Number(e.target.value), 6, 120))}
                            className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-[#2A2A31] accent-[#0066FF] focus:outline-none focus-visible:ring-1 focus-visible:ring-[#0066FF]/70"
                          />
                        </div>

                        <div>
                          <div className="mb-1 flex items-center justify-between">
                            <label
                              htmlFor="brush-feather-slider"
                              className="text-[11px] font-medium text-[#9A9AA3]"
                            >
                              Feather
                            </label>
                            <span
                              data-testid="brush-feather-value"
                              className="font-mono text-[11px] tabular-nums text-[#E4E4E7]"
                            >
                              {brushFeather}%
                            </span>
                          </div>
                          <input
                            id="brush-feather-slider"
                            data-testid="brush-feather-slider"
                            type="range"
                            min={0}
                            max={100}
                            step={1}
                            value={brushFeather}
                            onChange={(e) => setBrushFeather(clamp(Number(e.target.value), 0, 100))}
                            className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-[#2A2A31] accent-[#0066FF] focus:outline-none focus-visible:ring-1 focus-visible:ring-[#0066FF]/70"
                          />
                        </div>

                        <div>
                          <div className="mb-1 flex items-center justify-between">
                            <label
                              htmlFor="brush-strength-slider"
                              className="text-[11px] font-medium text-[#9A9AA3]"
                            >
                              Strength
                            </label>
                            <span
                              data-testid="brush-strength-value"
                              className="font-mono text-[11px] tabular-nums text-[#E4E4E7]"
                            >
                              {brushStrength}%
                            </span>
                          </div>
                          <input
                            id="brush-strength-slider"
                            data-testid="brush-strength-slider"
                            type="range"
                            min={10}
                            max={100}
                            step={1}
                            value={brushStrength}
                            onChange={(e) => setBrushStrength(clamp(Number(e.target.value), 10, 100))}
                            className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-[#2A2A31] accent-[#0066FF] focus:outline-none focus-visible:ring-1 focus-visible:ring-[#0066FF]/70"
                          />
                        </div>
                      </div>

                      {/* MASK INSPECTION VIEW */}
                      <div>
                        <div className="mb-1 flex items-center justify-between">
                          <span className="text-[11px] font-medium text-[#9A9AA3]">Inspect View</span>
                          <span className="font-mono text-[10px] text-[#6B6B74]">V</span>
                        </div>
                        <div className="grid grid-cols-3 gap-1">
                          {(
                            [
                              ['visa', 'Visa'],
                              ['dark', 'Dark'],
                              ['overlay', 'Overlay'],
                            ] as Array<[InspectionViewMode, string]>
                          ).map(([viewKey, label]) => (
                            <button
                              key={viewKey}
                              type="button"
                              data-testid={`brush-view-${viewKey}`}
                              aria-pressed={inspectionView === viewKey}
                              onClick={() => {
                                inspectionViewRef.current = viewKey;
                                setInspectionView(viewKey);
                              }}
                              className={`h-[26px] cursor-pointer rounded-[4px] border text-[11px] font-medium transition-colors whitespace-nowrap ${
                                inspectionView === viewKey
                                  ? 'border-[#0066FF] bg-[#0066FF]/20 text-[#93C5FD]'
                                  : 'border-[#2E2E35] bg-[#1F1F24] text-[#A1A1AA] hover:bg-[#282830]'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* UNDO / REDO / RESET */}
                      <div className="grid grid-cols-3 gap-1">
                        <button
                          type="button"
                          data-testid="brush-undo-button"
                          onClick={handleUndoBrush}
                          disabled={brushUndoCount === 0}
                          title="Undo last brush stroke (Ctrl+Z)"
                          className="h-[28px] cursor-pointer rounded-[4px] border border-[#2E2E35] bg-[#1F1F24] px-1.5 text-[11px] font-medium tabular-nums text-[#E4E4E7] transition-colors hover:bg-[#282830] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
                        >
                          {brushUndoCount > 0 ? `Undo (${brushUndoCount})` : 'Undo'}
                        </button>
                        <button
                          type="button"
                          data-testid="brush-redo-button"
                          onClick={handleRedoBrush}
                          disabled={brushRedoCount === 0}
                          title="Redo brush stroke (Ctrl+Shift+Z or Ctrl+Y)"
                          className="h-[28px] cursor-pointer rounded-[4px] border border-[#2E2E35] bg-[#1F1F24] px-1.5 text-[11px] font-medium tabular-nums text-[#E4E4E7] transition-colors hover:bg-[#282830] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
                        >
                          {brushRedoCount > 0 ? `Redo (${brushRedoCount})` : 'Redo'}
                        </button>
                        <button
                          type="button"
                          data-testid="brush-reset-button"
                          onClick={handleResetBrush}
                          disabled={brushUndoCount === 0 && brushRedoCount === 0}
                          title="Clear all manual brush strokes"
                          className="h-[28px] cursor-pointer rounded-[4px] border border-[#2E2E35] bg-[#1F1F24] px-1.5 text-[11px] font-medium text-[#E4E4E7] transition-colors hover:bg-[#282830] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
                        >
                          Reset
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* QUICK ACTION BAR */}
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                data-testid="auto-snap-button"
                onClick={() => applyAutoSnap()}
                disabled={!hasImage || isProcessing}
                title="Auto-snap face to U.S. Visa 2×2 bounds (R)"
                className="h-[32px] cursor-pointer rounded-[4px] border border-[#2E2E35] bg-[#1F1F24] px-2 text-[12px] font-medium text-[#E4E4E7] transition-colors hover:bg-[#282830] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
              >
                Auto-Snap
              </button>
              <button
                type="button"
                data-testid="compare-button"
                disabled={!hasImage || isProcessing}
                onPointerDown={() => setComparing(true)}
                onPointerUp={() => setComparing(false)}
                onPointerLeave={() => setComparing(false)}
                onPointerCancel={() => setComparing(false)}
                title="Press and hold to compare original photo (Space)"
                className={`h-[32px] cursor-pointer rounded-[4px] border px-2 text-[12px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap ${
                  isComparingOriginal
                    ? 'border-[#0066FF] bg-[#0066FF]/20 text-[#93C5FD]'
                    : 'border-[#2E2E35] bg-[#1F1F24] text-[#E4E4E7] hover:bg-[#282830]'
                }`}
              >
                Hold Compare
              </button>
              <button
                type="button"
                aria-pressed={showBlueprint}
                onClick={() => setShowBlueprint((prev) => !prev)}
                disabled={!hasImage}
                title="Toggle 1 to 1 3/8 inch head-size guide (G)"
                className={`h-[32px] cursor-pointer rounded-[4px] border px-2 text-[12px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap ${
                  showBlueprint
                    ? 'border-[#0066FF]/60 bg-[#0066FF]/15 text-[#93C5FD] hover:bg-[#0066FF]/25'
                    : 'border-[#2E2E35] bg-[#1F1F24] text-[#A1A1AA] hover:bg-[#282830]'
                }`}
              >
                {showBlueprint ? 'Guide: On' : 'Guide: Off'}
              </button>
              <button
                type="button"
                onClick={handleOpenPortrait}
                disabled={isProcessing}
                title="Open a portrait photo (Ctrl+O)"
                className="h-[32px] cursor-pointer rounded-[4px] border border-[#2E2E35] bg-[#1F1F24] px-2 text-[12px] font-medium text-[#E4E4E7] transition-colors hover:bg-[#282830] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
              >
                {hasImage ? 'Replace Photo' : 'Open Photo'}
              </button>
            </div>

            {/* COMPLIANCE TABLE */}
            {hasImage && compliance && (
              <div
                data-testid="compliance-panel"
                className="rounded-[4px] border border-[#25252B] bg-[#1B1B1F] p-3.5"
              >
                <div className="mb-2.5 flex items-center justify-between border-b border-[#25252B] pb-2">
                  <span className="text-[11px] font-semibold text-[#A1A1AA]">
                    U.S. Visa Compliance
                  </span>
                  <span
                    className="font-mono text-[11px] font-semibold"
                    style={{ color: compliance.overallPass ? '#10B981' : '#F59E0B' }}
                  >
                    {compliance.overallPass ? 'PASS' : 'ADJUST'}
                  </span>
                </div>

                <div className="space-y-2">
                  {[
                    compliance.headHeight,
                    compliance.eyeLevel,
                    compliance.centering,
                    compliance.headTilt,
                  ].map((item) => (
                    <div key={item.label} className="flex items-center justify-between text-[12px]">
                      <span className="text-[#9A9AA3]">{item.label}</span>
                      <div className="flex items-center gap-3">
                        <span className="font-mono text-[11px] tabular-nums text-[#E4E4E7]">
                          {item.valueText}
                        </span>
                        <span
                          className="w-[44px] text-right font-mono text-[10px] font-semibold"
                          style={{ color: item.pass ? '#10B981' : '#F59E0B' }}
                        >
                          {item.pass ? 'PASS' : 'ADJUST'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* EXPORT ACTION */}
          <div className="shrink-0 border-t border-[#232327] bg-[#161619] px-4 py-3.5">
            {statusMessage && (
              <p className={`mb-2.5 text-center text-[11px] text-balance ${statusToneClass}`}>
                {statusMessage}
              </p>
            )}

            <button
              type="button"
              onClick={handleGeneratePrint}
              disabled={!hasImage || isProcessing}
              className="h-[42px] w-full cursor-pointer rounded-[4px] bg-[#0066FF] text-[13px] font-semibold text-white transition-colors hover:bg-[#1975FF] disabled:cursor-not-allowed disabled:opacity-40"
            >
              Generate Print
            </button>

            {isBundledElectron && lastSavedFilePath ? (
              <button
                type="button"
                onClick={handleOpenOutputFolder}
                className="mt-2 h-[28px] w-full cursor-pointer bg-transparent text-[12px] text-[#60A5FA] hover:underline"
              >
                Open Output Folder
              </button>
            ) : (
              lastDownloadUrl && (
                <button
                  type="button"
                  onClick={() => triggerFallbackDownload(lastDownloadUrl, lastDownloadName)}
                  className="mt-2 h-[28px] w-full cursor-pointer bg-transparent text-[12px] text-[#60A5FA] hover:underline"
                >
                  Download Print ({lastDownloadName})
                </button>
              )
            )}

            <p className="mt-3 text-right text-[10px] text-[#52525B]">Created by Gil</p>
          </div>
        </aside>
      </div>

      {/* QUIET BOTTOM METRICS BAR */}
      <WindowsStatusBar
        layout={layout}
        hasImage={hasImage}
        zoomOffset={displayZoom}
        tiltAngle={displayTilt}
        hairEdgeLevel={hairEdgeLevel}
        isBundledElectron={isBundledElectron}
      />

      {/* FLOATING OFFLINE TOAST (Web/PWA only) */}
      {!isBundledElectron && <OfflineIndicator />}

      {/* FULL-WINDOW DRAG-AND-DROP OVERLAY */}
      {isDragOver && (
        <div
          data-testid="window-drop-overlay"
          className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-[#0B0B0D]/75 p-5 backdrop-blur-[2px]"
        >
          <div className="flex h-full w-full items-center justify-center rounded-[8px] border-2 border-dashed border-[#0066FF] bg-[#0066FF]/[0.06]">
            <div className="rounded-[6px] border border-[#2E2E36] bg-[#16161A]/95 px-6 py-4 text-center shadow-2xl">
              <p className="text-[15px] font-semibold text-[#F4F4F5]">
                {isProcessing
                  ? 'Finishing current portrait...'
                  : hasImage
                    ? 'Drop portrait to replace'
                    : 'Drop portrait to load'}
              </p>
              <p className="mt-1 text-[12px] text-[#A1A1AA]">
                {isProcessing
                  ? 'Wait for background removal to finish before dropping another file'
                  : 'JPEG, PNG, or WebP · Drop anywhere in the window'}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* MODAL DIALOGS */}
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
