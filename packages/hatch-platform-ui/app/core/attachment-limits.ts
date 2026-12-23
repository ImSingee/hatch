/** The largest file the instance takes (`PUT .../attachments/:id`). */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
/** At most this many files per pick, paste or drop. */
export const PICK_LIMIT = 10;
/** A photo's longer side, as the Web UI scales it: small enough to send
 * inline as an image the model sees. */
export const PHOTO_MAX_DIMENSION = 1280;

/** The images the model sees, as the instance's run API takes them. */
export const PHOTO_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);
