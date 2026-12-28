/** The answers of a streaming call of the public API (Connect, in JSON): each
 * message in an envelope of its own, of one byte of flags, four of length and
 * the message. The last envelope carries the call's failure, if any. */
import { UiError } from './errors';
import { readChunks } from './stream';
import type { ChunkOptions } from './stream';
import { record } from './types';

const HEAD = 5;
const LAST = 2;
/** The longest message taken: more than a page of a deployment's log. */
const MAX_MESSAGE = 32 * 1024 * 1024;

const wrong = () =>
  new UiError('invalid_response', 'The instance sent an unreadable stream.');

/** One message, as a streaming call sends its request. */
export function envelope(message: unknown): Uint8Array<ArrayBuffer> {
  const body = new TextEncoder().encode(JSON.stringify(message));
  const bytes = new Uint8Array(HEAD + body.length);
  new DataView(bytes.buffer).setUint32(1, body.length);
  bytes.set(body, HEAD);
  return bytes;
}

/**
 * Hands `onMessage` every message until the stream's end. `failure` makes the
 * error the last envelope names. A stream that stops without its last
 * envelope fails as `stream_interrupted`.
 */
export async function readConnectStream(
  body: ReadableStream<Uint8Array>,
  options: ChunkOptions,
  onMessage: (message: unknown) => void,
  failure: (error: Record<string, unknown>) => UiError,
): Promise<void> {
  /** What came and is not read yet: pieces, joined once a message is whole. */
  let pieces: Uint8Array[] = [];
  let held = 0;
  let wanted = HEAD;
  const joined = () => {
    if (pieces.length === 1) return pieces[0];
    const all = new Uint8Array(held);
    let at = 0;
    for (const piece of pieces) {
      all.set(piece, at);
      at += piece.length;
    }
    return all;
  };
  const ended = await readChunks(body, options, (chunk) => {
    pieces.push(chunk);
    held += chunk.length;
    while (held >= wanted) {
      const bytes = joined();
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      const flags = view.getUint8(0);
      const length = view.getUint32(1);
      // Compressed (1): never asked for.
      if (length > MAX_MESSAGE || (flags !== 0 && flags !== LAST))
        throw wrong();
      if (held < HEAD + length) {
        pieces = [bytes];
        wanted = HEAD + length;
        return false;
      }
      let message: unknown;
      try {
        message = JSON.parse(
          new TextDecoder().decode(bytes.subarray(HEAD, HEAD + length)),
        );
      } catch {
        throw wrong();
      }
      if (flags === LAST) {
        if (record(message) && record(message.error))
          throw failure(message.error);
        return true;
      }
      onMessage(message);
      const rest = bytes.subarray(HEAD + length);
      pieces = [rest];
      held = rest.length;
      wanted = HEAD;
    }
    return false;
  });
  if (!ended) throw new UiError('stream_interrupted', options.brokenMessage);
}
