/** Picture files the Agent reads to look at. */
import { z } from 'zod';
import type { JsonValue } from '~/db/schema';

export const imageMimeTypeSchema = z.enum([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);
type ImageMimeType = z.infer<typeof imageMimeTypeSchema>;

/** Under the 5 MB of base64 the strictest provider takes per picture. */
export const MAX_IMAGE_FILE_BYTES = 3_700_000;

/** The type a picture's first bytes name, or null for anything else. */
export function imageMimeType(bytes: Buffer): ImageMimeType | null {
  const ascii = (start: number, end: number) =>
    bytes.toString('latin1', start, end);
  if (ascii(0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png';
  if (ascii(0, 3) === '\xff\xd8\xff') return 'image/jpeg';
  if (/^GIF8[79]a$/.test(ascii(0, 6))) return 'image/gif';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/**
 * The transcript to store, without the pictures tools returned. The model
 * sees them until the run ends; kept for good, every screenshot would be
 * stored and sent again with each later message. The files are still there.
 */
export function withoutToolImages(messages: JsonValue[]): JsonValue[] {
  return messages.map((message) => {
    if (!message || typeof message !== 'object' || Array.isArray(message))
      return message;
    const { role, content } = message;
    if (role !== 'toolResult' || !Array.isArray(content)) return message;
    const isImage = (block: JsonValue | undefined) =>
      !!block &&
      typeof block === 'object' &&
      !Array.isArray(block) &&
      block.type === 'image';
    if (!content.some(isImage)) return message;
    return {
      ...message,
      content: content.map((block) =>
        isImage(block)
          ? {
              type: 'text',
              text: '[You saw this picture in an earlier turn. Read the file again to see it as it is now.]',
            }
          : block,
      ),
    };
  });
}
