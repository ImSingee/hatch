/**
 * Server-only: the internal REST API the Agent Runner calls
 * (bearer-authenticated by internal-server.ts before requests reach here).
 * Platform capabilities are public RPCs that the Agent reaches through the
 * `hatch` CLI with its Run credential; only Runner plumbing lives here.
 *
 * Routes:
 *   POST /internal/api/runs/:runId/token {runnerId}
 *                                                → a fresh Run credential
 *   GET  /internal/api/agent-sessions/:sessionId/attachments/:attachmentId
 *                                                → the attachment bytes
 *   PUT  (the same path)                         ← a picture the Agent looked at
 *   /internal/api/builds/*                       → the Builder API
 *                                                  (src/builder/protocol.ts)
 */
import type http from 'node:http';
import { z } from 'zod';
import { AppError } from '~server/errors';
import { mintRunToken, RunTokenError } from './run-auth';
import { Readable } from 'node:stream';
import { imageMimeTypeSchema, MAX_IMAGE_FILE_BYTES } from '~agent/image-files';
import {
  getAgentAttachment,
  uploadAgentAttachment,
} from '~server/agent-attachments';
import { handleBuilderApiRequest } from '~server/apps/builder-api';

/** JSON body cap: the only body is a small Run token request. */
const MAX_BODY_BYTES = 64 * 1024;

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('aborted', onAborted);
      req.off('error', onError);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const succeed = (value: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const onData = (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        req.destroy();
        fail(new AppError('Payload too large.', 413));
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      if (chunks.length === 0) {
        succeed(undefined);
        return;
      }
      try {
        succeed(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        fail(new AppError('Invalid JSON body.', 400));
      }
    };
    const onAborted = () => {
      fail(new AppError('Request body was aborted.', 400));
    };
    const onError = (error: Error) => fail(error);

    req.on('data', onData);
    req.once('end', onEnd);
    req.once('aborted', onAborted);
    req.once('error', onError);
    if (req.destroyed && !req.complete) onAborted();
  });
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

/**
 * The resource an internal request addresses, as dispatch reads it. The
 * internal server authenticates by this same reading, so a path whose raw
 * text names one resource (`/internal/api/builds/../runs/...`, `//`) cannot
 * be authenticated as that resource and dispatched to another.
 */
export function internalApiRoute(
  rawUrl: string | undefined,
): { resource: string; rest: string[] } | null {
  let url: URL;
  try {
    url = new URL(rawUrl ?? '/', 'http://internal');
  } catch {
    return null;
  }
  const segments = url.pathname.split('/').filter(Boolean);
  // Expect ['internal', 'api', resource, ...rest].
  if (segments[0] !== 'internal' || segments[1] !== 'api' || !segments[2]) {
    return null;
  }
  const [, , resource, ...rest] = segments;
  return { resource, rest };
}

export async function handleInternalApiRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> {
  try {
    const route = internalApiRoute(req.url);
    if (!route) throw new AppError('Not found.', 404);
    const { resource, rest } = route;
    const method = req.method ?? 'GET';

    // POST /internal/api/runs/:runId/token {runnerId}: a fresh short-lived
    // Agent Run credential, used by the public platform API. Renewal uses this call.
    if (
      resource === 'runs' &&
      rest.length === 2 &&
      rest[1] === 'token' &&
      method === 'POST'
    ) {
      const body = z
        .object({ runnerId: z.string().min(1).max(191) })
        .strict()
        .safeParse(await readJsonBody(req));
      if (!body.success)
        throw new AppError('Expected a body of exactly { runnerId }.', 400);
      res.setHeader('cache-control', 'no-store');
      json(
        res,
        200,
        await mintRunToken(decodeURIComponent(rest[0]), body.data.runnerId),
      );
      return;
    }
    if (resource === 'builds') {
      await handleBuilderApiRequest(req, res, rest.map(decodeURIComponent));
      return;
    }
    if (resource === 'agent-sessions') {
      await handleAgentSessions(req, res, method, rest);
      return;
    }
    throw new AppError('Not found.', 404);
  } catch (error) {
    if (error instanceof RunTokenError) {
      json(res, error.code === 'runner_not_connected' ? 403 : 401, {
        error: error.code,
      });
      return;
    }
    const status = error instanceof AppError ? error.status : 500;
    if (status >= 500) console.error('[agent-internal] request failed:', error);
    // The rest of an oversized body is not read: answer, then close.
    if (status === 413) res.setHeader('connection', 'close');
    json(res, status, {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function handleAgentSessions(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  method: string,
  rest: string[],
): Promise<void> {
  if (
    !['GET', 'PUT'].includes(method) ||
    rest.length !== 3 ||
    rest[1] !== 'attachments'
  ) {
    throw new AppError('Not found.', 404);
  }
  const sessionId = decodeURIComponent(rest[0]);
  const attachmentId = decodeURIComponent(rest[2]);
  if (method === 'PUT') {
    const type = imageMimeTypeSchema.safeParse(req.headers['content-type']);
    if (!type.success) throw new AppError('Expected a picture.', 415);
    const size = Number(req.headers['content-length']);
    if (!(size > 0 && size <= MAX_IMAGE_FILE_BYTES))
      throw new AppError('The picture is too large.', 413);
    const attachment = await uploadAgentAttachment({
      id: attachmentId,
      sessionId,
      name: decodeURIComponent(String(req.headers['x-attachment-name'] ?? '')),
      contentType: type.data,
      body: Readable.toWeb(req) as ReadableStream<Uint8Array>,
      declaredBytes: size,
      attached: true,
    });
    json(res, 200, { attachment });
    return;
  }
  const got = await getAgentAttachment(attachmentId, sessionId);
  if (!got) throw new AppError('Attachment not found.', 404);
  res.writeHead(200, {
    'content-type': got.attachment.mimeType,
    'content-length': String(got.attachment.size),
    'x-attachment-name': encodeURIComponent(got.attachment.name),
    'cache-control': 'private, no-store',
  });
  res.end(got.body);
}
