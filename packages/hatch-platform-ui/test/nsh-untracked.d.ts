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
  /** The app's language (`screens/context.ts`). */
  export function locale(): string;
  /** The app's key-value storage (`models-state.ts`; `dev-harness.test.ts`
   * loads `app/dev/harness.ts`). */
  export const Storage: {
    getItem(key: string): Promise<string | null>;
    setItem(key: string, value: string): Promise<void>;
  };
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
