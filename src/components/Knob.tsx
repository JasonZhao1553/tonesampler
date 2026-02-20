import { useRef, useCallback, useEffect } from 'react';

interface KnobProps {
  value: number;
  min: number;
  max: number;
  label: string;
  onChange: (value: number) => void;
  size?: number;
  unit?: string;
  decimals?: number;
}

const ANGLE_RANGE = 270;
const START_ANGLE = -135;

export default function Knob({
  value,
  min,
  max,
  label,
  onChange,
  size = 56,
  unit = '',
  decimals = 2,
}: KnobProps) {
  const knobRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const startY = useRef(0);
  const startValue = useRef(0);

  const fraction = (value - min) / (max - min);
  const angle = START_ANGLE + fraction * ANGLE_RANGE;

  const clamp = useCallback(
    (v: number) => Math.min(max, Math.max(min, v)),
    [min, max]
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      dragging.current = true;
      startY.current = e.clientY;
      startValue.current = value;
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
    },
    [value]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (!dragging.current) return;
      const dy = startY.current - e.clientY;
      const sensitivity = (max - min) / 120;
      const newVal = clamp(startValue.current + dy * sensitivity);
      onChange(newVal);
    },
    [max, min, clamp, onChange]
  );

  const handlePointerUp = useCallback(() => {
    dragging.current = false;
  }, []);

  // Scroll wheel support
  useEffect(() => {
    const el = knobRef.current;
    if (!el) return;
    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      const sensitivity = (max - min) / 200;
      onChange(clamp(value - e.deltaY * sensitivity));
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [value, min, max, clamp, onChange]);

  // Build arc path for value indicator
  const arcRadius = size / 2 + 6;
  const arcStart = (-135 * Math.PI) / 180;
  const arcEnd = (angle * Math.PI) / 180;
  const cx = size / 2 + 8;
  const cy = size / 2 + 8;
  const x1 = cx + arcRadius * Math.cos(arcStart);
  const y1 = cy + arcRadius * Math.sin(arcStart);
  const x2 = cx + arcRadius * Math.cos(arcEnd);
  const y2 = cy + arcRadius * Math.sin(arcEnd);
  const largeArc = arcEnd - arcStart > Math.PI ? 1 : 0;
  const arcPath =
    fraction > 0.005
      ? `M ${x1} ${y1} A ${arcRadius} ${arcRadius} 0 ${largeArc} 1 ${x2} ${y2}`
      : '';

  return (
    <div className="knob-container" ref={knobRef}>
      <div className="knob-visual" style={{ width: size, height: size }}>
        <svg
          className="knob-arc"
          width={size + 16}
          height={size + 16}
          viewBox={`0 0 ${size + 16} ${size + 16}`}
        >
          {/* Track */}
          <circle
            cx={cx}
            cy={cy}
            r={arcRadius}
            fill="none"
            stroke="rgba(255,255,255,0.08)"
            strokeWidth="3"
            strokeDasharray={`${(ANGLE_RANGE / 360) * 2 * Math.PI * arcRadius}`}
            strokeDashoffset={0}
            transform={`rotate(${START_ANGLE} ${cx} ${cy})`}
            strokeLinecap="round"
          />
          {/* Value arc */}
          {arcPath && (
            <path
              d={arcPath}
              fill="none"
              stroke="#ff8c00"
              strokeWidth="3"
              strokeLinecap="round"
            />
          )}
        </svg>
        <div
          className="knob-body"
          style={{
            width: size,
            height: size,
            transform: `rotate(${angle}deg)`,
          }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
        >
          <div className="knob-indicator" />
        </div>
      </div>
      <div className="knob-label">{label}</div>
      <div className="knob-value">
        {value.toFixed(decimals)}
        {unit}
      </div>
    </div>
  );
}
