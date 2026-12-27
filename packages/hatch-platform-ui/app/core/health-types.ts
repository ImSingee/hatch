/** The types of health data an App may be allowed (`docs/health.md`). */
import { t } from 'nsh/i18n';

const NAMES: Readonly<Record<string, () => string>> = {
  steps: () => t('me.permissions.healthTypes.steps'),
  distance: () => t('me.permissions.healthTypes.distance'),
  'cycling-distance': () => t('me.permissions.healthTypes.cyclingDistance'),
  floors: () => t('me.permissions.healthTypes.floors'),
  'active-energy': () => t('me.permissions.healthTypes.activeEnergy'),
  'resting-energy': () => t('me.permissions.healthTypes.restingEnergy'),
  'exercise-minutes': () => t('me.permissions.healthTypes.exerciseMinutes'),
  'wheelchair-pushes': () => t('me.permissions.healthTypes.wheelchairPushes'),
  workouts: () => t('me.permissions.healthTypes.workouts'),
  'heart-rate': () => t('me.permissions.healthTypes.heartRate'),
  'resting-heart-rate': () => t('me.permissions.healthTypes.restingHeartRate'),
  'walking-heart-rate': () => t('me.permissions.healthTypes.walkingHeartRate'),
  'heart-rate-variability': () =>
    t('me.permissions.healthTypes.heartRateVariability'),
  'blood-oxygen': () => t('me.permissions.healthTypes.bloodOxygen'),
  'respiratory-rate': () => t('me.permissions.healthTypes.respiratoryRate'),
  'vo2-max': () => t('me.permissions.healthTypes.vo2Max'),
  'blood-pressure': () => t('me.permissions.healthTypes.bloodPressure'),
  'blood-glucose': () => t('me.permissions.healthTypes.bloodGlucose'),
  'body-temperature': () => t('me.permissions.healthTypes.bodyTemperature'),
  sleep: () => t('me.permissions.healthTypes.sleep'),
  mindfulness: () => t('me.permissions.healthTypes.mindfulness'),
  weight: () => t('me.permissions.healthTypes.weight'),
  height: () => t('me.permissions.healthTypes.height'),
  'body-fat': () => t('me.permissions.healthTypes.bodyFat'),
  'lean-body-mass': () => t('me.permissions.healthTypes.leanBodyMass'),
  water: () => t('me.permissions.healthTypes.water'),
  'energy-eaten': () => t('me.permissions.healthTypes.energyEaten'),
  caffeine: () => t('me.permissions.healthTypes.caffeine'),
  menstruation: () => t('me.permissions.healthTypes.menstruation'),
};

/** The type in the user's words; one of a newer host by its id. */
export function healthTypeName(type: string): string {
  return Object.hasOwn(NAMES, type) ? NAMES[type]() : type;
}
