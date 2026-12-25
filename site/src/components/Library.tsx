import Rows from './Rows.tsx';

const items = [
  {
    title: 'Import and cull',
    body: 'Bring in folders where they already are. Rate, label, flag and reject in Grid or Loupe with Lightroom’s keys.',
  },
  {
    title: 'Find anything',
    body: 'Filter by camera, lens, focal length, ISO, file type, rating or keyword, search by filename, and gather photos into collections and smart collections.',
  },
  {
    title: 'Compare Photos',
    body: 'Put two edited photos side by side, with zoom and pan linked, and pick the keeper.',
  },
  {
    title: 'Copies, presets and sync',
    body: 'Keep several versions of a photo as virtual copies, save presets, and paste settings across a shoot. Every edit can be undone.',
  },
  {
    title: 'Works alongside Lightroom',
    body: 'Read stars, colour labels, rejects, keywords and IPTC fields from XMP sidecars. Turn on metadata sharing in Settings to write changes back for Lightroom, Bridge and other apps.',
  },
  {
    title: 'Export',
    body: 'JPEG, or 8- and 16-bit TIFF and PNG with an embedded sRGB profile, named by your own filename templates and saved as export presets.',
  },
];

export default function Library() {
  return (
    <section id="library" className="wrap sec">
      <div className="section-head">
        <h2 data-reveal className="h2" style={{ maxWidth: '14ch' }}>From the card to the finished set.</h2>
        <p data-reveal className="section-aside">
          Emulsion works on your photos where they are and never changes the originals.
        </p>
      </div>
      <Rows items={items} />
    </section>
  );
}
