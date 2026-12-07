/**
 * The part of `nsh` the platform UI's state modules use beyond what
 * `sdk-internal/app/src/nsh-host.d.ts` declares, for the unit tests that
 * load them (`apps-state.test.ts`, which mocks `nsh`). `nsh check` checks
 * them against NSH's own declarations.
 */
declare module 'nsh' {
  export function untracked<T>(read: () => T): T;
  /** What a component returns (`host/api.ts`'s `Surface`). */
  export namespace JSX {
    type Element = unknown;
  }
}
