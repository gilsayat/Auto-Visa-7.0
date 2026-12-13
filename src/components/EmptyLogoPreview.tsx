import React, { useState } from 'react';

interface EmptyLogoPreviewProps {
  onOpenPortrait: () => void;
  disabled: boolean;
}

/**
 * Empty-state studio viewfinder featuring the GS USVA logo with a continuous
 * looping ID-photo capture animation: viewfinder focus lock -> 2x2 scan -> soft shutter flash.
 */
export const EmptyLogoPreview: React.FC<EmptyLogoPreviewProps> = ({
  onOpenPortrait,
  disabled,
}) => {
  const [logoFailed, setLogoFailed] = useState(false);

  return (
    <div
      data-testid="empty-logo-preview"
      className="flex h-full w-full flex-col items-center justify-center px-6 text-center"
    >
      {/* 2x2 ID-Photo Studio Viewfinder Stage */}
      <div
        aria-hidden="true"
        className="relative mb-5 flex h-[206px] w-[206px] items-center justify-center overflow-hidden rounded-[8px] border border-[#24242B] bg-[#0F0F13] shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]"
      >
        {/* Subtle 2x2 ID crop guide hairlines (eye-level + center axis) */}
        <div className="id-vf-guides pointer-events-none absolute inset-0">
          <div className="absolute top-[22%] right-4 left-4 border-t border-dashed border-[#388BFF]/35" />
          <div className="absolute top-[50%] right-4 left-4 border-t border-dashed border-[#388BFF]/25" />
          <div className="absolute top-4 bottom-4 left-1/2 border-l border-dashed border-[#388BFF]/20" />
          {/* Quiet corner 2x2 ruler ticks */}
          <span className="absolute top-2.5 left-3 font-mono text-[9px] tracking-wider text-[#6E6E78] tabular-nums">
            2×2″
          </span>
          <span className="absolute top-2.5 right-3 font-mono text-[9px] tracking-wider text-[#6E6E78] tabular-nums">
            600 DPI
          </span>
        </div>

        {/* Neutral Framing Viewfinder Brackets */}
        <div className="id-vf-brackets pointer-events-none absolute inset-[22px]">
          <span className="absolute top-0 left-0 h-4 w-4 rounded-tl-[2px] border-t-2 border-l-2 border-[#71717A]" />
          <span className="absolute top-0 right-0 h-4 w-4 rounded-tr-[2px] border-t-2 border-r-2 border-[#71717A]" />
          <span className="absolute bottom-0 left-0 h-4 w-4 rounded-bl-[2px] border-b-2 border-l-2 border-[#71717A]" />
          <span className="absolute right-0 bottom-0 h-4 w-4 rounded-br-[2px] border-r-2 border-b-2 border-[#71717A]" />
        </div>

        {/* Active Electric-Blue Auto-Focus Lock Brackets (compositor-only opacity + transform) */}
        <div className="id-vf-lock pointer-events-none absolute inset-[22px]">
          <span className="absolute top-0 left-0 h-4 w-4 rounded-tl-[2px] border-t-2 border-l-2 border-[#0066FF]" />
          <span className="absolute top-0 right-0 h-4 w-4 rounded-tr-[2px] border-t-2 border-r-2 border-[#0066FF]" />
          <span className="absolute bottom-0 left-0 h-4 w-4 rounded-bl-[2px] border-b-2 border-l-2 border-[#0066FF]" />
          <span className="absolute right-0 bottom-0 h-4 w-4 rounded-br-[2px] border-r-2 border-b-2 border-[#0066FF]" />
        </div>

        {/* Center GS USVA Logo Mark */}
        <div className="id-vf-logo relative z-10 flex h-[126px] w-[126px] items-center justify-center">
          {!logoFailed ? (
            <img
              src="/usva-logo.png"
              alt="GS USVA Logo"
              width={126}
              height={126}
              referrerPolicy="no-referrer"
              draggable={false}
              onError={() => setLogoFailed(true)}
              className="h-[126px] w-[126px] object-contain drop-shadow-[0_10px_24px_rgba(0,0,0,0.65)]"
            />
          ) : (
            <div className="flex h-[120px] w-[120px] flex-col items-center justify-center rounded-[24px] border-4 border-[#132347] bg-[#F8FAFC] text-[#132347] shadow-lg">
              <span className="text-[42px] leading-none font-black tracking-tight">GS</span>
              <span className="mt-1 rounded-[4px] bg-[#D61F33] px-2.5 py-0.5 text-[11px] font-bold tracking-wider text-white">
                USVA
              </span>
            </div>
          )}
        </div>

        {/* 2x2 Biometric Compliance Scan Beam */}
        <div className="id-vf-scan pointer-events-none absolute inset-x-3 top-0 z-20 h-9">
          <div className="h-full w-full bg-gradient-to-b from-transparent via-[#0066FF]/18 to-[#388BFF]/40" />
          <div className="h-[2px] w-full bg-[#388BFF] shadow-[0_0_12px_rgba(0,102,255,0.95)]" />
        </div>

        {/* Subtle Top/Bottom Camera Shutter Aperture Blink */}
        <div className="id-vf-shutter-top pointer-events-none absolute inset-x-0 top-0 z-30 h-1/2 origin-top bg-[#08080A]/80" />
        <div className="id-vf-shutter-bottom pointer-events-none absolute inset-x-0 bottom-0 z-30 h-1/2 origin-bottom bg-[#08080A]/80" />

        {/* Soft Studio Strobe Flash Bloom */}
        <div
          className="id-vf-flash pointer-events-none absolute inset-0 z-30"
          style={{
            background:
              'radial-gradient(circle at 50% 48%, rgba(255,255,255,0.88) 0%, rgba(224,238,255,0.42) 48%, rgba(255,255,255,0) 80%)',
          }}
        />
      </div>

      {/* Clean Prompt & Primary Open Action */}
      <p className="text-[15px] font-medium text-[#E4E4E7]">Drop portrait here</p>
      <p className="mt-1 text-[12px] text-[#787882]">JPEG, PNG, or WebP · Drop anywhere in window</p>
      <button
        type="button"
        onClick={onOpenPortrait}
        disabled={disabled}
        className="mt-5 h-[36px] cursor-pointer rounded-[4px] border border-[#32323A] bg-[#1E1E23] px-4 text-[12px] font-medium whitespace-nowrap text-[#F4F4F5] transition-colors hover:bg-[#282830] focus-visible:ring-2 focus-visible:ring-[#0066FF] focus-visible:outline-none disabled:opacity-50"
      >
        Open Portrait
      </button>
    </div>
  );
};
