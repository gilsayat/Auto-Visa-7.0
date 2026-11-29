import {
  BackgroundColorOption,
  PrintLayout,
  type ComplianceReport,
  type DetectedFaceMetrics,
  type ProcessingRequest,
} from '../types/visa';
import {
  canvasPointToMattePoint,
  clamp,
  computeAutoSnapParams,
  computeComplianceReport,
  computeTransformParams,
  getSheetMetrics,
  patchJpegDpiBytes,
  type AutoSnapResult,
  type MasterGeometry,
} from '../utils/visaMath';
import {
  createHairBrushStrokeSession,
  type HairBrushDabOptions,
  type HairBrushStrokeSession,
} from '../utils/hairMattingRefiner';
import {
  applyPreparedMatteToSurface,
  commitSurfaceBrushHistory,
  paintBrushSegmentOnSurface,
  redoBrushOnSurface,
  resetBrushOnSurface,
  undoBrushOnSurface,
  type ExtractionResult,
  type HairMatteSurface,
} from './backgroundRemoval';

export type InspectionViewMode = 'visa' | 'dark' | 'overlay';

export interface BrushHistoryState {
  undoCount: number;
  redoCount: number;
}

interface NormalizedBrushSegment {
  x0Norm: number;
  y0Norm: number;
  x1Norm: number;
  y1Norm: number;
  radiusNormX: number;
  options: HairBrushDabOptions;
}

async function setJpegDpi(blob: Blob, dpi: number): Promise<Blob> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  patchJpegDpiBytes(bytes, dpi);
  return new Blob([bytes], { type: 'image/jpeg' });
}

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Failed to encode JPEG image.'));
      },
      'image/jpeg',
      quality
    );
  });
}

export class VisaPhotoProcessor {
  private masterOriginal: HTMLImageElement | null = null;
  private masterExtracted: HTMLCanvasElement | null = null;
  private fullSurface: HairMatteSurface | null = null;
  private previewSurface: HairMatteSurface | null = null;
  private pendingFullResEdgeLevel: number | null = null;
  private activePreviewSession: HairBrushStrokeSession | null = null;
  private activeStrokeSegments: NormalizedBrushSegment[] = [];

  private geometry: MasterGeometry = {
    eyeX: 0,
    eyeY: 0,
    hairTopY: 0,
    chinY: 0,
    faceCenterX: 0,
    detectedEyeSlopeDeg: 0,
    autoTiltDeg: 0,
    sourceWidth: 600,
    sourceHeight: 600,
  };

  public isInitialized(): boolean {
    return this.masterExtracted !== null && this.masterOriginal !== null;
  }

  public initializeMasterFile(
    originalImage: HTMLImageElement,
    extraction: ExtractionResult,
    metrics: DetectedFaceMetrics
  ): void {
    this.masterOriginal = originalImage;
    this.masterExtracted = extraction.canvas;
    this.fullSurface = extraction.fullSurface;
    this.previewSurface = extraction.previewSurface;
    this.pendingFullResEdgeLevel = null;
    this.activePreviewSession = null;
    this.activeStrokeSegments = [];

    const origW = originalImage.naturalWidth || originalImage.width;
    const origH = originalImage.naturalHeight || originalImage.height;
    const extW = extraction.canvas.width;
    const extH = extraction.canvas.height;

    const scaleX = origW > 0 ? extW / origW : 1;
    const scaleY = origH > 0 ? extH / origH : 1;

    const eyeX = metrics.eyeX * scaleX;
    const eyeY = metrics.eyeY * scaleY;
    const chinY = metrics.chinY * scaleY;
    const foreheadTopX =
      metrics.foreheadTopX !== undefined ? metrics.foreheadTopX * scaleX : undefined;
    const foreheadTopY =
      metrics.foreheadTopY !== undefined ? metrics.foreheadTopY * scaleY : undefined;
    const faceCenterX =
      metrics.faceCenterX !== undefined ? metrics.faceCenterX * scaleX : eyeX;
    const faceWidth =
      metrics.faceWidth !== undefined ? metrics.faceWidth * scaleX : undefined;

    const hairTopY = this.detectHairTop(
      extraction.canvas,
      eyeX,
      eyeY,
      chinY,
      foreheadTopX,
      foreheadTopY,
      faceWidth
    );

    this.geometry = {
      eyeX,
      eyeY,
      hairTopY,
      chinY,
      faceCenterX,
      foreheadTopY,
      detectedEyeSlopeDeg: metrics.detectedEyeSlopeDeg,
      autoTiltDeg: metrics.autoTiltDeg,
      sourceWidth: extW,
      sourceHeight: extH,
    };
  }

