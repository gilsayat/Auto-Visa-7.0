import {
  BackgroundColorOption,
  PrintLayout,
  type ComplianceReport,
  type DetectedFaceMetrics,
  type ProcessingRequest,
} from '../types/visa';
import {
  clamp,
  computeComplianceReport,
  computeTransformParams,
  getSheetMetrics,
  patchJpegDpiBytes,
  type MasterGeometry,
} from '../utils/visaMath';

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

  private geometry: MasterGeometry = {
    eyeX: 0,
    eyeY: 0,
    hairTopY: 0,
    chinY: 0,
    detectedEyeSlopeDeg: 0,
    autoTiltDeg: 0,
    sourceHeight: 600,
  };

  public isInitialized(): boolean {
    return this.masterExtracted !== null && this.masterOriginal !== null;
  }

  public initializeMasterFile(
    originalImage: HTMLImageElement,
    extractedCanvas: HTMLCanvasElement,
    metrics: DetectedFaceMetrics
  ): void {
    this.masterOriginal = originalImage;
    this.masterExtracted = extractedCanvas;

    const origW = originalImage.naturalWidth || originalImage.width;
    const origH = originalImage.naturalHeight || originalImage.height;
    const extW = extractedCanvas.width;
    const extH = extractedCanvas.height;

    const scaleX = origW > 0 ? extW / origW : 1;
    const scaleY = origH > 0 ? extH / origH : 1;

    const eyeX = metrics.eyeX * scaleX;
    const eyeY = metrics.eyeY * scaleY;
    const chinY = metrics.chinY * scaleY;
    const hairTopY = this.detectHairTop(extractedCanvas, eyeX, eyeY, chinY);

    this.geometry = {
      eyeX,
      eyeY,
      hairTopY,
      chinY,
      detectedEyeSlopeDeg: metrics.detectedEyeSlopeDeg,
      autoTiltDeg: metrics.autoTiltDeg,
      sourceHeight: extH,
    };
  }

  private detectHairTop(mask: HTMLCanvasElement, fcx: number, fcy: number, chinY: number): number {
    const ctx = mask.getContext('2d', { willReadFrequently: true });
    if (!ctx) return Math.max(0, Math.trunc(fcy - (chinY - fcy) * 0.8));

    const w = mask.width;
    const h = mask.height;
    const scanL = clamp(Math.trunc(fcx - 50), 0, w - 1);
    const scanR = clamp(Math.trunc(fcx + 50), scanL, w - 1);
    const startY = clamp(Math.trunc(fcy), 0, h - 1);
    const yLim = Math.max(0, Math.trunc(fcy - (chinY - fcy)));

    const stripWidth = scanR - scanL + 1;
    const stripHeight = startY - yLim + 1;
    if (stripWidth <= 0 || stripHeight <= 0) return startY;

    const imgData = ctx.getImageData(scanL, yLim, stripWidth, stripHeight);
    const data = imgData.data;

    let top = startY;
    for (let y = startY; y >= yLim; y--) {
      const localY = y - yLim;
      let hair = false;
      for (let x = 0; x < stripWidth; x++) {
        const alphaIdx = (localY * stripWidth + x) * 4 + 3;
        if (data[alphaIdx] > 100) {
          hair = true;
          break;
        }
      }
      if (hair) top = y;
    }

    return top;
  }

  public computeCompliance(req: ProcessingRequest): ComplianceReport {
    return computeComplianceReport(this.geometry, req);
  }

  public renderToCanvas(canvas: HTMLCanvasElement, req: ProcessingRequest, previewMode: boolean): void {
    if (!this.masterExtracted) return;

    const targetSize = previewMode ? 600 : 1200;
    if (canvas.width !== targetSize) canvas.width = targetSize;
    if (canvas.height !== targetSize) canvas.height = targetSize;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    if (previewMode) {
      ctx.clearRect(0, 0, targetSize, targetSize);
    } else {
      const bg = req.bgColor === BackgroundColorOption.OffWhite ? '#F2F2F2' : '#FFFFFF';
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, targetSize, targetSize);
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    const t = computeTransformParams(this.geometry, req, targetSize);

    ctx.translate(targetSize / 2 + t.panXPx, t.targetEyeYOnCanvas + t.panYPx);
    ctx.rotate((t.totalTiltDeg * Math.PI) / 180);
    ctx.scale(t.scale, t.scale);
    ctx.translate(-this.geometry.eyeX, -this.geometry.eyeY);

    ctx.drawImage(this.masterExtracted, 0, 0);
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
