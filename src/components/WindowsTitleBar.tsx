import React, { useEffect, useRef, useState } from 'react';
import { BackgroundColorOption } from '../types/visa';
import type { OfflineCacheState } from '../hooks/useOfflineModels';
import { PWAInstallButton } from './PWAInstallButton';

type MenuKey = 'file' | 'edit' | 'view' | 'help' | null;

interface WindowsTitleBarProps {
  hasImage: boolean;
  isProcessing: boolean;
  showBlueprint: boolean;
  bgColor: BackgroundColorOption;
  offlineCacheState: OfflineCacheState;
  offlineProgressText: string;
  isBundledElectron: boolean;
  hasSavedFile: boolean;
  onOpenPortrait: () => void;
  onExportPrint: () => void;
  onOpenOutputFolder: () => void;
  onCacheOfflineModels: () => void;
  onOpenInstallGuide: () => void;
  onOpenShortcuts: () => void;
  onSnapAuto: () => void;
  onAdjustZoom: (delta: number) => void;
  onAdjustTilt: (delta: number) => void;
  onToggleBlueprint: () => void;
  onChangeBgColor: (bg: BackgroundColorOption) => void;
}

export const WindowsTitleBar: React.FC<WindowsTitleBarProps> = ({
  hasImage,
  isProcessing,
  showBlueprint,
  bgColor,
  offlineCacheState,
  offlineProgressText,
  isBundledElectron,
  hasSavedFile,
  onOpenPortrait,
  onExportPrint,
  onOpenOutputFolder,
  onCacheOfflineModels,
  onOpenInstallGuide,
  onOpenShortcuts,
  onSnapAuto,
  onAdjustZoom,
  onAdjustTilt,
  onToggleBlueprint,
  onChangeBgColor,
}) => {
  const [openMenu, setOpenMenu] = useState<MenuKey>(null);
  const barRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, []);

  const runAndClose = (fn: () => void) => {
    setOpenMenu(null);
    fn();
  };

  const menuButtonClass = (key: MenuKey) =>
    `h-[26px] cursor-pointer rounded-[3px] px-2.5 text-[12px] transition-colors ${
      openMenu === key
        ? 'bg-[#2C2C32] text-white'
        : 'text-[#C8C8CE] hover:bg-[#242429] hover:text-white'
    }`;

  const itemClass =
    'flex w-full cursor-pointer items-center justify-between px-3 py-1.5 text-left text-[12px] text-[#E4E4E7] hover:bg-[#0066FF] hover:text-white disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-[#E4E4E7]';

  return (
    <header
      ref={barRef}
      className="relative z-40 flex h-[38px] shrink-0 items-center justify-between border-b border-[#252528] bg-[#161619] px-3"
    >
      {/* Left: App Icon + Title + Native Windows Menus */}
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2 pr-1">
          <img src="/icon.svg" alt="" className="h-[18px] w-[18px] rounded-[3px]" />
          <span className="text-[12px] font-semibold tracking-tight text-[#F4F4F5]">
            US Visa Photo Automator
          </span>
        </div>

        <nav aria-label="Application Menu" className="flex items-center gap-0.5">
          {/* FILE MENU */}
          <div className="relative">
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={openMenu === 'file'}
              onClick={() => setOpenMenu(openMenu === 'file' ? null : 'file')}
              className={menuButtonClass('file')}
            >
              File
            </button>
            {openMenu === 'file' && (
              <div
                role="menu"
                className="absolute top-[30px] left-0 z-50 w-[235px] rounded-[5px] border border-[#33333A] bg-[#1E1E22] py-1 shadow-2xl"
              >
                <button
                  type="button"
                  role="menuitem"
                  disabled={isProcessing}
                  onClick={() => runAndClose(onOpenPortrait)}
                  className={itemClass}
                >
                  <span>Open Portrait...</span>
                  <span className="text-[11px] opacity-60">Ctrl+O</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!hasImage || isProcessing}
                  onClick={() => runAndClose(onExportPrint)}
                  className={itemClass}
                >
                  <span>Save 600 DPI Print...</span>
                  <span className="text-[11px] opacity-60">Ctrl+S</span>
                </button>
                {isBundledElectron ? (
                  hasSavedFile && (
                    <>
                      <div className="my-1 border-t border-[#2E2E34]" />
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => runAndClose(onOpenOutputFolder)}
                        className={itemClass}
                      >
                        <span>Open Output Folder</span>
                      </button>
                    </>
                  )
                ) : (
                  <>
                    <div className="my-1 border-t border-[#2E2E34]" />
                    <button
                      type="button"
                      role="menuitem"
                      disabled={offlineCacheState === 'caching'}
                      onClick={() => runAndClose(onCacheOfflineModels)}
                      className={itemClass}
                    >
                      <span>
                        {offlineCacheState === 'ready'
                          ? 'Re-verify Offline AI Models'
                          : 'Download Offline AI Models'}
                      </span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => runAndClose(onOpenInstallGuide)}
                      className={itemClass}
                    >
                      <span>Install as Windows App...</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {/* EDIT MENU */}
          <div className="relative">
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={openMenu === 'edit'}
              onClick={() => setOpenMenu(openMenu === 'edit' ? null : 'edit')}
              className={menuButtonClass('edit')}
            >
              Edit
            </button>
            {openMenu === 'edit' && (
              <div
                role="menu"
                className="absolute top-[30px] left-0 z-50 w-[210px] rounded-[5px] border border-[#33333A] bg-[#1E1E22] py-1 shadow-2xl"
              >
                <button
                  type="button"
                  role="menuitem"
                  disabled={!hasImage || isProcessing}
                  onClick={() => runAndClose(onSnapAuto)}
                  className={itemClass}
                >
                  <span>Snap to AI Crop</span>
                  <span className="text-[11px] opacity-60">R</span>
                </button>
                <div className="my-1 border-t border-[#2E2E34]" />
                <button
                  type="button"
                  role="menuitem"
                  disabled={!hasImage}
                  onClick={() => runAndClose(() => onAdjustZoom(2))}
                  className={itemClass}
                >
                  <span>Zoom In</span>
                  <span className="text-[11px] opacity-60">+</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!hasImage}
                  onClick={() => runAndClose(() => onAdjustZoom(-2))}
                  className={itemClass}
                >
                  <span>Zoom Out</span>
                  <span className="text-[11px] opacity-60">-</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!hasImage}
                  onClick={() => runAndClose(() => onAdjustTilt(-0.5))}
                  className={itemClass}
                >
                  <span>Tilt Counter-Clockwise</span>
                  <span className="text-[11px] opacity-60">[</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!hasImage}
                  onClick={() => runAndClose(() => onAdjustTilt(0.5))}
                  className={itemClass}
                >
                  <span>Tilt Clockwise</span>
                  <span className="text-[11px] opacity-60">]</span>
                </button>
              </div>
            )}
          </div>

          {/* VIEW MENU */}
          <div className="relative">
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={openMenu === 'view'}
              onClick={() => setOpenMenu(openMenu === 'view' ? null : 'view')}
              className={menuButtonClass('view')}
            >
              View
            </button>
            {openMenu === 'view' && (
              <div
                role="menu"
                className="absolute top-[30px] left-0 z-50 w-[225px] rounded-[5px] border border-[#33333A] bg-[#1E1E22] py-1 shadow-2xl"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => runAndClose(onToggleBlueprint)}
                  className={itemClass}
                >
                  <span>{showBlueprint ? '✓ Visa Blueprint Guide' : 'Visa Blueprint Guide'}</span>
                  <span className="text-[11px] opacity-60">G</span>
                </button>
                <div className="my-1 border-t border-[#2E2E34]" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => runAndClose(() => onChangeBgColor(BackgroundColorOption.White))}
                  className={itemClass}
                >
                  <span>
                    {bgColor === BackgroundColorOption.White ? '✓ ' : ''}Pure White Background
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => runAndClose(() => onChangeBgColor(BackgroundColorOption.OffWhite))}
                  className={itemClass}
                >
                  <span>
                    {bgColor === BackgroundColorOption.OffWhite ? '✓ ' : ''}Studio Off-White
                  </span>
                </button>
              </div>
            )}
          </div>

          {/* HELP MENU */}
          <div className="relative">
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={openMenu === 'help'}
              onClick={() => setOpenMenu(openMenu === 'help' ? null : 'help')}
              className={menuButtonClass('help')}
            >
              Help
            </button>
            {openMenu === 'help' && (
              <div
                role="menu"
                className="absolute top-[30px] left-0 z-50 w-[230px] rounded-[5px] border border-[#33333A] bg-[#1E1E22] py-1 shadow-2xl"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => runAndClose(onOpenShortcuts)}
                  className={itemClass}
                >
                  <span>Keyboard Shortcuts</span>
                </button>
                {!isBundledElectron && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => runAndClose(onOpenInstallGuide)}
                    className={itemClass}
                  >
                    <span>Windows Offline Install Guide</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </nav>
      </div>

      {/* Right: Offline Model Status + Install Windows App */}
      <div className="flex items-center gap-2">
        {isBundledElectron ? (
          <div
            data-testid="bundled-offline-badge"
            title="All AI background-removal and face-landmark models are bundled locally inside this Windows app"
            className="flex h-[24px] items-center gap-1.5 rounded-[3px] border border-[#10B981]/40 bg-[#10B981]/10 px-2.5 text-[11px] font-medium text-[#34D399]"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
            <span>Offline AI Bundled</span>
          </div>
        ) : (
          <button
            type="button"
            onClick={onCacheOfflineModels}
            disabled={offlineCacheState === 'caching'}
            title={offlineProgressText || 'Pre-download AI models so background removal works 100% offline'}
            className={`flex h-[24px] cursor-pointer items-center gap-1.5 rounded-[3px] border px-2.5 text-[11px] font-medium transition-colors ${
              offlineCacheState === 'ready'
                ? 'border-[#10B981]/40 bg-[#10B981]/10 text-[#34D399] hover:bg-[#10B981]/20'
                : 'border-[#333338] bg-[#222226] text-[#D4D4D8] hover:bg-[#2C2C32]'
            } disabled:cursor-wait`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                offlineCacheState === 'ready'
                  ? 'bg-[#10B981]'
                  : offlineCacheState === 'caching'
                    ? 'animate-pulse bg-[#FFD700]'
                    : 'bg-[#71717A]'
              }`}
            />
            <span>
              {offlineCacheState === 'ready'
                ? 'Offline Ready'
                : offlineCacheState === 'caching'
                  ? 'Caching Models...'
                  : 'Make 100% Offline'}
            </span>
          </button>
        )}

        <PWAInstallButton onOpenInstallGuide={onOpenInstallGuide} />
      </div>
    </header>
  );
};