  /**
   * Re-refines the hair boundary from the precomputed sparse matte in < 3ms.
   * During active slider dragging (`previewOnly: true`), only the lightweight preview surface
   * is updated for 60+ FPS smoothness; call `flushFullResHairRefinement()` on release or export.
   */
  public reapplyHairRefinement(
    edgeLevel: number,
    options?: { previewOnly?: boolean }
  ): void {
    if (!this.fullSurface || !this.previewSurface) return;

    applyPreparedMatteToSurface(this.previewSurface, edgeLevel);

    if (this.previewSurface === this.fullSurface) {
      this.pendingFullResEdgeLevel = null;
      return;
    }

    if (options?.previewOnly) {
      this.pendingFullResEdgeLevel = edgeLevel;
    } else {
      applyPreparedMatteToSurface(this.fullSurface, edgeLevel);
      this.pendingFullResEdgeLevel = null;
    }
  }

  /**
   * Flushes any deferred full-resolution Hair Edge update before idle or 600 DPI export.
   */
  public flushFullResHairRefinement(): void {
    if (this.pendingFullResEdgeLevel === null || !this.fullSurface) return;
    applyPreparedMatteToSurface(this.fullSurface, this.pendingFullResEdgeLevel);
    this.pendingFullResEdgeLevel = null;
  }

  public beginBrushStroke(): void {
    this.activePreviewSession = createHairBrushStrokeSession();
    this.activeStrokeSegments = [];
  }

  public paintBrushSegment(
    req: ProcessingRequest,
    x0Canvas: number,
    y0Canvas: number,
    x1Canvas: number,
    y1Canvas: number,
    brushDiameterCanvasPx: number,
    options: HairBrushDabOptions,
    edgeLevel: number
  ): boolean {
    if (!this.previewSurface || !this.masterExtracted) return false;
    if (!this.activePreviewSession) {
      this.activePreviewSession = createHairBrushStrokeSession();
    }

    const fullW = this.masterExtracted.width;
    const fullH = this.masterExtracted.height;
    if (fullW <= 0 || fullH <= 0) return false;

    const p0 = canvasPointToMattePoint(x0Canvas, y0Canvas, this.geometry, req, 600);
    const p1 = canvasPointToMattePoint(x1Canvas, y1Canvas, this.geometry, req, 600);

    const x0Norm = p0.mx / fullW;
    const y0Norm = p0.my / fullH;
    const x1Norm = p1.mx / fullW;
    const y1Norm = p1.my / fullH;
    const radiusFullPx = Math.max(2, (brushDiameterCanvasPx * 0.5) / p0.scale);
    const radiusNormX = radiusFullPx / fullW;

    const prevW = this.previewSurface.prepared.width;
    const prevH = this.previewSurface.prepared.height;
    const radiusPrevPx = Math.max(2, radiusNormX * prevW);

    const changed = paintBrushSegmentOnSurface(
      this.previewSurface,
      x0Norm * prevW,
      y0Norm * prevH,
      x1Norm * prevW,
      y1Norm * prevH,
      radiusPrevPx,
      options,
      edgeLevel,
      this.activePreviewSession
    );

    this.activeStrokeSegments.push({
      x0Norm,
      y0Norm,
      x1Norm,
      y1Norm,
      radiusNormX,
      options: { ...options },
    });

    return changed;
  }

  public endBrushStroke(edgeLevel: number): BrushHistoryState {
    if (
      this.previewSurface &&
      this.activePreviewSession &&
      this.activePreviewSession.backup.size > 0
    ) {
      commitSurfaceBrushHistory(this.previewSurface, this.activePreviewSession);

      if (
        this.fullSurface &&
        this.fullSurface !== this.previewSurface &&
        this.activeStrokeSegments.length > 0
      ) {
        this.flushFullResHairRefinement();
        const fullSession = createHairBrushStrokeSession();
        const fw = this.fullSurface.prepared.width;
        const fh = this.fullSurface.prepared.height;
        for (const seg of this.activeStrokeSegments) {
          paintBrushSegmentOnSurface(
            this.fullSurface,
            seg.x0Norm * fw,
            seg.y0Norm * fh,
            seg.x1Norm * fw,
            seg.y1Norm * fh,
            Math.max(2, seg.radiusNormX * fw),
            seg.options,
            edgeLevel,
            fullSession
          );
        }
        commitSurfaceBrushHistory(this.fullSurface, fullSession);
      }
    }

    this.activePreviewSession = null;
    this.activeStrokeSegments = [];
    return this.getBrushHistoryState();
  }

