import React from 'react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-9 left-4 z-50 flex items-center gap-2 rounded-[4px] border border-amber-500/40 bg-[#1F1A12] px-3 py-1.5 text-[11px] font-medium text-amber-300 shadow-lg"
    >
      <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" />
      <span>Offline Mode — Running locally from cached assets.</span>
    </div>
  );
};
