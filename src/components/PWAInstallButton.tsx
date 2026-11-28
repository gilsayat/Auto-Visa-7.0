import React from 'react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { isElectronDesktop } from '../services/nativeFiles';

interface PWAInstallButtonProps {
  onOpenInstallGuide: () => void;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ onOpenInstallGuide }) => {
  const { isInstallable, isInstalled, isIOS, isWindows, install } = usePWAInstall();

  // Hide install CTA when already running as an Electron .exe or installed standalone PWA
  if (isInstalled || isElectronDesktop()) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      await install();
    } else {
      onOpenInstallGuide();
    }
  };

  const label = isInstallable
    ? isWindows
      ? 'Install Windows App'
      : 'Install App'
    : isIOS
      ? 'Install on iOS'
      : 'Install Windows App';

  return (
    <button
      type="button"
      onClick={handleClick}
      className="flex h-[24px] cursor-pointer items-center gap-1.5 rounded-[3px] bg-[#0066FF] px-2.5 text-[11px] font-semibold text-white transition-colors hover:bg-[#1A75FF]"
    >
      <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2"
          d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
        />
      </svg>
      <span>{label}</span>
    </button>
  );
};
