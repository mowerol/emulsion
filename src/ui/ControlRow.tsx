// SPDX-License-Identifier: GPL-3.0-or-later
// One switch per line. What it does sits behind the ⓘ; the panel itself only says what is true of this photo:
// a short status at the end of the row, or a line below for progress, errors and downloads.
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';

/** The ⓘ after a control's name. Its bubble is drawn over the page, so the scrolling panel can't cut it off. */
export function Help({ about, children }: { about: string; children: ReactNode }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!open) { setAt(null); return; }
    const place = () => {
      if (!button.current || !bubble.current) return;
      const b = button.current.getBoundingClientRect(), t = bubble.current.getBoundingClientRect();
      const below = b.bottom + 6;
      setAt({
        left: Math.max(8, Math.min(b.left + b.width / 2 - t.width / 2, window.innerWidth - t.width - 8)),
        top: below + t.height > window.innerHeight - 8 ? Math.max(8, b.top - t.height - 6) : below,
      });
    };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    place();
    // Tabbing to a button out of view scrolls the panel; the bubble goes with it.
    window.addEventListener('scroll', place, true);
    window.addEventListener('keydown', key, true);
    return () => { window.removeEventListener('scroll', place, true); window.removeEventListener('keydown', key, true); };
  }, [open]);
  return <>
    <button ref={button} type="button" className="help" aria-label={`About ${about}`} aria-describedby={open ? id : undefined}
      onPointerEnter={() => setOpen(true)} onPointerLeave={() => setOpen(false)} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onClick={() => setOpen(true)}>
      <Info size={13} strokeWidth={1.75} aria-hidden="true" />
    </button>
    {open && createPortal(<div ref={bubble} id={id} role="tooltip" className="help-bubble" style={at ?? { left: 0, top: 0, visibility: 'hidden' }}>{children}</div>, document.body)}
  </>;
}

export function CheckRow({ label, checked, onChange, disabled, help, status, nested }: {
  label: string; checked: boolean; onChange: (on: boolean) => void; disabled?: boolean;
  help?: ReactNode;
  /** A few words on why it's off or has no effect for this photo. */
  status?: string | false;
  /** Belongs to the switch above it. */
  nested?: boolean;
}) {
  const id = useId();
  return <div className={`check-row${nested ? ' nested' : ''}${disabled ? ' off' : ''}`}>
    <label><input type="checkbox" checked={checked} disabled={disabled} aria-describedby={status ? id : undefined} onChange={e => onChange(e.target.checked)} />{label}</label>
    {help && <Help about={label}>{help}</Help>}
    {status && <span id={id} className="check-status">{status}</span>}
  </div>;
}
