import { site } from '../site.ts';
import Shot from './Shot.tsx';

const tools = [
  { title: 'Masks', body: 'Click an object or select the sky, then refine it with brushes, gradients, and colour and brightness ranges.' },
  { title: 'Remove', body: 'Paint over a stray wire or the occasional photobomber, and it’s filled in from the scene around it.' },
  { title: 'Heal and clone', body: 'Clear dust spots and small marks with darktable’s retouching tools.' },
];

export default function LocalAI() {
  return (
    <section id="features" className="wrap sec">
      <div className="section-head">
        <h2 data-reveal className="h2" style={{ maxWidth: '14ch' }}>AI that never leaves your machine.</h2>
        <p data-reveal className="section-aside">
          Masking, removal and noise reduction all run on your own Mac, with no uploads, credits or queues.
        </p>
      </div>

      <div data-reveal className="split">
        <div className="split-media">
          <Shot
            video={site.masksVideo.mp4 || undefined}
            src={site.masksVideo.poster}
            alt="Clicking three cows in a field with the AI object mask: each one fills with the yellow mask overlay."
            placeholder="Screen recording: AI object masks picked out with a click"
            radius={14}
          />
        </div>
        <div className="split-list">
          {tools.map((t) => (
            <div key={t.title}>
              <h3 className="h3 h3-sm">{t.title}</h3>
              <p className="body body-sm">{t.body}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
