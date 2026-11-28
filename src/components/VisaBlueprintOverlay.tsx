import React from 'react';

interface VisaBlueprintOverlayProps {
  headHeightPass?: boolean;
  eyeLevelPass?: boolean;
}

/**
 * U.S. Department of State 2x2" (51x51mm) Biometric Guide Overlay on a 600x600 canvas (300 px = 1 inch):
 * - Chin baseline: y = 450 (0.50" from bottom)
 * - Minimum head size (1" / 25mm = 300px): crown at y = 150
 * - Maximum head size (1 3/8" / 35mm = 412.5px): crown at y = 37.5 (~38)
 * - Eye level zone (1 1/8" to 1 3/8" from bottom = 56.25%–68.75%): y = 186 to y = 264
 */
export const VisaBlueprintOverlay: React.FC<VisaBlueprintOverlayProps> = ({
  headHeightPass,
  eyeLevelPass,
}) => {
  const headAccent =
    headHeightPass === undefined
      ? '#0066FF'
      : headHeightPass
        ? '#10B981'
        : '#F59E0B';

  const eyeBandFill =
    eyeLevelPass === false ? 'rgba(245, 158, 11, 0.20)' : 'rgba(16, 185, 129, 0.20)';

  const eyeBandStroke =
    eyeLevelPass === false ? 'rgba(217, 119, 6, 0.65)' : 'rgba(5, 150, 105, 0.65)';

  return (
    <svg
      data-testid="visa-head-size-overlay"
      viewBox="0 0 600 600"
      className="pointer-events-none absolute inset-0 h-full w-full opacity-95"
      aria-label="U.S. Visa 1 to 1 3/8 inch (25-35mm) head size alignment guide"
    >
      {/* Acceptable Top-of-Head Crown Band: between Max 1 3/8" (y=38) and Min 1" (y=150) */}
      <rect
        x="0"
        y="38"
        width="600"
        height="112"
        fill={headHeightPass === false ? 'rgba(245, 158, 11, 0.08)' : 'rgba(0, 102, 255, 0.07)'}
      />

      {/* Green acceptable eye level zone (56% to 69% from bottom: 1 1/8" to 1 3/8") */}
      <rect x="0" y="186" width="600" height="78" fill={eyeBandFill} />
      <line x1="0" y1="186" x2="600" y2="186" stroke={eyeBandStroke} strokeWidth="1" strokeDasharray="3 3" />
      <line x1="0" y1="264" x2="600" y2="264" stroke={eyeBandStroke} strokeWidth="1" strokeDasharray="3 3" />

      {/* Center eye target horizontal dash */}
      <line
        x1="256"
        y1="225"
        x2="344"
        y2="225"
        stroke="rgba(0, 0, 0, 0.85)"
        strokeWidth="2"
        strokeDasharray="4 4"
      />

      {/* Vertical centerline */}
      <line
        x1="300"
        y1="0"
        x2="300"
        y2="600"
        stroke="rgba(239, 68, 68, 0.62)"
        strokeWidth="1.2"
        strokeDasharray="4 4"
      />

      {/* MAX head top boundary: 1 3/8" (35mm) above chin -> y = 38 */}
      <line
        x1="0"
        y1="38"
        x2="600"
        y2="38"
        stroke={headAccent}
        strokeWidth="1.5"
        strokeDasharray="5 4"
      />

      {/* MIN head top boundary: 1" (25mm) above chin -> y = 150 */}
      <line
        x1="0"
        y1="150"
        x2="600"
        y2="150"
        stroke={headAccent}
        strokeWidth="1.5"
        strokeDasharray="5 4"
      />

      {/* Chin baseline: y = 450 */}
      <line
        x1="0"
        y1="450"
        x2="600"
        y2="450"
        stroke="rgba(0, 0, 0, 0.72)"
        strokeWidth="1.5"
        strokeDasharray="5 4"
      />

      {/* OUTER Head Boundary Oval — MAX 1 3/8" (35mm): y=38 to y=450 (412px tall) */}
      <ellipse
        cx="300"
        cy="244"
        rx="132"
        ry="206"
        fill="none"
        stroke={headAccent}
        strokeOpacity="0.82"
        strokeWidth="2"
        strokeDasharray="8 5"
      />

      {/* INNER Head Boundary Oval — MIN 1" (25mm): y=150 to y=450 (300px tall) */}
      <ellipse
        cx="300"
        cy="300"
        rx="98"
        ry="150"
        fill="none"
        stroke={headAccent}
        strokeOpacity="0.65"
        strokeWidth="1.75"
        strokeDasharray="5 5"
      />

      {/* Calibrated Right-Side Dimension Ruler (y=38 to y=450) */}
      <line x1="556" y1="38" x2="556" y2="450" stroke="rgba(18, 18, 20, 0.85)" strokeWidth="2" />
      {/* Highlighted crown tolerance range on ruler (y=38 to y=150) */}
      <line x1="556" y1="38" x2="556" y2="150" stroke={headAccent} strokeWidth="4" />
      <line x1="542" y1="38" x2="572" y2="38" stroke={headAccent} strokeWidth="2.2" />
      <line x1="542" y1="150" x2="572" y2="150" stroke={headAccent} strokeWidth="2.2" />
      <line x1="542" y1="450" x2="572" y2="450" stroke="rgba(18, 18, 20, 0.88)" strokeWidth="2.2" />

      {/* Crisp Technical Boundary Labels (high-contrast dark badges readable over white or dark hair) */}
      <g fontFamily="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" fontWeight="700">
        {/* Top Max Head Limit Badge */}
        <rect x="10" y="14" width="142" height="20" rx="3" fill="rgba(18, 18, 22, 0.84)" />
        <text x="17" y="28" fill="#FFFFFF" fontSize="10.5">
          MAX 1 3/8&quot; (35mm)
        </text>

        {/* Min Head Limit Badge */}
        <rect x="10" y="126" width="122" height="20" rx="3" fill="rgba(18, 18, 22, 0.84)" />
        <text x="17" y="140" fill="#FFFFFF" fontSize="10.5">
          MIN 1&quot; (25mm)
        </text>

        {/* Eye Level Zone Badge */}
        <rect x="10" y="191" width="114" height="19" rx="3" fill="rgba(6, 78, 59, 0.85)" />
        <text x="17" y="204" fill="#A7F3D0" fontSize="10">
          EYES 1⅛–1⅜&quot;
        </text>

        {/* Chin Baseline Badge */}
        <rect x="10" y="455" width="96" height="19" rx="3" fill="rgba(18, 18, 22, 0.84)" />
        <text x="17" y="468" fill="#FFFFFF" fontSize="10">
          CHIN BASELINE
        </text>

        {/* Right-Side Head Size Range Callout */}
        <g transform="translate(534, 300) rotate(-90)">
          <rect x="-92" y="-12" width="184" height="20" rx="3" fill="rgba(18, 18, 22, 0.86)" />
          <text x="0" y="2" textAnchor="middle" fill="#FFFFFF" fontSize="10.5">
            HEAD: 1&quot;–1 3/8&quot; (25–35mm)
          </text>
        </g>
      </g>

      {/* Outer 2x2" frame border */}
      <rect
        x="1"
        y="1"
        width="598"
        height="598"
        fill="none"
        stroke="rgba(0, 0, 0, 0.314)"
        strokeWidth="2"
      />
    </svg>
  );
};
