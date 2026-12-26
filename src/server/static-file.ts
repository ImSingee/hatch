/** Server-only: files whose name changes with their content. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { acceptedCodings } from '~lib/accept-encoding';

const CONTENT_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.css': 'text/css; charset=utf-8',
  '.bin': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * Answers `file` for good (`immutable`), as the precompressed copy beside it
 * (`.br`, `.gz`) that the client accepts. The caller has checked the path.
 */
export async function serveImmutableFile(
  file: string,
  acceptEncoding: string | null,
): Promise<Response> {
  const accepts = acceptedCodings(acceptEncoding);
  const variants: [string, string | null][] = [
    ...(accepts('br') ? [[`${file}.br`, 'br'] as [string, string]] : []),
    ...(accepts('gzip') ? [[`${file}.gz`, 'gzip'] as [string, string]] : []),
    ...(accepts('identity') ? [[file, null] as [string, null]] : []),
  ];
  for (const [candidate, encoding] of variants) {
    let data: Buffer;
    try {
      data = await fs.readFile(candidate);
    } catch {
      continue;
    }
    const headers: Record<string, string> = {
      'content-type':
        CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream',
      'cache-control': 'public, max-age=31536000, immutable',
      vary: 'accept-encoding',
      'x-content-type-options': 'nosniff',
    };
    if (encoding) headers['content-encoding'] = encoding;
    return new Response(new Uint8Array(data), { headers });
  }
  // The file exists, but the client accepts none of its representations.
  const exists = await fs
    .stat(file)
    .then((stats) => stats.isFile())
    .catch(() => false);
  return exists
    ? new Response('Not acceptable', {
        status: 406,
        headers: { vary: 'accept-encoding' },
      })
    : new Response('Not found', { status: 404 });
}