  public undoBrushStroke(edgeLevel: number): BrushHistoryState {
    if (this.previewSurface) {
      undoBrushOnSurface(this.previewSurface, edgeLevel);
    }
    if (this.fullSurface && this.fullSurface !== this.previewSurface) {
      this.flushFullResHairRefinement();
      undoBrushOnSurface(this.fullSurface, edgeLevel);
    }
    return this.getBrushHistoryState();
  }

  public redoBrushStroke(edgeLevel: number): BrushHistoryState {
    if (this.previewSurface) {
      redoBrushOnSurface(this.previewSurface, edgeLevel);
    }
    if (this.fullSurface && this.fullSurface !== this.previewSurface) {
      this.flushFullResHairRefinement();
      redoBrushOnSurface(this.fullSurface, edgeLevel);
    }
    return this.getBrushHistoryState();
  }

  public resetBrushStrokes(edgeLevel: number): BrushHistoryState {
    if (this.previewSurface) {
      resetBrushOnSurface(this.previewSurface, edgeLevel);
    }
    if (this.fullSurface && this.fullSurface !== this.previewSurface) {
      this.pendingFullResEdgeLevel = null;
      resetBrushOnSurface(this.fullSurface, edgeLevel);
    }
    return { undoCount: 0, redoCount: 0 };
  }

  public getBrushHistoryState(): BrushHistoryState {
    return {
      undoCount: this.previewSurface?.undoStack.length ?? 0,
      redoCount: this.previewSurface?.redoStack.length ?? 0,
    };
  }

  public computeAutoSnap(): AutoSnapResult {
    return computeAutoSnapParams(this.geometry);
  }

  private detectHairTop(
    mask: HTMLCanvasElement,
    fcx: number,
    fcy: number,
    chinY: number,
    foreheadTopX?: number,
    foreheadTopY?: number,
    faceWidth?: number
  ): number {
    const eyeToChin = Math.max(10, chinY - fcy);
    const fallbackTop = Math.max(
      0,
      Math.trunc(foreheadTopY !== undefined ? foreheadTopY - eyeToChin * 0.16 : fcy - eyeToChin * 0.85)
    );

    const ctx = mask.getContext('2d', { willReadFrequently: true });
    if (!ctx) return fallbackTop;

    const w = mask.width;
    const h = mask.height;
    const scanCenterX = foreheadTopX ?? fcx;
    const halfScanW = clamp(
      Math.round(faceWidth ? faceWidth * 0.36 : eyeToChin * 0.45),
      10,
      Math.max(10, Math.trunc(w * 0.28))
    );
    const scanL = clamp(Math.trunc(scanCenterX - halfScanW), 0, w - 1);
    const scanR = clamp(Math.trunc(scanCenterX + halfScanW), scanL, w - 1);
    const startY = clamp(
      Math.trunc(foreheadTopY !== undefined ? Math.min(fcy, foreheadTopY) : fcy),
      0,
      h - 1
    );
    const yLim = Math.max(0, Math.trunc(fcy - eyeToChin * 1.45));

    const stripWidth = scanR - scanL + 1;
    const stripHeight = startY - yLim + 1;
    if (stripWidth <= 0 || stripHeight <= 0) return fallbackTop;

    const imgData = ctx.getImageData(scanL, yLim, stripWidth, stripHeight);
    const data = imgData.data;

    const minRowHits = Math.max(2, Math.round(stripWidth * 0.04));
    const maxGapRows = Math.max(6, Math.round(eyeToChin * 0.08));

    let top = startY;
    let foundSolidHead = false;
    let consecutiveEmpty = 0;

    for (let y = startY; y >= yLim; y--) {
      const localY = y - yLim;
      let hits = 0;
      for (let x = 0; x < stripWidth; x++) {
        const alphaIdx = (localY * stripWidth + x) * 4 + 3;
        if (data[alphaIdx] > 95) {
          hits++;
          if (hits >= minRowHits) break;
        }
      }

      if (hits >= minRowHits) {
        foundSolidHead = true;
        consecutiveEmpty = 0;
        top = y;
      } else if (foundSolidHead) {
        consecutiveEmpty++;
        if (consecutiveEmpty >= maxGapRows) {
          break;
        }
      }
    }

    if (!foundSolidHead) {
      return fallbackTop;
    }

    if (foreheadTopY !== undefined && top > foreheadTopY) {
      top = Math.max(0, Math.trunc(foreheadTopY));
    }

    return top;
  }

