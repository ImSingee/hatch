/**
 * The part of `nsh` the platform UI's state modules use beyond what
 * `sdk-internal/app/src/nsh-host.d.ts` declares, for the unit tests that
 * load them (`apps-state.test.ts`, which mocks `nsh`). `nsh check` checks
 * them against NSH's own declarations.
 */
declare module 'nsh' {
  export function untracked<T>(read: () => T): T;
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
