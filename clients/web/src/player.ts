/**
 * The part of NSH's web player a page's host uses (`nsh.js` of the pinned
 * release: `createPlayer`'s `host`, `hostEvent` and `registerComponent`).
 */

export type NativeComponentView = {
  element: HTMLElement;
  setProp(name: string, value: unknown): void;
  destroy?(): void;
};

export type Player = {
  /** Sends the UI's `host.on` listeners an event; one sent before the UI
   * runs waits for it. */
  hostEvent(event: string, payload?: unknown): void;
  registerComponent(name: string, factory: () => NativeComponentView): void;
};

/** What `createPlayer` takes as `host`. A throw or a rejection rejects the
 * UI's call; `host.post` comes here too, with its answer dropped. */
export type PageHost = {
  call(name: string, args: unknown): unknown;
};
