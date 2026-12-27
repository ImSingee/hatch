/**
 * The part of `nsh` the platform UI's state modules use beyond what
 * `sdk-internal/app/src/nsh-host.d.ts` declares, for the unit tests that
 * load them (`apps-state.test.ts`, which mocks `nsh`). `nsh check` checks
 * them against NSH's own declarations.
 */
declare module 'nsh' {
  export function untracked<T>(read: () => T): T;
  /** The rest of the signals `chat-state.ts` uses (`chat-state.test.ts`). */
  export function computed<T>(read: () => T): () => T;
  export function effect(run: () => void): void;
  export function batch(run: () => void): void;
  /** What `screens/page-address.ts` and `host/browser.ts` use. */
  export function cleanup(run: (() => void) | undefined): void;
  export const platform: { os: string; desktop: boolean };
  export const UrlScheme: {
    url(): string | null;
    setUrl(url: string, options?: { history: 'push' | 'replace' }): void;
    on(
      event: 'change' | 'open',
      listener: (moved: { url: string }) => void,
    ): () => void;
  };
  /** The app's language (`screens/context.ts`). */
  export function locale(): string;
  /** The app's key-value storage (`models-state.ts`; `dev-harness.test.ts`
   * loads `app/dev/harness.ts`). */
  export const Storage: {
    getItem(key: string): Promise<string | null>;
    setItem(key: string, value: string): Promise<void>;
  };
  /** What a pasted or dropped photo is scaled with (`host/handed.ts`). */
  export const Image: {
    getSize(url: string): Promise<{ width: number; height: number }>;
  };
  export class OffscreenCanvas {
    constructor(width: number, height: number);
    readonly width: number;
    readonly height: number;
    getContext(kind: '2d'): {
      fillStyle: string;
      fillRect(x: number, y: number, width: number, height: number): void;
      transform(...by: [number, number, number, number, number, number]): void;
      drawImage(
        url: string,
        x: number,
        y: number,
        width: number,
        height: number,
      ): void;
    };
    convertToBlob(options: { type: string; scale: number }): Promise<Blob>;
  }
  /** What a component returns (`host/api.ts`'s `Surface`). */
  export namespace JSX {
    type Element = unknown;
  }
}

/** The app's copy (`screens/context.ts`, loaded by `chat-state.test.ts`,
 * which replaces it). */
declare module 'nsh/i18n' {
  export function t(key: string, params?: Record<string, unknown>): string;
}

/** The types `chat-state.ts` takes from `@hatch/ui`, from their source. */
declare module '@hatch/ui' {
  export type AskDraft =
    import('../../../sdk-internal/ui/src/chat/rules').AskDraft;
  export type ComposerMention =
    import('../../../sdk-internal/ui/src/chat/mentions').ComposerMention;
}
