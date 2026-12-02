import { useEffect, useMemo, useRef, useState } from 'react';

export interface Point {
  t: number; // ms
  v: number | null;
}

/**
 * Single-series time chart: 2px line, light area, recessive grid, crosshair + tooltip.
 * The line breaks where data is missing (device offline) instead of drawing across the gap.
 */
export function LineChart({
  title,
  points,
  unit = '',
  yMin,
  yMax,
  fmt = (v) => `${Math.round(v)}${unit}`,
  height = 160,
  emptyText = 'No data in this period',
}: {
  title: string;
  points: Point[];
  unit?: string;
  yMin?: number;
  yMax?: number;
  fmt?: (v: number) => string;
  height?: number;
  emptyText?: string;
}) {
  // Draw at the container's real width so text and strokes keep their pixel size.
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(600);
  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, Math.round(e.contentRect.width))));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);
  const H = height;
  const pad = { l: 44, r: 10, t: 10, b: 22 };
  const ref = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);

  const valid = points.filter((p) => p.v !== null) as { t: number; v: number }[];
  const geo = useMemo(() => {
    if (valid.length === 0) return null;
    const t0 = points[0].t;
    const t1 = points[points.length - 1].t || t0 + 1;
    let lo = yMin ?? Math.min(...valid.map((p) => p.v));
    let hi = yMax ?? Math.max(...valid.map((p) => p.v));
    if (hi === lo) {
      hi += 1;
      lo -= 1;
    }
    if (yMin === undefined || yMax === undefined) {
      const span = hi - lo;
      if (yMin === undefined) lo -= span * 0.08;
      if (yMax === undefined) hi += span * 0.08;
    }
    const x = (t: number) => pad.l + ((t - t0) / Math.max(1, t1 - t0)) * (W - pad.l - pad.r);
    const y = (v: number) => pad.t + (1 - (v - lo) / (hi - lo)) * (H - pad.t - pad.b);
    // Median sampling interval, to detect gaps.
    const gaps = points
      .slice(1)
      .map((p, i) => p.t - points[i].t)
      .sort((a, b) => a - b);
    const step = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 60000;
    const segments: { t: number; v: number }[][] = [];
    let cur: { t: number; v: number }[] = [];
    let prevT: number | null = null;
    for (const p of points) {
      if (p.v === null || (prevT !== null && p.t - prevT > step * 4)) {
        if (cur.length) segments.push(cur);
        cur = [];
      }
      if (p.v !== null) cur.push(p as { t: number; v: number });
      prevT = p.t;
    }
    if (cur.length) segments.push(cur);
    const ticks = [0, 1, 2, 3].map((i) => lo + ((hi - lo) * i) / 3);
    const xticks = [0, 0.5, 1].map((f) => t0 + (t1 - t0) * f);
    return { x, y, segments, ticks, xticks, t0, t1 };
  }, [points, yMin, yMax, H, W]);

  const span = geo ? geo.t1 - geo.t0 : 0;
  const tlabel = (t: number) =>
    new Date(t).toLocaleString(
      undefined,
      span > 36 * 3600_000
        ? { month: 'short', day: 'numeric' }
        : span > 12 * 3600_000
          ? { weekday: 'short', hour: '2-digit', minute: '2-digit' }
          : { hour: '2-digit', minute: '2-digit' },
    );

  const onMove = (e: React.PointerEvent) => {
    if (!geo || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    let best = -1;
    let bd = Infinity;
    valid.forEach((p, i) => {
      const d = Math.abs(geo.x(p.t) - px);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    setHover(best >= 0 ? best : null);
  };

  const hp = hover !== null ? valid[hover] : null;

  return (
    <div className="card">
      <div className="card-head">
        <h2>{title}</h2>
        <div className="spacer" />
        {valid.length > 0 && (
          <span className="muted small">
            now <b>{fmt(valid[valid.length - 1].v)}</b>
          </span>
        )}
        <button className="btn ghost sm" onClick={() => setShowTable((s) => !s)} aria-pressed={showTable}>
          {showTable ? 'Chart' : 'Table'}
        </button>
      </div>
      <div className="card-body" ref={box}>
        {!geo ? (
          <div className="empty small">{emptyText}</div>
        ) : showTable ? (
          <div className="table-wrap" style={{ maxHeight: H + 20, overflowY: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th className="right">{title}</th>
                </tr>
              </thead>
              <tbody>
                {[...valid].reverse().map((p) => (
                  <tr key={p.t}>
                    <td>{new Date(p.t).toLocaleString()}</td>
                    <td className="right">{fmt(p.v)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="chart">
            <svg
              ref={ref}
              viewBox={`0 0 ${W} ${H}`}
              role="img"
              aria-label={`${title} over time`}
              onPointerMove={onMove}
              onPointerLeave={() => setHover(null)}
            >
              {geo.ticks.map((v) => (
                <g key={v}>
                  <line className="grid-line" x1={pad.l} x2={W - pad.r} y1={geo.y(v)} y2={geo.y(v)} />
                  <text className="axis-label" x={pad.l - 6} y={geo.y(v) + 4} textAnchor="end">
                    {fmt(v)}
                  </text>
                </g>
              ))}
              {geo.xticks.map((t, i) => (
                <text
                  key={t}
                  className="axis-label"
                  x={geo.x(t)}
                  y={H - 4}
                  textAnchor={i === 0 ? 'start' : i === 2 ? 'end' : 'middle'}
                >
                  {tlabel(t)}
                </text>
              ))}
              {geo.segments.map((seg, i) => {
                const d = seg
                  .map((p, j) => `${j ? 'L' : 'M'}${geo.x(p.t).toFixed(1)},${geo.y(p.v).toFixed(1)}`)
                  .join('');
                const base = H - pad.b;
                const area =
                  seg.length > 1
                    ? `${d}L${geo.x(seg[seg.length - 1].t).toFixed(1)},${base}L${geo.x(seg[0].t).toFixed(1)},${base}Z`
                    : '';
                return (
                  <g key={i}>
                    {area && <path className="series-area" d={area} />}
                    {seg.length === 1 ? (
                      <circle className="marker" cx={geo.x(seg[0].t)} cy={geo.y(seg[0].v)} r={3} />
                    ) : (
                      <path className="series-line" d={d} />
                    )}
                  </g>
                );
              })}
              {hp && (
                <g>
                  <line className="crosshair" x1={geo.x(hp.t)} x2={geo.x(hp.t)} y1={pad.t} y2={H - pad.b} />
                  <circle className="marker" cx={geo.x(hp.t)} cy={geo.y(hp.v)} r={5} />
                </g>
              )}
              <rect x={pad.l} y={0} width={W - pad.l - pad.r} height={H} fill="transparent" />
            </svg>
            {hp && (
              <div
                className="chart-tip"
                style={{ left: `${(geo.x(hp.t) / W) * 100}%`, top: `${(geo.y(hp.v) / H) * 100}%` }}
              >
                <b>{fmt(hp.v)}</b>
                <div className="muted">{new Date(hp.t).toLocaleString()}</div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