  public computeCompliance(req: ProcessingRequest): ComplianceReport {
    return computeComplianceReport(this.geometry, req);
  }

  public renderToCanvas(
    canvas: HTMLCanvasElement,
    req: ProcessingRequest,
    previewMode: boolean,
    options?: { showOriginal?: boolean; inspectionView?: InspectionViewMode }
  ): void {
    if (!this.masterExtracted || !this.masterOriginal) return;

    const targetSize = previewMode ? 600 : 1200;
    if (canvas.width !== targetSize) canvas.width = targetSize;
    if (canvas.height !== targetSize) canvas.height = targetSize;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const viewMode: InspectionViewMode =
      previewMode && !options?.showOriginal ? (options?.inspectionView ?? 'visa') : 'visa';

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    if (previewMode) {
      if (viewMode === 'dark') {
        ctx.fillStyle = '#121216';
        ctx.fillRect(0, 0, targetSize, targetSize);
      } else {
        ctx.clearRect(0, 0, targetSize, targetSize);
      }
    } else {
      const bg = req.bgColor === BackgroundColorOption.OffWhite ? '#F2F2F2' : '#FFFFFF';
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, targetSize, targetSize);
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    const t = computeTransformParams(this.geometry, req, targetSize);

    const applySubjectTransform = () => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.translate(targetSize / 2 + t.panXPx, t.targetEyeYOnCanvas + t.panYPx);
      ctx.rotate((t.totalTiltDeg * Math.PI) / 180);
      ctx.scale(t.scale, t.scale);
      ctx.translate(-this.geometry.eyeX, -this.geometry.eyeY);
    };

    applySubjectTransform();

    if (options?.showOriginal) {
      ctx.drawImage(
        this.masterOriginal,
        0,
        0,
        this.masterExtracted.width,
        this.masterExtracted.height
      );
    } else if (previewMode && viewMode === 'overlay' && this.previewSurface) {
      // Photoshop Select & Mask Overlay: original portrait under a ruby-red mask veil, refined foreground crisp on top
      ctx.drawImage(
        this.masterOriginal,
        0,
        0,
        this.masterExtracted.width,
        this.masterExtracted.height
      );
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = 'rgba(215, 32, 48, 0.56)';
      ctx.fillRect(0, 0, targetSize, targetSize);
      applySubjectTransform();
      ctx.drawImage(
        this.previewSurface.canvas,
        0,
        0,
        this.masterExtracted.width,
        this.masterExtracted.height
      );
    } else if (previewMode && this.previewSurface) {
      ctx.drawImage(
        this.previewSurface.canvas,
        0,
        0,
        this.masterExtracted.width,
        this.masterExtracted.height
      );
    } else {
      this.flushFullResHairRefinement();
      ctx.drawImage(this.masterExtracted, 0, 0);
    }
    ctx.restore();
  }

  public async generateHighResPrint(req: ProcessingRequest): Promise<Blob> {
    if (!this.masterExtracted) {
      throw new Error('Engine not initialized.');
    }

    const base2x2 = document.createElement('canvas');
    this.renderToCanvas(base2x2, req, false);

    const dpi = 600;
    const outputCanvas =
      req.layout === PrintLayout.Digital2x2
        ? base2x2
        : this.generateSheet(base2x2, req.layout, dpi);

    const quality = req.layout === PrintLayout.Digital2x2 ? 0.9 : 0.98;
    const rawBlob = await canvasToJpegBlob(outputCanvas, quality);
    return await setJpegDpi(rawBlob, dpi);
  }

  private generateSheet(base2x2: HTMLCanvasElement, layout: PrintLayout, dpi: number): HTMLCanvasElement {
    const m = getSheetMetrics(layout, dpi);

    const sheet = document.createElement('canvas');
    sheet.width = m.widthPx;
    sheet.height = m.heightPx;
    const gs = sheet.getContext('2d');
    if (!gs) return sheet;

    gs.fillStyle = '#FFFFFF';
    gs.fillRect(0, 0, m.widthPx, m.heightPx);

    gs.strokeStyle = '#000000';
    gs.lineWidth = 2;

    for (let y = 0; y < m.rows; y++) {
      for (let x = 0; x < m.cols; x++) {
        const pX = m.startX + x * (m.tileSizePx + m.gutterPx);
        const pY = m.startY + y * (m.tileSizePx + m.gutterPx);
        gs.drawImage(base2x2, pX, pY);
        gs.strokeRect(pX, pY, m.tileSizePx, m.tileSizePx);
      }
    }

    return sheet;
  }
}
