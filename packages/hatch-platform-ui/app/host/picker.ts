/**
 * Photos and files from NSH's `Picker`, which every platform's engine has;
 * a host takes over a source only where the contract names one
 * (`camera.capture`).
 */
import { Picker } from 'nsh';
import {
  MAX_ATTACHMENT_BYTES,
  PHOTO_MAX_DIMENSION,
  PICK_LIMIT,
} from '../core/attachment-limits';
import type { LocalFile } from './api';

export async function pickPhotos(): Promise<LocalFile[]> {
  const images = await Picker.pickImages({
    multiple: true,
    limit: PICK_LIMIT,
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
    limit: PICK_LIMIT,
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

/** The longer side of a picture of the user: the instance keeps a square of
 * 256 pixels at most. */
const PICTURE_MAX_DIMENSION = 1024;

/** One picture; `null` when the user picked none. One larger than
 * `maxDimension` is made smaller, which makes a JPEG of all but a PNG. */
export async function pickPicture(
  maxDimension = PICTURE_MAX_DIMENSION,
): Promise<Blob | null> {
  const [picked] = await Picker.pickImages({ maxDimension });
  return picked?.file ?? null;
}

/** The text of one small file; `null` when the user picked none, `text: null`
 * when it is larger than `maxSize` bytes or cannot be read. */
export async function pickText(
  maxSize: number,
): Promise<{ name: string; text: string | null } | null> {
  const [picked] = await Picker.pickFiles({ maxSize });
  if (!picked) return null;
  const { name, size, status, file } = picked;
  return {
    name,
    text:
      status === 'read' && file && size <= maxSize ? await file.text() : null,
  };
}
