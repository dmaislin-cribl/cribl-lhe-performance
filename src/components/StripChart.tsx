/**
 * One row of dots per series on a shared time axis: every timed run, so a
 * reader sees the spread and any outlier, not just the median. Plain SVG — no
 * chart library in the bundle — and the median is marked with a bar.
 */

import { quantile } from '../api/stats';
import s from './StripChart.module.css';

interface Series {
  label: string;
  values: number[];
  color: string;
}

interface Props {
  series: Series[];
}

const ROW = 28;
const LABEL_W = 84;
const WIDTH = 640;
const PAD_R = 16;
const AXIS_H = 22;

/** A round upper bound for the axis: 1, 2 or 5 × a power of ten. */
function niceMax(value: number): number {
  if (!(value > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 5, 10]) if (value <= step * power) return step * power;
  return 10 * power;
}

function seconds(ms: number): string {
  const sec = ms / 1000;
  return sec >= 10 || Number.isInteger(sec) ? `${Math.round(sec)} s` : `${sec.toFixed(1)} s`;
}

export default function StripChart({ series }: Props) {
  const all = series.flatMap((entry) => entry.values);
  if (!all.length) return null;
  const max = niceMax(Math.max(...all));
  const plotW = WIDTH - LABEL_W - PAD_R;
  const x = (ms: number) => LABEL_W + (ms / max) * plotW;
  const height = series.length * ROW + AXIS_H;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const summary = series
    .map((entry) => {
      const median = quantile([...entry.values].sort((a, b) => a - b), 0.5);
      return `${entry.label}: ${entry.values.length} runs, median ${median === null ? 'n/a' : seconds(median)}`;
    })
    .join('; ');

  return (
    <figure className={s.figure}>
      <svg viewBox={`0 0 ${WIDTH} ${height}`} role="img" aria-label={`Run times. ${summary}`} className={s.svg}>
        {ticks.map((tick) => (
          <g key={tick}>
            <line x1={x(tick)} x2={x(tick)} y1={0} y2={series.length * ROW} className={s.grid} />
            <text x={x(tick)} y={height - 6} textAnchor="middle" className={s.tick}>
              {seconds(tick)}
            </text>
          </g>
        ))}
        {series.map((entry, row) => {
          const cy = row * ROW + ROW / 2;
          const median = quantile([...entry.values].sort((a, b) => a - b), 0.5);
          return (
            <g key={entry.label}>
              <text x={0} y={cy + 4} className={s.label}>
                {entry.label}
              </text>
              {entry.values.map((value, index) => (
                <circle key={index} cx={x(value)} cy={cy} r={4} fill={entry.color} fillOpacity={0.55}>
                  <title>{`${entry.label} run ${index + 1}: ${(value / 1000).toFixed(2)} s`}</title>
                </circle>
              ))}
              {median !== null && (
                <line x1={x(median)} x2={x(median)} y1={cy - 9} y2={cy + 9} stroke={entry.color} strokeWidth={2.5}>
                  <title>{`${entry.label} median: ${(median / 1000).toFixed(2)} s`}</title>
                </line>
              )}
            </g>
          );
        })}
      </svg>
      <figcaption className={s.caption}>Each dot is one timed run; the bar is the median. Further left is faster.</figcaption>
    </figure>
  );
}
