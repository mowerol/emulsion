// SPDX-License-Identifier: GPL-3.0-or-later
import { useEffect, useRef, useState } from 'react';
import { Flag as FlagGlyph, FlagOff, Star } from 'lucide-react';
import { photoId } from '../library/copies';
import { useThumb } from '../library/thumbs';
import { uneditedThumbRecipe, useCameraDefaultsVersion } from '../library/cameradefaults';
import { lookName } from '../film/looks';
import { STOCK } from '../film/stocks';
import { markPhotos, type Photo } from '../library/store';
import { FLAGS, LABEL, LABELS, labelTitle, stars, type Flag } from '../library/marks';

export const recipeLabel = (photo: Photo) => photo.recipe ? (photo.recipe.lookEnabled ? (photo.recipe.lookSnapshot?.name ?? lookName(photo.recipe.pack, photo.recipe.stock)) : 'Neutral') : 'Original';

/** True while the element is on (or near) the screen. */
export function useVisible<T extends Element>(rootMargin = '300px') {
  const ref = useRef<T>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { rootMargin });
    io.observe(el);
    return () => io.disconnect();
  }, [rootMargin]);
  return [ref, visible] as const;
}

export function Segmented<T extends string | number>(props: {
  label: string;
  options: { value: T; label: string }[];
  value: T | null;
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className="seg" role="group" aria-label={props.label}>
      {props.options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          aria-pressed={props.value === o.value}
          disabled={props.disabled}
          onClick={() => props.onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A frame's thumbnail as it is developed, or as its camera shot it with `original`. An unedited RAW
 * shows its camera's default preset where one is chosen, unless `defaults` is off (photos not yet
 * imported, which may still be on a card), and its camera's own preview otherwise. */
export function Thumb({ photo, visible, className, original = false, defaults = true }: { photo: Photo; visible: boolean; className?: string; original?: boolean; defaults?: boolean }) {
  useCameraDefaultsVersion();
  const { url, failed } = useThumb(photo.path, original ? null : photo.recipe ?? (defaults ? uneditedThumbRecipe(photo) : null), photo.seed, visible, photo.white, photo.raw, photoId(photo), JSON.stringify([photo.size, photo.modified]), photo.cameraFrame);
  if (url) return <img className={className} src={url} alt="" draggable={false} decoding="async" />;
  return <div className={`${className ?? ''} thumb-empty`}>{failed ? 'Unreadable' : ''}</div>;
}

export const edgeText = (photo: Photo) => (photo.recipe ? (photo.recipe.lookEnabled ? (photo.recipe.lookSnapshot?.name.toUpperCase() ?? STOCK[photo.recipe.stock].edge) : 'NEUTRAL') : 'ORIGINAL');

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
export const MOD = isMac ? '⌘' : 'Ctrl+';

/** A flag: filled for a pick, struck through for a reject, an outline for unflagged (Lightroom's three). */
export function FlagIcon({ flag, size = 12 }: { flag: Flag | null; size?: number }) {
  return flag === 'reject'
    ? <FlagOff size={size} strokeWidth={1.9} aria-hidden="true" />
    : <FlagGlyph size={size} strokeWidth={1.9} fill={flag === 'pick' ? 'currentColor' : 'none'} aria-hidden="true" />;
}

/** A photo's flag, stars and colour tag, read-only; nothing when it has none. */
export function MarkBadges({ photo }: { photo: Photo }) {
  if (!photo.flag && !photo.rating && !photo.label) return null;
  const said = [photo.flag && (photo.flag === 'pick' ? 'picked' : 'rejected'), photo.rating && `${photo.rating} stars`, photo.label && `${LABEL[photo.label].name} tag`].filter(Boolean).join(', ');
  return (
    <span className="marks" aria-label={said} title={said}>
      {photo.flag && <span className={`mark-flag ${photo.flag}`}><FlagIcon flag={photo.flag} size={10} /></span>}
      {photo.rating > 0 && <span className="mark-stars">{stars(photo.rating)}</span>}
      {photo.label && <span className="mark-label" style={{ background: LABEL[photo.label].hex }} />}
    </span>
  );
}

/** Flag, stars and colour tag to click, for the selected frames (or the active one). */
export function MarkControls({ photo, advance = false }: { photo: Photo | null; advance?: boolean }) {
  return (
    <div className="mark-controls">
      <span className="mark-flags-input" role="group" aria-label="Flag">
        {FLAGS.map((f) => {
          const on = photo?.flag === f.id;
          return (
            <button
              key={f.id}
              type="button"
              className={`mark-btn flag ${f.id}${on ? ' on' : ''}`}
              aria-label={f.name}
              aria-pressed={on}
              title={on ? 'Unflag (U)' : `${f.name} (${f.key})`}
              // Clicking the flag a photo has clears it; the keys always set.
              onClick={() => markPhotos({ flag: on ? null : f.id }, advance)}
            >
              <FlagIcon flag={on || f.id === 'reject' ? f.id : null} size={15} />
            </button>
          );
        })}
      </span>
      <span className="mark-stars-input" role="group" aria-label="Rating">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            className={`mark-btn star${n <= (photo?.rating ?? 0) ? ' on' : ''}`}
            aria-label={`${n} ${n === 1 ? 'star' : 'stars'}`}
            aria-pressed={n === (photo?.rating ?? 0)}
            title={n === (photo?.rating ?? 0) ? `Clear rating (0)` : `${n} ${n === 1 ? 'star' : 'stars'} (${n})`}
            // Clicking the current rating clears it, as in Lightroom.
            onClick={() => markPhotos({ rating: n === (photo?.rating ?? 0) ? 0 : n }, advance)}
          >
            <Star size={15} fill="currentColor" strokeWidth={1.8} />
          </button>
        ))}
      </span>
      <span className="mark-labels-input" role="group" aria-label="Colour tag">
        {LABELS.map((l) => (
          <button
            key={l.id}
            type="button"
            className={`mark-btn swatch-btn${photo?.label === l.id ? ' on' : ''}`}
            aria-label={`${l.name} tag`}
            aria-pressed={photo?.label === l.id}
            title={labelTitle(l)}
            onClick={() => markPhotos({ label: l.id }, advance)}
          >
            <span style={{ background: l.hex }} />
          </button>
        ))}
      </span>
    </div>
  );
}
