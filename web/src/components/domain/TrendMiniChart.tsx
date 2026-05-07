import type { TrendPoint } from '@/types/api';

type Props = {
  data: TrendPoint[];
  width?: number;
  height?: number;
  color?: string;
};

export default function TrendMiniChart({
  data,
  width = 520,
  height = 140,
  color = '#B8361F',
}: Props) {
  if (!data || data.length === 0) {
    return <div className="text-ink/40 dark:text-nightInk/40 text-sm">暂无数据</div>;
  }

  const padX = 24;
  const padY = 20;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  const max = Math.max(1, ...data.map((d) => d.count));
  const stepX = data.length > 1 ? innerW / (data.length - 1) : innerW;

  const points = data.map((d, i) => {
    const x = padX + i * stepX;
    const y = padY + innerH - (d.count / max) * innerH;
    return { x, y, d };
  });

  const path = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ');

  const area =
    `${path} L ${points[points.length - 1].x.toFixed(1)} ${padY + innerH} ` +
    `L ${points[0].x.toFixed(1)} ${padY + innerH} Z`;

  return (
    <svg
      width="100%"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className="overflow-visible"
    >
      <defs>
        <linearGradient id="trend-grad" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.22" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {/* 基线 */}
      <line
        x1={padX}
        x2={width - padX}
        y1={padY + innerH}
        y2={padY + innerH}
        stroke="currentColor"
        strokeWidth="1"
        strokeDasharray="2 4"
        opacity="0.15"
      />
      <path d={area} fill="url(#trend-grad)" />
      <path d={path} fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" />
      {points.map((p, i) => (
        <g key={i}>
          <circle cx={p.x} cy={p.y} r="3" fill={color} />
          <text
            x={p.x}
            y={height - 4}
            textAnchor="middle"
            fontSize="10"
            className="fill-current opacity-50 font-mono"
          >
            {p.d.date.slice(5)}
          </text>
          {p.d.count > 0 && (
            <text
              x={p.x}
              y={p.y - 8}
              textAnchor="middle"
              fontSize="10"
              className="fill-current opacity-70 font-mono"
            >
              {p.d.count}
            </text>
          )}
        </g>
      ))}
    </svg>
  );
}
