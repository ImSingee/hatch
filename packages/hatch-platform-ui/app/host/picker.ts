/**
 * Photos and files from NSH's `Picker`, which every platform's engine has;
 * a host takes over a source only where the contract names one
 * (`camera.capture`).
 */
import { Picker } from 'nsh';
import type { LocalFile } from './api';

/** The largest file the instance takes (`PUT .../attachments/:id`). */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
/** At most this many files per pick. */
const LIMIT = 10;
/** A photo's longer side, as the Web UI scales it: small enough to send
 * inline as an image the model sees. */
const PHOTO_MAX_DIMENSION = 1280;

export async function pickPhotos(): Promise<LocalFile[]> {
  const images = await Picker.pickImages({
    multiple: true,
    limit: LIMIT,
    maxDimension: PHOTO_MAX_DIMENSION,
  });
  return images.map(({ file }) => ({
    name: file.name,
    type: file.type || 'image/jpeg',
    size: file.size,
    image: true,
    photo: true,
    stream: file.size > MAX_ATTACHMENT_BYTES ? null : () => file.stream(),
  }));
}

export async function pickFiles(): Promise<LocalFile[]> {
  const files = await Picker.pickFiles({
    multiple: true,
    limit: LIMIT,
    maxSize: MAX_ATTACHMENT_BYTES,
  });
  return files.map((picked) => {
    const file = picked.file;
    return {
      name: picked.name,
      type: picked.type,
      size: picked.size,
      image: picked.type.startsWith('image/'),
      photo: false,
      stream:
        picked.status === 'read' && file && picked.size <= MAX_ATTACHMENT_BYTES
          ? () => file.stream()
          : null,
    };
  });
}
