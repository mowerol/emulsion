// SPDX-License-Identifier: GPL-3.0-or-later
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { ArrowLeftRight } from 'lucide-react';
import { lutPending, useLutVersion } from '../engine/lutstore';
import { orientedSize, resolveFrame } from '../film/crop';
import { recipeAssetFiles } from '../film/looks';
import { decodeOf, noiseModelOf } from '../film/noisereduction';
import { uneditedRecipe } from '../film/recipe';
import { photoId, photoName } from '../library/copies';
import { defaultNoiseRefused, useCameraDefaultsVersion } from '../library/cameradefaults';
import { captureUnread, swapDevelopCompare, withCaptures, type Photo } from '../library/store';
import { ensureCapture, loadCachedImage } from '../library/thumbs';
import { DevelopClient, type SourceRef } from './developclient';
import { useDetailOrder } from './detailorder';
import { useNoiseModel } from './noisemodel';
import { PREVIEW_MAX } from './previewsize';
import { FIT, layout, pan, zoomAt, type Zoom } from './zoom';
import { usePhotoNavigation } from './zoominput';

/** Own one upload at a time. A stale decode can still populate the shared CPU cache. */
function useCompareSource(client: DevelopClient | null, path: string, edge: number, noise: Parameters<typeof loadCachedImage>[2],
  version: string, noiseRetry: number) {
  const request = useMemo(() => ({ client, path, edge, noise, version, noiseRetry }), [client, path, edge, noise, version, noiseRetry]);
  const [result, setResult] = useState<{ request: typeof request; source?: SourceRef; error?: string }>();
  useEffect(() => {
    const { client, path, edge, noise } = request;
    if (!client || !edge) return;
    let cancelled = false;
    let source: SourceRef | undefined;
    void loadCachedImage(path, edge, noise).then(img => {
      if (cancelled) return;
      source = client.upload(img, path);
      setResult({ request, source });
    }).catch(error => {
      if (!cancelled) setResult({ request, error: String(error) });
    });
    return () => {
      cancelled = true;
      client.release(source);
    };
  }, [request]);
  return result?.request === request ? result : undefined;
}

const resolutionOf = (src: SourceRef) => Math.min(src.w / src.fullW, src.h / src.fullH);

