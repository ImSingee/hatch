/**
 * The server entry TanStack Start loads. It is Start's own default, with two
 * additions: pages the other web UI answers (`src/server/web-ui.ts`), and the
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
import { preferredCoding } from '~lib/accept-encoding';
import { PAGE_HEADERS, answerWebUi, nshFilesIfChosen } from '~server/web-ui';
import { markNshChosen } from '~/web-ui';

/** The shell is rendered per request, so use a quick level. */
const BROTLI = { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } };

const ENCODERS = {
  br: (page: Uint8Array) => promisify(brotliCompress)(page, BROTLI),
  gzip: (page: Uint8Array) => promisify(gzip)(page),
};

/** `page`, compressed when the client accepts it. */
async function compressed(request: Request, page: Response): Promise<Response> {
  const coding = preferredCoding(request.headers.get('accept-encoding'), [
    'br',
    'gzip',
  ]);
  if (!coding) return page;
  const body = await ENCODERS[coding](new Uint8Array(await page.arrayBuffer()));
  const headers = new Headers(page.headers);
  headers.set('content-encoding', coding);
  return new Response(new Uint8Array(body), {
    status: page.status,
    statusText: page.statusText,
    headers,
  });
}

const reactShell = defineHandlerCallback(async (context) => {
  const result = await defaultStreamHandler(context);
  const shell = 'response' in result ? result.response : result;
  shell.headers.set('cache-control', PAGE_HEADERS['cache-control']);
  shell.headers.append('vary', PAGE_HEADERS.vary);
  const nshFiles = await nshFilesIfChosen(context.request);
  const page = nshFiles
    ? new Response(markNshChosen(await shell.text(), nshFiles), shell)
    : shell;
  const answer = await compressed(context.request, page);
  // Untouched, it stays in what Start handed over, which owns its stream.
  return answer === shell ? result : answer;
});

const start = createStartHandler(reactShell);

export default createServerEntry({
  async fetch(request, options) {
    const page = await answerWebUi(request);
    if (!page) return start(request, options);
    return page.body ? compressed(request, page) : page;
  },
});
