/**
 * How a camera's photo is to be turned: a JPEG stores the picture as the
 * sensor saw it, and an EXIF orientation from 1 (as stored) to 8.
 */

const ORIENTATION = 0x0112;
const SHORT = 3;

/** Takes the orientation out of a JPEG: returns it, and sets it to 1 in
 * `bytes`. 1 for a photo without one, or bytes that are no JPEG. */
export function takeOrientation(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    if (view.getUint16(0) !== 0xffd8) return 1;
    let at = 2;
    for (;;) {
      const marker = view.getUint16(at);
      // The picture itself: its headers are over.
      if (marker >> 8 !== 0xff || marker === 0xffda) return 1;
      // `Exif\0\0`, before a TIFF file of its own.
      if (marker === 0xffe1 && view.getUint32(at + 4) === 0x45786966)
        return takeFromTiff(view, at + 10);
      at += 2 + view.getUint16(at + 2);
    }
  } catch {
    // Cut short: read as a photo without one.
    return 1;
  }
}

function takeFromTiff(view: DataView, tiff: number): number {
  const little = view.getUint16(tiff) === 0x4949;
  const entries = tiff + view.getUint32(tiff + 4, little);
  const count = view.getUint16(entries, little);
  for (let index = 0; index < count; index += 1) {
    const entry = entries + 2 + index * 12;
    if (view.getUint16(entry, little) !== ORIENTATION) continue;
    const turn = view.getUint16(entry + 8, little);
    if (view.getUint16(entry + 2, little) !== SHORT || turn < 1 || turn > 8)
      return 1;
    view.setUint16(entry + 8, 1, little);
    return turn;
  }
  return 1;
}

/** A canvas transform. */
export type Turn = [number, number, number, number, number, number];

/** Whether the photo shows as wide as it is stored high. */
export const turnsSideways = (orientation: number) => orientation >= 5;

/** The transform that shows a photo of this orientation upright, drawn at
 * `width` by `height` as it is stored. */
export function turnUpright(
  orientation: number,
  width: number,
  height: number,
): Turn {
  switch (orientation) {
    case 2:
      return [-1, 0, 0, 1, width, 0];
    case 3:
      return [-1, 0, 0, -1, width, height];
    case 4:
      return [1, 0, 0, -1, 0, height];
    case 5:
      return [0, 1, 1, 0, 0, 0];
    case 6:
      return [0, 1, -1, 0, height, 0];
    case 7:
      return [0, -1, -1, 0, height, width];
    case 8:
      return [0, -1, 1, 0, 0, width];
    default:
      return [1, 0, 0, 1, 0, 0];
  }
}
