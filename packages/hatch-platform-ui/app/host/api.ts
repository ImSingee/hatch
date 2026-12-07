/**
 * What the screens use of the host, whichever adapter provides it: the
 * native host over `hatch.host.*` (`bridge.ts`), or the dev harness's mock
 * (`../dev/mock-host.ts`).
 */
import type { HelloResponse, HostSession, SessionExpired } from './contract';

/** Where an attachment comes from. `camera` only where the host lists the
 * `camera.capture` capability. */
export type PickSource = 'photos' | 'files' | 'camera';

/** A file the user picked, read lazily. `stream` is null for a file over
 * the size the picker reads. */
export type LocalFile = {
  name: string;
  type: string;
  size: number;
  image: boolean;
  /** A photo (the photo library or the camera): the message carries it as
   * an image the model sees, not as a file. */
  photo: boolean;
  stream: (() => ReadableStream<Uint8Array>) | null;
};

export interface HostApi {
  /** The host's answer to `hello`. */
  readonly hello: HelloResponse;
  /** The instance and the signed-in user; `null` while signed out. */
  session(): Promise<HostSession>;
  /** The host signed in again, switched or signed out. */
  onSessionChanged(listener: (session: HostSession) => void): () => void;
  /** Tells the host the instance refused the token. */
  sessionExpired(expired: SessionExpired): void;
  /** Opens a link outside the UI. */
  openUrl(url: string): Promise<void>;
  /** The sources the attach button offers. */
  sources(): PickSource[];
  /** Lets the user pick files; `[]` when they cancel. */
  pick(source: PickSource): Promise<LocalFile[]>;
}
