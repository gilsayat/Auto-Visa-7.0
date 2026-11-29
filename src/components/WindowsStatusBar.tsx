import React from 'react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { PrintLayout } from '../types/visa';
import { getSheetMetrics } from '../utils/visaMath';

interface WindowsStatusBarProps {
  layout: PrintLayout;
  hasImage: boolean;
  zoomOffset: number;
  tiltAngle: number;
  hairEdgeLevel: number;
  isBundledElectron?: boolean;
}

export const WindowsStatusBar: React.FC<WindowsStatusBarProps> = ({
  layout,
  hasImage,
  zoomOffset,
  tiltAngle,
  hairEdgeLevel,
  isBundledElectron = false,
}) => {
  const isOnline = useOnlineStatus();
  const metrics = getSheetMetrics(layout, 600);

  return (
    <footer className="flex h-[26px] shrink-0 items-center justify-between border-t border-[#232327] bg-[#141417] px-3 text-[11px] text-[#8E8E96]">
      <div className="flex items-center gap-2 font-mono tabular-nums">
        <span>
          {metrics.inchesLabel} · {metrics.widthPx}×{metrics.heightPx} px · 600 DPI (
          {metrics.photoCount} {metrics.photoCount === 1 ? 'photo' : 'photos'})
        </span>
        {!isBundledElectron && !isOnline && (
          <>
            <span className="text-[#3A3A42]">·</span>
            <span className="font-sans text-[#F59E0B]">Offline</span>
          </>
        )}
      </div>

      {hasImage && (
        <div
          data-testid="status-bar-metrics"
          className="flex items-center gap-2 font-mono tabular-nums text-[#B4B4BC]"
        >
          <span>Zoom {Math.round(100 + zoomOffset)}%</span>
          <span className="text-[#3A3A42]">·</span>
          <span>
            Tilt {tiltAngle >= 0 ? '+' : ''}
            {tiltAngle.toFixed(1)}°
          </span>
          <span className="text-[#3A3A42]">·</span>
          <span>Hair Edge {hairEdgeLevel}%</span>
        </div>
      )}
    </footer>
  );
};
