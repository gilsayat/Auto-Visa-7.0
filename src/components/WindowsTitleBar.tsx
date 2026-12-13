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
    `h-[26px] cursor-pointer rounded-[3px] px-2.5 text-[12px] transition-colors whitespace-nowrap shrink-0 ${
      openMenu === key
        ? 'bg-[#2A2A30] text-white'
        : 'text-[#C4C4CC] hover:bg-[#222227] hover:text-white'
    }`;

  const itemClass =
    'flex w-full cursor-pointer items-center justify-between px-3 py-1.5 text-left text-[12px] text-[#E4E4E7] hover:bg-[#0066FF] hover:text-white disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-[#E4E4E7]';

  return (
    <header
      ref={barRef}
      className="relative z-40 flex h-[34px] shrink-0 items-center justify-between border-b border-[#232327] bg-[#151518] px-2"
    >
      {/* Left: Brand Mark (Web only; Windows desktop already shows the icon in the OS title bar) + Native Menu Bar */}
      <div className="flex items-center gap-1.5">
        {!isBundledElectron && (
          <>
            <div className="flex items-center gap-1.5 pr-1 pl-0.5 select-none">
              <img
                src="/usva-logo.png"
                alt="GS USVA"
                width={20}
                height={20}
                referrerPolicy="no-referrer"
                draggable={false}
                data-testid="menubar-logo"
                className="h-5 w-5 shrink-0 object-contain"
              />
            </div>
            <span aria-hidden="true" className="h-3.5 w-[1px] shrink-0 bg-[#28282E]" />
          </>
        )}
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
              className="absolute top-[28px] left-0 z-50 w-[235px] rounded-[5px] border border-[#323239] bg-[#1C1C20] py-1 shadow-2xl"
            >
              <button
                type="button"
                role="menuitem"
                disabled={isProcessing}
                onClick={() => runAndClose(onOpenPortrait)}
                className={itemClass}
              >
                <span>Open Portrait...</span>
                <span className="font-mono text-[11px] opacity-60">Ctrl+O</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!hasImage || isProcessing}
                onClick={() => runAndClose(onExportPrint)}
                className={itemClass}
              >
                <span>Save 600 DPI Print...</span>
                <span className="font-mono text-[11px] opacity-60">Ctrl+S</span>
              </button>
              {isBundledElectron ? (
                hasSavedFile && (
                  <>
                    <div className="my-1 border-t border-[#2C2C32]" />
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
                  <div className="my-1 border-t border-[#2C2C32]" />
                  <button
                    type="button"
                    role="menuitem"
                    disabled={offlineCacheState === 'caching'}
                    onClick={() => runAndClose(onCacheOfflineModels)}
                    className={itemClass}
                  >
                    <span>
                      {offlineCacheState === 'ready'
                        ? 'Re-verify Offline Models'
                        : 'Download Offline Models'}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => runAndClose(onOpenInstallGuide)}
                    className={itemClass}
                  >
                    <span>Install as App...</span>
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
              className="absolute top-[28px] left-0 z-50 w-[215px] rounded-[5px] border border-[#323239] bg-[#1C1C20] py-1 shadow-2xl"
            >
              <button
                type="button"
                role="menuitem"
                disabled={!hasImage || isProcessing}
                onClick={() => runAndClose(onSnapAuto)}
                className={itemClass}
              >
                <span>Auto-Snap to Visa Crop</span>
                <span className="font-mono text-[11px] opacity-60">R</span>
              </button>
              <div className="my-1 border-t border-[#2C2C32]" />
              <button
                type="button"
                role="menuitem"
                disabled={!hasImage}
                onClick={() => runAndClose(() => onAdjustZoom(2))}
                className={itemClass}
              >
                <span>Zoom In</span>
                <span className="font-mono text-[11px] opacity-60">+</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!hasImage}
                onClick={() => runAndClose(() => onAdjustZoom(-2))}
                className={itemClass}
              >
                <span>Zoom Out</span>
                <span className="font-mono text-[11px] opacity-60">-</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!hasImage}
                onClick={() => runAndClose(() => onAdjustTilt(-0.5))}
                className={itemClass}
              >
                <span>Tilt Counter-Clockwise</span>
                <span className="font-mono text-[11px] opacity-60">[</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!hasImage}
                onClick={() => runAndClose(() => onAdjustTilt(0.5))}
                className={itemClass}
              >
                <span>Tilt Clockwise</span>
                <span className="font-mono text-[11px] opacity-60">]</span>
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
              className="absolute top-[28px] left-0 z-50 w-[230px] rounded-[5px] border border-[#323239] bg-[#1C1C20] py-1 shadow-2xl"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => runAndClose(onToggleBlueprint)}
                className={itemClass}
              >
                <span>{showBlueprint ? '✓ Visa Blueprint Guide' : 'Visa Blueprint Guide'}</span>
                <span className="font-mono text-[11px] opacity-60">G</span>
              </button>
              <div className="my-1 border-t border-[#2C2C32]" />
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
              className="absolute top-[28px] left-0 z-50 w-[220px] rounded-[5px] border border-[#323239] bg-[#1C1C20] py-1 shadow-2xl"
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
                  <span>Offline Install Guide</span>
                </button>
              )}
            </div>
          )}
        </div>
        </nav>
      </div>

      {/* Right: Web/PWA-only offline cache & install actions (completely clean in bundled desktop app) */}
      {!isBundledElectron && (
        <div className="flex items-center gap-2 pr-1">
          {offlineCacheState !== 'ready' && (
            <button
              type="button"
              onClick={onCacheOfflineModels}
              disabled={offlineCacheState === 'caching'}
              title={offlineProgressText || 'Download models so background removal works offline'}
              className="h-[24px] cursor-pointer rounded-[3px] border border-[#303036] bg-[#202025] px-2.5 text-[11px] font-medium text-[#D4D4D8] transition-colors hover:bg-[#2A2A30] disabled:cursor-wait whitespace-nowrap shrink-0"
            >
              {offlineCacheState === 'caching' ? 'Caching...' : 'Cache Offline'}
            </button>
          )}
          <PWAInstallButton onOpenInstallGuide={onOpenInstallGuide} />
        </div>
      )}
    </header>
  );
};
