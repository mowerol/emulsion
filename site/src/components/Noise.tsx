import { site } from '../site.ts';
import Compare from './Compare.tsx';
import Rows from './Rows.tsx';

const tools = [
  {
    title: 'Strand detail',
    body: 'Brings back the texture in fur and hair that noise reduction smooths away. Set it true to the scene, or crisper.',
  },
  {
    title: 'RawNIND',
    body: 'A second AI model, for Fujifilm’s X-Trans files and Bayer files alike. NoiseTamer needs a Bayer sensor, which most cameras outside Fujifilm’s X series have.',
  },
  {
    title: 'Colour fringes and hot pixels',
    body: 'Line up red and blue towards the corners without a lens profile, and clear the stray bright dots of long exposures.',
  },
  {
    title: 'Capture sharpening',
    body: 'RawTherapee’s Richardson–Lucy deconvolution recovers the fine detail your lens and sensor softened.',
  },
];

export default function Noise() {
  return (
    <section id="denoise" className="wrap sec">
      <div className="section-head">
        <h2 data-reveal className="h2" style={{ maxWidth: '16ch' }}>Denoising that keeps the detail.</h2>
        <p data-reveal className="section-aside">
          NoiseTamer, new in 0.4, is an AI model made for Emulsion. It cleans the sensor data itself, before your photo
          is developed.
        </p>
      </div>

      <figure data-reveal className="noise-figure">
        <div className="noise-stage">
          <Compare
            before={site.noiseCompare.before}
            after={site.noiseCompare.after}
            alt="A close crop of a dog's face shot at ISO 12800: heavy colour noise on one side of the divider, clean fur and clear eyes on the other."
            beforeLabel="Original"
            afterLabel="NoiseTamer"
            radius={14}
          />
        </div>
        <figcaption className="look-picker-label">A close crop at ISO 12800 from an OM System OM-3, a Micro Four Thirds camera. Drag to compare.</figcaption>
      </figure>

      <Rows items={tools} />
    </section>
  );
}
