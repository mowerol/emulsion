// SPDX-License-Identifier: GPL-3.0-or-later
// The photo's name, capture time and size over the photo in Develop and the Library loupe (I).
import { photoSizes, takenLabel, type PixelSize } from '../library/photosize';
import { useExposure } from '../library/exposure';
import { rectFromTuple } from '../film/crop';
import { photoId, photoName } from '../library/copies';
import { useApp, type Photo } from '../library/store';
import { usePrefs } from './prefs';

const Size = ({ size }: { size: PixelSize }) => <>{size.w} × {size.h} · {size.mp}</>;

export function InfoOverlay({ photo }: { photo: Photo | null }) {
  const shown = usePrefs(p => p.infoOverlay);
  const facts = useExposure(photo, shown);
  // Develop knows the size it decoded; elsewhere it is read from the file's header.
  const developed = useApp(s => s.developSize?.path === photo?.path ? s.developSize : null);
  // While cropping, the frame being dragged.
  const draft = useApp(s => photo && s.cropEdit?.path === photoId(photo) ? s.cropEdit.draft : null);
  if (!shown || !photo) return null;
  const W = developed?.W ?? facts?.width, H = developed?.H ?? facts?.height;
  const camera = developed ? developed.frame ?? null : facts?.frame ? rectFromTuple(facts.frame) : null;
  const sizes = W && H ? photoSizes(draft ?? photo.recipe?.crop ?? null, camera, W, H) : null;
  const taken = takenLabel(facts?.taken);
  return <div className="info-overlay" role="group" aria-label="Photo info">
    <strong>{photoName(photo)}</strong>
    {taken && <span>{taken}</span>}
    {sizes && <span><Size size={sizes.photo} /></span>}
    {sizes?.frame && <span>{sizes.frame.asShot ? 'As shot' : 'Crop'} {sizes.frame.ratio} · <Size size={sizes.frame} /></span>}
  </div>;
}
