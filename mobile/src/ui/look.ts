import { Platform } from 'react-native';
import { controlsFor, weightsFor, type Look, type Weights } from './habits';

export type { Look } from './habits';

/** The habits this phone's platform follows (`habits.ts`). */
export const look: Look = Platform.OS === 'android' ? 'android' : 'ios';

/** The value for this platform's look. */
export function byLook<T>(values: { ios: T; android: T }): T {
  return values[look];
}

/** Weight roles on this platform (`weightsFor`). */
export const weights: Weights = weightsFor(look);

/** Control sizes on this platform (`controlsFor`). */
export const controls = controlsFor(look);

/**
 * A surface's shadow: iOS floats sheets and cards on it; Material 3 fills
 * them without elevation.
 */
export function raised(shadow: string): string | undefined {
  return look === 'ios' ? shadow : undefined;
}
