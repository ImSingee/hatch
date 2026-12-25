/** Reading a picked picture file for upload as an icon. */
import { CodedError } from './error-codes';

const MAX_BYTES = 4 * 1024 * 1024;
export const ICON_FILE_ACCEPT = 'image/png,image/jpeg,image/webp';

/** The file's bytes as base64; the server decodes and re-encodes them. */
export async function iconFileBase64(file: File): Promise<string> {
  if (file.size > MAX_BYTES)
    throw new CodedError('Icon image exceeds 4 MB.', 'app.icon.tooLarge');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () =>
      reject(new CodedError('Could not read the file.', 'app.icon.readFailed'));
    reader.readAsDataURL(file);
  });
}
