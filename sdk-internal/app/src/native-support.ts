/** What the running shell offers this App (`hatch.native.supports`). */
import { callHost } from './native-bridge.js';

/** NSH's code for a feature this platform does not provide. */
export const FEATURE_UNAVAILABLE = 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM';

/**
 * What the running shell says about native capabilities: those the App can
 * use here (`capabilities`: offered by the shell and granted to the App),
 * each set alone, and the shell's capability catalog version. The web
 * player offers none. `device` is what `device` can do here, which needs no
 * capability.
 */
export type NativeSupport = {
  capabilities: string[];
  offered: string[];
  granted: string[];
  catalogVersion: number | null;
  device: string[];
};

/** The shell's answer is fixed while the App runs (its grant is). */
let supportAnswer: Promise<NativeSupport> | undefined;

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

/** The shell's native capability answer (`hatch.native.supports`). */
export function nativeSupport(): Promise<NativeSupport> {
  supportAnswer ??= callHost<Record<string, unknown>>(
    'hatch.native.supports',
    {},
  ).then(
    (answer) => ({
      capabilities: strings(answer.capabilities),
      offered: strings(answer.offered),
      granted: strings(answer.granted),
      catalogVersion:
        typeof answer.catalogVersion === 'number'
          ? answer.catalogVersion
          : null,
      device: strings(answer.device),
    }),
    // A shell that cannot answer offers nothing for now; the next check
    // asks again.
    () => {
      supportAnswer = undefined;
      return {
        capabilities: [],
        offered: [],
        granted: [],
        catalogVersion: null,
        device: [],
      };
    },
  );
  return supportAnswer;
}
