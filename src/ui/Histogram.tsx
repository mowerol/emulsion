// SPDX-License-Identifier: GPL-3.0-or-later
import { photoId } from '../library/copies';
// Histogram of the developed frame: red, green and blue added together, so
// overlaps read as cyan, magenta, yellow and white, over a grey luma fill.

import { memo, useEffect, useRef, useState, type PointerEvent } from 'react';
import { BINS, heights, type Histogram as Data } from '../engine/histogram';
import { activePhoto, useApp, useActivePhotoFacts } from '../library/store';
import { ExposureInfo } from './ExposureInfo';
import { setPrefs, usePrefs } from './prefs';
import { lookName } from '../film/looks';

const HEIGHT = 88;
/** In Workflow the histogram is compact, and a click folds it to a strip. */
const COMPACT = 72;
const FOLDED = 20;
/** Clipping under this fraction of the frame is not flagged. */
const CLIP_NOTICE = 0.001;

const percent = (v: number) => (v < 0.001 ? '0%' : v < 0.01 ? `${(v * 100).toFixed(1)}%` : `${Math.round(v * 100)}%`);

/**
 * A Spectral Film stock's print can't reach past its paper's black and white (a slide's, its
 * film's): what lies beyond is dimmed and hatched, with a hairline at each edge, so a photo pushed
 * past them shows it.
 */
function drawPrintRange(ctx: CanvasRenderingContext2D, range: NonNullable<Data['printRange']>, w: number, h: number, dpr: number, css: CSSStyleDeclaration) {
  const line = Math.max(1, Math.round(dpr));
  const x0 = Math.round(range.black * w), x1 = Math.round(range.white * w);
  const bands = [{ left: 0, width: x0, edge: x0 - line }, { left: x1, width: w - x1, edge: x1 }].filter(b => b.width >= line);
  const step = 4 * dpr;
  for (const b of bands) {
    ctx.fillStyle = css.getPropertyValue('--hist-beyond').trim();
    ctx.fillRect(b.left, 0, b.width, h);
    // 45° hatching, anchored to the canvas so both bands share one pattern.
    ctx.save();
    ctx.beginPath(); ctx.rect(b.left, 0, b.width, h); ctx.clip();
    ctx.strokeStyle = css.getPropertyValue('--hist-hatch').trim(); ctx.lineWidth = line;
    ctx.beginPath();
    for (let x = b.left - h - (b.left % step); x < b.left + b.width; x += step) { ctx.moveTo(x, h); ctx.lineTo(x + h, 0); }
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = css.getPropertyValue('--hist-edge').trim();
    ctx.fillRect(b.edge, 0, line, h);
  }
}

/** Draw `data` into `canvas` at its CSS width; colours come from the --hist-* CSS variables. */
export function drawHistogram(canvas: HTMLCanvasElement, data: Data, height = HEIGHT) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const h = Math.round(height * dpr);
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const css = getComputedStyle(canvas);
  const s = heights(data);
  ctx.clearRect(0, 0, w, h);

  const area = (bins: Float32Array, fill: string) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let i = 0; i < BINS; i++) ctx.lineTo((i / (BINS - 1)) * w, h - bins[i] * (h - 2));
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();
  };

  ctx.globalCompositeOperation = 'source-over';
  area(s.l, css.getPropertyValue('--hist-luma').trim());
  ctx.globalCompositeOperation = 'lighter';
  area(s.r, css.getPropertyValue('--hist-r').trim());
  area(s.g, css.getPropertyValue('--hist-g').trim());
  area(s.b, css.getPropertyValue('--hist-b').trim());
  ctx.globalCompositeOperation = 'source-over';

  if (data.printRange) drawPrintRange(ctx, data.printRange, w, h, dpr, css);

  // Quarters, as faint guides.
  ctx.fillStyle = css.getPropertyValue('--line').trim();
  for (const t of [0.25, 0.5, 0.75]) ctx.fillRect(Math.round(t * w), 0, Math.max(1, Math.round(dpr)), h);
}

