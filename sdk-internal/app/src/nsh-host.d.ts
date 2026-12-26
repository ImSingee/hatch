/**
 * The part of NSH's `nsh` module the native bridge uses. NSH supplies the
 * real module (and its full declarations) when it bundles and checks an App;
 * this declaration only lets the SDK build type-check against it. The public
 * declarations of `native-media` name these exports, and resolve to NSH's own
 * in an App; no other entry's do.
 */
declare module 'nsh' {
  export const host: {
    readonly params: Readonly<Record<string, unknown>>;
    call<T = unknown>(
      name: string,
      args?: unknown,
      options?: { timeout?: number },
    ): Promise<T>;
    post(name: string, data?: unknown): void;
    on(event: string, listener: (payload: unknown) => void): () => void;
    available(): boolean;
  };
  export function setTheme(theme: unknown): void;
  export interface Signal<T> {
    (): T;
    set(value: T): void;
    update(fn: (value: T) => T): void;
  }
  export function signal<T>(value: T): Signal<T>;
  export function cleanup(fn: () => void): void;
  export class AudioPlayer {
    constructor(src: string);
  }
  export class Sound {
    private constructor();
  }
  export const Video: (props: object) => object;
  export function nativeComponent(
    name: string,
    spec: { props: readonly string[] },
  ): (props: object) => object;
}
