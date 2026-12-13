import React, { useEffect } from 'react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface InstallGuideDialogProps {
  open: boolean;
  onClose: () => void;
  onCacheModels: () => void;
  offlineReady: boolean;
}

export const InstallGuideDialog: React.FC<InstallGuideDialogProps> = ({
  open,
  onClose,
  onCacheModels,
  offlineReady,
}) => {
  const { isInstallable, isIOS, install } = usePWAInstall();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="install-dialog-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[440px] rounded-[6px] border border-[#33333A] bg-[#1C1C20] p-6 text-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3">
          <img
            src="/usva-logo.png"
            alt="GS USVA"
            width={36}
            height={36}
            referrerPolicy="no-referrer"
            className="h-9 w-9 shrink-0 object-contain"
          />
          <div>
            <h2 id="install-dialog-title" className="text-[16px] font-bold text-white">
              Install as an Offline Windows App
            </h2>
            <p className="text-[12px] text-[#9A9AA0]">
              Runs in its own Start Menu &amp; Taskbar window with zero internet required.
            </p>
          </div>
        </div>

        <div className="mt-5 space-y-3 text-[13px] text-[#D4D4D8]">
          {isInstallable ? (
            <div className="rounded-[4px] border border-[#0066FF]/40 bg-[#0066FF]/10 p-3">
              <p className="mb-2 text-[12px] text-[#E4E4E7]">
                Your browser supports one-click Windows installation.
              </p>
              <button
                type="button"
                onClick={async () => {
                  const ok = await install();
                  if (ok) onClose();
                }}
                className="w-full cursor-pointer rounded-[4px] bg-[#0066FF] py-2 text-[13px] font-semibold text-white hover:bg-[#1A75FF]"
              >
                Install US Visa Photo Automator Now
              </button>
            </div>
          ) : isIOS ? (
            <div className="rounded-[4px] border border-[#2E2E34] bg-[#141417] p-3.5 leading-relaxed">
              <p className="font-semibold text-white">On iPhone / iPad (Safari):</p>
              <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-[12px] text-[#B4B4BC]">
                <li>
                  Tap the <strong>Share</strong> button in Safari&apos;s toolbar.
                </li>
                <li>
                  Tap <strong>Add to Home Screen</strong>, then confirm.
                </li>
              </ol>
            </div>
          ) : (
            <div className="rounded-[4px] border border-[#2E2E34] bg-[#141417] p-3.5 leading-relaxed">
              <p className="font-semibold text-white">On Windows 10 / 11 (Microsoft Edge or Chrome):</p>
              <ol className="mt-1.5 list-decimal space-y-1.5 pl-4 text-[12px] text-[#B4B4BC]">
                <li>Open the app directly in its own Edge or Chrome browser tab.</li>
                <li>
                  Click the <strong>Install app</strong> icon on the right side of the address bar
                  (or open menu <strong>··· → Apps → Install this site as an app</strong>).
                </li>
                <li>
                  Check <strong>Pin to Taskbar</strong> or <strong>Create Desktop Shortcut</strong>{' '}
                  to launch it just like a native <code>.exe</code>.
                </li>
              </ol>
            </div>
          )}

          <div className="rounded-[4px] border border-[#2E2E34] bg-[#141417] p-3.5">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-semibold text-white">100% Offline AI Models</span>
              <span
                className={`text-[11px] font-semibold ${
                  offlineReady ? 'text-[#10B981]' : 'text-[#F59E0B]'
                }`}
              >
                {offlineReady ? 'Cached ✓' : 'Not yet cached'}
              </span>
            </div>
            <p className="mt-1 text-[11px] text-[#9A9AA0]">
              Download the background removal and face landmark models once so photo processing
              works completely offline.
            </p>
            {!offlineReady && (
              <button
                type="button"
                onClick={onCacheModels}
                className="mt-2.5 w-full cursor-pointer rounded-[4px] border border-[#333338] bg-[#222226] py-1.5 text-[12px] font-medium text-white hover:bg-[#2C2C32]"
              >
                Download Offline AI Models Now
              </button>
            )}
          </div>
        </div>

        <div className="mt-5 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-[4px] border border-[#333338] bg-[#222226] px-4 py-1.5 text-[12px] font-medium text-white hover:bg-[#2C2C32]"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};

interface ShortcutsDialogProps {
  open: boolean;
  onClose: () => void;
}

export const ShortcutsDialog: React.FC<ShortcutsDialogProps> = ({ open, onClose }) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const shortcuts: Array<[string, string]> = [
    ['Ctrl + O', 'Open Portrait'],
    ['Ctrl + S', 'Save 600 DPI Print Sheet'],
    ['Drag / Right-Drag', 'Pan Portrait (Right-Drag in Brush Mode)'],
    ['Mouse Wheel / + / -', 'Zoom Toward Cursor'],
    ['[ / ]', 'Tilt (±0.5°) or Brush Size'],
    ['Shift + [ / ]', 'Brush Feather (±10%)'],
    ['Arrow Keys', 'Fine Pan Nudge (Shift for faster)'],
    ['B', 'Toggle Refine Hair Brush'],
    ['1 / 2 / 3', 'Refine / Restore / Erase Brush Mode'],
    ['Alt (Hold)', 'Invert Brush Action'],
    ['Shift + Click', 'Straight Brush Line'],
    ['V', 'Cycle Inspect View (Visa / Dark / Overlay)'],
    ['Ctrl + Z / Ctrl + Shift + Z', 'Undo / Redo Brush Stroke'],
    ['Hold Space', 'Compare Original Portrait'],
    ['R', 'Auto-Snap to Visa Crop'],
    ['G', 'Toggle Visa Blueprint Guide'],
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="shortcuts-dialog-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[390px] rounded-[6px] border border-[#33333A] bg-[#1C1C20] p-6 text-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="shortcuts-dialog-title" className="text-[16px] font-bold text-white">
          Keyboard &amp; Mouse Shortcuts
        </h2>

        <div className="mt-4 divide-y divide-[#28282E] border-y border-[#28282E]">
          {shortcuts.map(([keys, desc]) => (
            <div key={keys} className="flex items-center justify-between py-2 text-[12px]">
              <span className="text-[#B4B4BC]">{desc}</span>
              <kbd className="rounded-[3px] border border-[#383840] bg-[#141417] px-2 py-0.5 font-mono text-[11px] text-[#E4E4E7]">
                {keys}
              </kbd>
            </div>
          ))}
        </div>

        <div className="mt-5 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-[4px] border border-[#333338] bg-[#222226] px-4 py-1.5 text-[12px] font-medium text-white hover:bg-[#2C2C32]"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