export const Histogram = memo(function Histogram({ compact = false }: { compact?: boolean }) {
  const small = usePrefs((p) => p.histogramSmall) && compact;
  const height = compact ? (small ? FOLDED : COMPACT) : HEIGHT;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const photo = useActivePhotoFacts();
  const id = useApp(s => { const p = activePhoto(s); return p ? photoId(p) : null; });
  const hist = useApp((s) => s.histogram);
  const data = hist && id && hist.path === id ? hist.data : null;
  const clipping = useApp((s) => s.clipping);
  const toggleClipping = () => useApp.setState((s) => ({ clipping: !s.clipping }));

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !data) return;
    drawHistogram(canvas, data, height);
    const ro = new ResizeObserver(() => drawHistogram(canvas, data, height));
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [data, height]);

  const low = data ? data.shadowClip : 0;
  const high = data ? data.highlightClip : 0;
  const range = data?.printRange;
  const stock = useApp((s) => { const r = activePhoto(s)?.recipe; return r ? lookName(r.pack, r.stock) : ''; });
  const [black, white] = range ? [Math.round(range.black * 255), Math.round(range.white * 255)] : [0, 0];
  const printNote = range
    ? `The hatched ends are tones ${stock || 'this stock'}'s ${range.slide ? "film can't show" : "paper can't print"}. Its deepest black is ${black} and its brightest white ${white} (of 255). Whites, Blacks or a curve can push the photo past them.`
    : undefined;
  // Over a hatched band, the graph explains it (the caption under it does too).
  const [over, setOver] = useState<'black' | 'white' | null>(null);
  const side = over && range ? over : undefined;
  const track = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!range) return;
    const box = e.currentTarget.getBoundingClientRect();
    const t = (e.clientX - box.left) / box.width;
    setOver(t < range.black ? 'black' : t > range.white ? 'white' : null);
  };
  const label = data
    ? `Histogram. ${percent(low)} of the frame is clipped to black and ${percent(high)} to white.${printNote ? ` ${printNote}` : ''}`
    : 'Histogram, waiting for the frame';
  const plot = <canvas ref={canvasRef} role="img" aria-label={label} style={{ height }} onPointerMove={track} onPointerLeave={() => setOver(null)} />;

  return (
    <div className={`histogram${compact ? ' compact' : ''}${small ? ' small' : ''}`}>
      {compact
        ? <button type="button" className="histogram-fold" aria-pressed={small} data-side={side} data-tip={side ? printNote : small ? 'Show the histogram' : 'Fold the histogram'} onClick={() => setPrefs({ histogramSmall: !small })}>
            {plot}
          </button>
        : <div className="histogram-plot" data-side={side} data-tip={side ? printNote : undefined}>{plot}</div>}
      <div className="histogram-clip">
        <button
          type="button"
          className={low >= CLIP_NOTICE ? 'on' : ''}
          aria-pressed={clipping}
          title={`Clipped to black: ${percent(low)}. Click to show clipping on the photo (J).`}
          onClick={toggleClipping}
        >
          {compact ? '◤' : '◢'} {low >= CLIP_NOTICE ? percent(low) : ''}
        </button>
        {range && !compact && (
          <span className="histogram-print" tabIndex={0} data-tip={printNote}>
            {range.slide ? 'Film' : 'Paper'} {black}–{white}
          </span>
        )}
        <button
          type="button"
          className={high >= CLIP_NOTICE ? 'on' : ''}
          aria-pressed={clipping}
          title={`Clipped to white: ${percent(high)}. Click to show clipping on the photo (J).`}
          onClick={toggleClipping}
        >
          {high >= CLIP_NOTICE ? percent(high) : ''} {compact ? '◥' : '◣'}
        </button>
      </div>
      <ExposureInfo photo={photo} />
    </div>
  );
});
