import { useState } from 'react';
import { asset } from '../site.ts';

/**
 * Spectral Film: one X-T30 II RAW (DSCF2168) through seven of its 22 stocks, rendered by Emulsion 0.4.0's
 * own engine at Exposure +0.30 with nothing else changed. Images: public/assets/film/<id>-1200.webp and
 * -2000.webp; the car's number plate is blurred. `print` is the paper or film each stock is printed on
 * (public/looks/film/README.md); slides are scanned directly.
 */
const stocks = [
  { id: 'portra400', name: 'Portra 400', print: 'Printed on Portra Endura' },
  { id: 'ektar100', name: 'Ektar 100', print: 'Printed on Portra Endura' },
  { id: 'pro400h', name: 'Pro 400H', print: 'Printed on Crystal Archive' },
  { id: 'vision500t', name: 'Vision3 500T', print: 'Printed on Vision 2383' },
  { id: 'kodachrome64', name: 'Kodachrome 64', print: 'Slide' },
  { id: 'velvia100', name: 'Velvia 100', print: 'Slide' },
  { id: 'trix7266', name: 'Tri-X 7266', print: 'Black and white' },
];

const notes = [
  {
    title: 'Exposed, printed, scanned',
    body: 'Your RAW’s light exposes the film, the negative is printed on its paper, and the print is scanned. Emulsion uses darktable’s version of spektrafilm.',
  },
  {
    title: 'Grain made of grains',
    body: 'Film grain rebuilds the photo from individual grains at the speed you choose, calibrated to real lab scans. It starts at zero, so you decide how much.',
  },
  {
    title: 'Halation and glow',
    body: 'Light bounces off the film base and blooms through a diffusion filter: Black Pro-Mist, Pro-Mist, Glimmerglass or CineBloom. Both work under any look.',
  },
];

export default function Film() {
  const [active, setActive] = useState(0);
  // Only the stocks someone has picked are fetched. The photo on show stays until the new one has loaded.
  const [seen, setSeen] = useState<number[]>([0]);
  const [loaded, setLoaded] = useState<number[]>([0]);
  const [shown, setShown] = useState(0);
  if (shown !== active && loaded.includes(active)) setShown(active);
  const pick = (i: number) => {
    setActive(i);
    setSeen((s) => (s.includes(i) ? s : [...s, i]));
  };

  return (
    <section id="film" className="band">
      <div className="wrap wrap-wide band-inner">
        <div className="section-head">
          <h2 data-reveal className="h2" style={{ maxWidth: '16ch' }}>22 film stocks, on Spectral Film.</h2>
          <p data-reveal className="section-aside">
            Portra and Gold, Kodachrome and Velvia, Vision3 cinema film and more. Built on{' '}
            <a href="https://github.com/andreavolpato/spektrafilm">spektrafilm</a>, Andrea Volpato’s simulation of real
            film.
          </p>
        </div>

        <div data-reveal className="film-viewer">
          <div className="film-stage">
            {stocks.map((s, i) => seen.includes(i) && (
              <img
                key={s.id}
                className={i === shown ? 'look-img is-on' : 'look-img'}
                src={asset(`assets/film/${s.id}-1200.webp`)}
                srcSet={`${asset(`assets/film/${s.id}-1200.webp`)} 1200w, ${asset(`assets/film/${s.id}-2000.webp`)} 2000w`}
                sizes="(max-width: 900px) 100vw, 920px"
                alt={i === shown ? `A small teal car parked between houses on a Japanese street, on ${s.name}.` : ''}
                aria-hidden={i !== shown}
                loading={i === 0 ? 'lazy' : 'eager'}
                onLoad={() => setLoaded((l) => (l.includes(i) ? l : [...l, i]))}
                decoding="async"
              />
            ))}
          </div>
          <div className="film-list" role="group" aria-label="Film stock">
            {stocks.map((s, i) => (
              <button key={s.id} type="button" className="film-stock" aria-pressed={i === active} onClick={() => pick(i)}>
                <span className="film-name">{s.name}</span>
                <span className="film-print">{s.print}</span>
              </button>
            ))}
            <p className="film-more">One RAW through seven of the Spectral Film looks. Only the film changes.</p>
          </div>
        </div>

        <div className="notes">
          {notes.map((n) => (
            <div key={n.title}>
              <h3 className="h3 h3-sm">{n.title}</h3>
              <p className="body body-sm">{n.body}</p>
            </div>
          ))}
        </div>
        <p className="look-note">
          Film and filter names are trademarks of their owners. Emulsion is not affiliated with or endorsed by them.
        </p>
      </div>
    </section>
  );
}
