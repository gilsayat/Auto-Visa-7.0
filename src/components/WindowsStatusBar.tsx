import React from 'react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import type { OfflineCacheState } from '../hooks/useOfflineModels';
import { PrintLayout } from '../types/visa';
import { getSheetMetrics } from '../utils/visaMath';

interface WindowsStatusBarProps {
  layout: PrintLayout;
  hasImage: boolean;
  zoomOffset: number;
  tiltAngle: number;
  offlineCacheState: OfflineCacheState;
  swReady: boolean;
  isBundledElectron?: boolean;
}

export const WindowsStatusBar: React.FC<WindowsStatusBarProps> = ({
  layout,
  hasImage,
  zoomOffset,
  tiltAngle,
  offlineCacheState,
  swReady,
  isBundledElectron = false,
}) => {
  const isOnline = useOnlineStatus();
  const metrics = getSheetMetrics(layout, 600);

  return (
    <footer className="flex h-[26px] shrink-0 items-center justify-between border-t border-[#252528] bg-[#141417] px-3 text-[11px] text-[#8A8A92]">
      <div className="flex items-center gap-3">
        <span className="flex items-center gap-1.5">
          <span
            className={`h-2 w-2 rounded-full ${
              isBundledElectron || isOnline ? 'bg-[#10B981]' : 'bg-[#F59E0B]'
            }`}
            aria-hidden="true"
          />
          <span>
            {isBundledElectron
              ? '100% Offline Ready'
              : isOnline
                ? 'Online'
                : 'Offline Mode'}
          </span>
        </span>
        <span className="text-[#3A3A42]">|</span>
        <span>
          Output: {metrics.inchesLabel} • {metrics.widthPx}×{metrics.heightPx} px @ 600 DPI (
          {metrics.photoCount} {metrics.photoCount === 1 ? 'photo' : 'photos'})
        </span>
      </div>

      <div className="flex items-center gap-3">
        {hasImage && (
          <>
            <span className="font-mono text-[#B4B4BC]">
              Zoom {Math.round(100 + zoomOffset)}% • Tilt {tiltAngle >= 0 ? '+' : ''}
              {tiltAngle.toFixed(1)}°
            </span>
            <span className="text-[#3A3A42]">|</span>
          </>
        )}
        <span data-testid="status-bar-engine">
          {isBundledElectron
            ? 'Desktop App • 100% Offline Bundled'
            : offlineCacheState === 'ready'
              ? 'AI Models Cached Offline'
              : swReady
                ? 'Offline App Shell Ready'
                : 'Local Engine Active'}
        </span>
      </div>
    </footer>
  );
};