export const DevelopCompare = memo(function DevelopCompare({ photo, zoom, onZoom, stageColor }: {
  photo: Photo; zoom: Zoom; onZoom: Dispatch<SetStateAction<Zoom>>; stageColor: string;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [attempt, retry] = useState(0);
  const [started, setStarted] = useState<{ attempt: number; client: DevelopClient }>();
  const [presented, setPresented] = useState<number>();
  const [renderError, setRenderError] = useState<string>();
  const [refining, setRefining] = useState(false);
  const client = started?.attempt === attempt ? started.client : null;
  const frameId = photoId(photo);
  const unread = captureUnread(photo);
  const cameraDefaults = useCameraDefaultsVersion();
  const recipe = useMemo(() => photo.recipe ?? uneditedRecipe(photo),
    [photo.path, photo.recipe, photo.raw, photo.capture?.simulation, photo.capture?.camera, photo.camera, cameraDefaults]);
  const noise = photo.raw ? decodeOf(recipe) : null;
  const noiseRetry = useNoiseModel(s => photo.raw && noiseModelOf(recipe) ? s.installs : 0);
  const sourceVersion = JSON.stringify([photo.size, photo.modified]);
  const order = useDetailOrder(s => s.order);
  const lutVersion = useLutVersion();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  useEffect(() => { if (unread) void withCaptures([photo]); }, [photo.path, unread]);

  useLayoutEffect(() => {
    const el = stage.current!;
    const measure = () => {
      const width = el.clientWidth, height = el.clientHeight;
      setBox(old => old.width === width && old.height === height ? old : { width, height });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const el = canvas.current!;
    let engine: DevelopClient | undefined;
    // Defer startup so StrictMode's setup/cleanup probe never opens a second GPU context.
    const timer = window.setTimeout(() => {
      try {
        engine = DevelopClient.start(el, {
          presented: (_photo, width, height) => {
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            el.style.width = `${width / dpr}px`;
            el.style.height = `${height / dpr}px`;
            setPresented(attempt);
          },
          error: setRenderError,
          warn: console.warn,
          histogram: () => {},
          sharpening: setRefining,
        }, undefined, false);
        setStarted({ attempt, client: engine });
      } catch (error) { setRenderError(String(error)); }
    }, 0);
    return () => { clearTimeout(timer); engine?.dispose(); };
  }, [attempt]);

  const previewEdge = client ? Math.min(PREVIEW_MAX, client.maxTextureSize) : 0;
  const previewResult = useCompareSource(client, photo.path, previewEdge, noise, sourceVersion, noiseRetry);
  const preview = previewResult?.source;
  // Its camera default's model isn't for this sensor: it decodes again without it.
  useEffect(() => { if (previewResult?.error) defaultNoiseRefused(photo, previewResult.error); }, [previewResult]);
  const frame = resolveFrame(recipe, preview?.frame);
  const [w, h] = preview ? orientedSize(frame, preview.fullW, preview.fullH) : [1, 1];
  const width = w * frame.w, height = h * frame.h;
  const current = preview && box.width > 0 && box.height > 0
    ? layout(zoom, box.width, box.height, dpr, width, height) : null;
  const needsFull = !!client && !!preview && !!current && client.maxTextureSize > previewEdge
    && resolutionOf(preview) < 0.999 && current.scale > resolutionOf(preview) * 1.05;
  const fullResult = useCompareSource(client, photo.path, needsFull ? client!.maxTextureSize : 0, noise, sourceVersion, noiseRetry);
  const full = fullResult?.source;
  const source = full ?? preview;
  const error = renderError ?? previewResult?.error ?? fullResult?.error;

  useEffect(() => {
    if (client && source && recipe.captureSharpening > 0) void ensureCapture(client, source, photo.path);
  }, [client, source, recipe.captureSharpening > 0, photo.path]);

  // Use Develop's regional renderer at high zoom. Keep the small source for the whole-photo
  // analyses and release the full upload when the view fits again.
  const view = current?.view;
  const viewKey = current ? `${current.pxW}x${current.pxH}:${view!.x},${view!.y},${view!.w},${view!.h}` : '';
  useEffect(() => {
    if (!client || !source || !current || recipeAssetFiles(recipe).some(lutPending)) return;
    const outside = [1, 3, 5].map(i => parseInt(stageColor.slice(i, i + 2), 16) / 255) as [number, number, number];
    client.render({
      source: source.key, whole: full && preview ? preview.key : null, sizeKnown: true, full: !!full,
      recipe, saved: recipe, seed: photo.seed, sourceVersion, frame, outside, detailOrder: order,
      width: current.pxW, height: current.pxH, view: current.view, viewKey,
      compare: false, clipping: false, maskShow: null, sharpenMask: false, retouchShow: 0,
      histogram: null, histogramFor: frameId, prepare: null,
    });
  }, [client, source, preview, full, viewKey, recipe, photo.seed, sourceVersion, stageColor, order, lutVersion, frameId]);

  const zoomed = zoom.scale !== null;
  const zoomHere = (scale: number | null, point: { clientX: number; clientY: number }) => {
    if (!current || !canvas.current) return;
    const rect = canvas.current.getBoundingClientRect();
    const fx = Math.max(0, Math.min(1, (point.clientX - rect.left) / rect.width));
    const fy = Math.max(0, Math.min(1, (point.clientY - rect.top) / rect.height));
    onZoom(scale === null ? FIT : zoomAt(current, scale, fx, fy, box.width, box.height, dpr, width, height));
  };
  const panBy = (dx: number, dy: number) => {
    if (!current || !zoomed) return;
    onZoom(previous => pan(previous, layout(previous, box.width, box.height, dpr, width, height), dx, dy, dpr, width, height));
  };
  usePhotoNavigation(stage, {
    enabled: !!current && presented === attempt,
    zoom: (factor, point) => { if (current) zoomHere(current.scale * factor, point); },
    scroll: (dx, dy) => panBy(-dx, -dy),
  });

  const loadingFull = needsFull && !full && !error;
  const refiningDetail = !!full && refining && !error;
  const lowResolution = !!current && !!source && resolutionOf(source) < 0.999 && current.scale > resolutionOf(source) * 1.05;
  const quality = loadingFull ? 'Loading detail…' : refiningDetail ? 'Refining detail…' : lowResolution ? 'Preview' : null;
  const showing = presented === attempt;
  return <>
    <div className="develop-compare-head develop-compare-reference">
      <span className="develop-compare-name" title={photo.rel}>{photoName(photo)}</span>
      {quality && <span className="develop-compare-quality" role="status">{quality}</span>}
      <button type="button" className="tool-icon small" aria-label="Swap photos" data-tip="Swap photos" onClick={swapDevelopCompare}>
        <ArrowLeftRight size={15} aria-hidden="true" />
      </button>
    </div>
    <div className="develop-compare-stage">
      <div ref={stage} className="cull-image-stage" aria-busy={!showing && !error}>
        <canvas key={attempt} ref={canvas} className="view develop-reference-view"
          aria-label={`Developed preview of ${photoName(photo)}`}
          style={{ visibility: showing ? 'visible' : 'hidden', cursor: zoomed ? 'grab' : 'zoom-in' }}
          onPointerDown={event => {
            if (event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
          }}
          onPointerMove={event => {
            const start = drag.current;
            if (!start || start.id !== event.pointerId) return;
            const dx = event.clientX - start.x, dy = event.clientY - start.y;
            if (!start.moved && Math.hypot(dx, dy) < 4) return;
            panBy(dx, dy);
            drag.current = { id: start.id, x: event.clientX, y: event.clientY, moved: true };
          }}
          onPointerUp={event => {
            const start = drag.current;
            if (start?.id !== event.pointerId) return;
            drag.current = null;
            if (!start.moved) zoomHere(zoomed ? null : 1, event);
          }}
          onLostPointerCapture={() => { drag.current = null; }} />
      </div>
      {!showing && !error && <div className="cull-message" role="status">Loading comparison…</div>}
      {error && <div className="cull-message" role="status">
        <p>{showing ? 'Could not load the comparison detail.' : 'Could not render this photo.'}</p>
        <p className="cull-error-detail">{error}</p>
        <button className="btn" type="button" onClick={() => {
          setRenderError(undefined);
          setRefining(false);
          retry(n => n + 1);
        }}>Try again</button>
      </div>}
    </div>
  </>;
});
