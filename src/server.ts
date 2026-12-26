/**
 * The server entry TanStack Start loads. It is Start's own default, with the
 * platform's page shell compressed for clients that accept it. The static
 * files beside it are compressed at build time (`vite.config.ts`).
 *
 * Only pages the router renders pass through the callback. Server routes
 * (App pages and runtimes, Connect RPC, event streams, authentication) and
 * Server Functions answer by themselves and stay as they are. The shell
 * renders no route (`ssr: false` on the root), so it holds no user data or
 * secret that its compressed size could give away.
 */
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import {
  createStartHandler,
  defaultStreamHandler,
  defineHandlerCallback,
} from '@tanstack/react-start/server';
import { createServerEntry } from '@tanstack/react-start/server-entry';
import { codingWeights } from '~lib/accept-encoding';

/** The shell is rendered per request, so use a quick level. */
const BROTLI = { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } };

const ENCODERS = [
  ['br', (page: Uint8Array) => promisify(brotliCompress)(page, BROTLI)],
  ['gzip', (page: Uint8Array) => promisify(gzip)(page)],
] as const;

const compressedShell = defineHandlerCallback(async (context) => {
  const result = await defaultStreamHandler(context);
  const shell = 'response' in result ? result.response : result;
  shell.headers.append('vary', 'accept-encoding');

  const weightOf = codingWeights(
    context.request.headers.get('accept-encoding'),
  );
  // The sort is stable, so Brotli wins a tie.
  const [best] = ENCODERS.filter(([coding]) => weightOf(coding) > 0).sort(
    ([a], [b]) => weightOf(b) - weightOf(a),
  );
  if (!best) return result;

  const [coding, encode] = best;
  const page = await encode(new Uint8Array(await shell.arrayBuffer()));
  const headers = new Headers(shell.headers);
  headers.set('content-encoding', coding);
  return new Response(new Uint8Array(page), {
    status: shell.status,
    statusText: shell.statusText,
    headers,
  });
});

export default createServerEntry({
  fetch: createStartHandler(compressedShell),
});
