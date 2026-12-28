/**
 * The health data types exist in the catalog, the App SDK and every shell.
 * The shells' cores are held to the shared table; this holds the catalog and
 * the SDK to it.
 */
import { describe, expect, it } from 'vitest';
import type {
  HealthType,
  WorkoutActivity,
  WritableHealthType,
} from '../../../../sdk-internal/app/src/native-health';
import {
  HEALTH_DATA_TYPES,
  WRITABLE_HEALTH_DATA_TYPES,
} from '../../../../packages/hatch-manifest/src/native-capabilities';
import english from '../../../../packages/hatch-platform-ui/locales/en.json';
import fixture from '../../../../clients/phone-core/fixtures/health/health.json';

/** Whether the SDK lets an App write each of its types: `tsc` checks it. */
const SDK: {
  [T in HealthType]: T extends WritableHealthType ? true : false;
} = {
  steps: true,
  distance: true,
  'cycling-distance': true,
  floors: true,
  'active-energy': true,
  'resting-energy': true,
  'exercise-minutes': false,
  'wheelchair-pushes': true,
  workouts: true,
  'heart-rate': true,
  'resting-heart-rate': true,
  'walking-heart-rate': false,
  'heart-rate-variability': false,
  'blood-oxygen': true,
  'respiratory-rate': true,
  'vo2-max': true,
  'blood-pressure': true,
  'blood-glucose': true,
  'body-temperature': true,
  sleep: true,
  mindfulness: true,
  weight: true,
  height: true,
  'body-fat': true,
  'lean-body-mass': true,
  water: true,
  'energy-eaten': true,
  caffeine: true,
  menstruation: true,
};

const ACTIVITIES: Record<WorkoutActivity, true> = {
  walking: true,
  running: true,
  cycling: true,
  hiking: true,
  swimming: true,
  rowing: true,
  elliptical: true,
  stairs: true,
  strength: true,
  yoga: true,
  pilates: true,
  hiit: true,
  dance: true,
  other: true,
};

describe('health data types', () => {
  it('are the same in the catalog, the SDK and the shells', () => {
    const shells = Object.entries(fixture.types).map(([type, { writable }]) => [
      type,
      writable,
    ]);
    const catalog = HEALTH_DATA_TYPES.map((type) => [
      type,
      WRITABLE_HEALTH_DATA_TYPES.includes(type),
    ]);
    expect(catalog).toEqual(shells);
    expect(Object.entries(SDK)).toEqual(shells);
  });

  it('have a name in "App permissions"', () => {
    const camelCase = (type: string) =>
      type.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase());
    expect(Object.keys(english.me.permissions.healthTypes)).toEqual(
      HEALTH_DATA_TYPES.map(camelCase),
    );
  });

  it('name workouts alike in the SDK and the shells', () => {
    expect(Object.keys(ACTIVITIES)).toEqual(fixture.activities);
  });
});
