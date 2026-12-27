# Health data

Read this reference when the user wants a native App to show or keep steps,
sleep, weight, heart rate, workouts or other health data of their phone.

The data is in the phone's own health store (Apple Health, or Health Connect on
Android) and belongs to the person who holds the phone. The App reads it on the
phone while it is open and sends to its backend what it needs there. Only
Hatch's apps for iOS and for Android 14 and later offer this, so the App must
work without it.

## Declaring

Name what the App reads and what it writes, and nothing it does not use. The
user is asked about every type by name.

```ts
native: [
  { id: 'health', params: { read: ['steps', 'sleep', 'weight'], write: ['weight'] } },
],
```

Writing does not include reading. The user then grants it on the App's manage
page ([Native capabilities](native-capabilities.md)).

| What                                 | Types                                                                                                                                                                         |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Activity: the sum of a day           | `steps`, `floors`, `wheelchair-pushes` (count), `distance`, `cycling-distance` ² (m), `active-energy`, `resting-energy` ² (kcal), `exercise-minutes` ¹ ² (min)                |
| Eaten and drunk: the sum of a day    | `water` (ml), `energy-eaten` (kcal), `caffeine` (mg)                                                                                                                          |
| Lowest, highest and average of a day | `heart-rate` (bpm), `blood-oxygen` (%), `respiratory-rate` (/min), `blood-glucose` (mmol/L), `body-temperature` (°C)                                                          |
| Average of a day                     | `resting-heart-rate`, `walking-heart-rate` ¹ ² (bpm), `heart-rate-variability` ¹ (ms), `vo2-max` (ml/(kg·min)), `weight`, `lean-body-mass` (kg), `height` (m), `body-fat` (%) |
| Two numbers                          | `blood-pressure` (mmHg): `systolic`, `diastolic`                                                                                                                              |
| Periods                              | `workouts` with an `activity`, `sleep` with a `stage`, `mindfulness`, `menstruation` with a `flow` and `cycleStart`                                                           |

¹ Computed by the phone or watch: read only.
² Not on Android. `mindfulness` is missing there too on some phones with Android
14 or 15. A call for such a type fails with `type_unsupported`, and `status.read`
and `status.write` do not name it: hide that part of the App.

`distance` is walking and running on an iPhone and all of it, cycling too, on
Android.

Units are fixed. For pounds or miles, convert when showing.

## Reading

```tsx
import { HostCallError, native } from '@hatch/app/native';
import { health } from '@hatch/app/native/health';

if (await native.supports('health')) {
  // The last seven days, the oldest first: [{ day: '2027-03-04', sum: 8412 }, …]
  const steps = await health.daily('steps', { days: 7 });
  // [{ day, asleep, light, deep, rem, awake, inBed }, …] in minutes.
  const nights = await health.daily('sleep', { days: 7 });
  // The newest record: { value: 71.4, start, end, source, own, id }, or null.
  const weight = await health.latest('weight');
}
```

- For anything that adds up use `daily`, never the sum of `samples`: a phone and
  a watch both record the same steps, and `daily` counts them once. What was
  eaten or drunk counts twice on Android when two apps recorded it.
- A day without data is left out, never 0. Show it as "no data". On an iPhone
  that also means "not allowed": the App cannot tell which. On Android the call
  fails with `not_allowed` instead.
- Days are those of the time zone the phone is in now. A night counts for the
  day the user wakes up: sleep from 18:00 to 18:00.
- `activity` of a workout may be `other`: show it as "Workout". Its `minutes`,
  and the `sum` of a day, leave out the pauses: show them, not `end - start`.
- `samples(type, { from, to, limit })` gives single records, to draw a day's
  heart rate for example. Go on with `cursor: next` until `next` is null, also
  after a page with no records.
- Read again when the App becomes visible. Nothing tells it of new data. While
  Hatch is off the screen, Android refuses any read with `not_in_front`, also
  one under way: no error to show, but keep what was there.
- A record of `menstruation` is a moment on Android, `end` is `start`: draw a
  day, not a bar. `cycleStart` is null for what another app recorded there. Work
  cycles out from the gaps between days, or let the user mark the first day.
- Only the open App reads. A Desk widget, a button on a [glance](glance.md), an
  [action](app-actions.md) run while the App is closed and a background task have
  no health data, also after the user allowed it: `native.supports('health')` is
  false there. For a widget with today's steps, send them to the backend while
  the App is open and let the widget read them from there, with the time they are
  from.

## Asking the user

The first call asks the phone's user whether the App may use its types, then
the system asks once more. So make it when the user presses something like
"Connect health data", never at startup, and say before why the App needs the
data. `health.status()` never asks: use it to choose between that button and
the data. Show either only when `status.available`; otherwise hide the feature.
With the `reason` `not-granted` the phone could do it: point the App's owner to
its manage page.

```tsx
const status = await health.status();
const connected =
  status.available &&
  status.consent &&
  !Object.values(status.read).includes('not-asked') &&
  !Object.values(status.write).includes('not-asked');
```

An iPhone never tells an App that the user refused **reading**. The App just
gets no data. Where everything is empty, say that there is no data yet and that
the user can check the Health app, under their profile, Apps, Hatch. Do not say
that they refused.

Android does tell: `status.read` says `refused` for the type, and a read fails
with `not_allowed`. Show what works without it, and a button that calls
`health.request()`: it asks again, or opens the phone's settings for it. Never
call it by itself after a refusal.

```tsx
try {
  await health.request();
  setSteps(await health.daily('steps', { days: 7 }));
} catch (error) {
  const code = error instanceof HostCallError ? error.code : '';
  if (code === 'not_consented') {
    // They said no. Say what will not work, and leave it at that.
  } else if (code === 'not_allowed') {
    // Android: the user does not let Hatch read this type.
  } else if (code === 'not_in_front') {
    // Not answered, or the user left Hatch: no error. Keep the button. An App
    // that is connected already reads again when it is visible.
  } else if (code === 'type_unsupported') {
    // This phone has no such data, and never will: hide this part.
  } else if (code === 'device_locked') {
    // Nothing can be read while the phone is locked: try again later.
  } else {
    showError('The health data could not be read. Try again.');
  }
}
```

After `not_consented` the same run of the App is refused without a question.
Tell the user to close the App and open it again if they change their mind.

## Writing

```tsx
const [id] = await health.write('weight', [{ value: 71.2, at: new Date() }]);
await health.remove('weight', [id]);
```

- `at` for a moment; `start` and `end` for `steps` and the other activity
  types, `workouts`, `sleep`, `mindfulness` and `menstruation`,
  which also needs `cycleStart`, true on the first day of a cycle: ask the user.
- It goes into the user's health record, which other apps and perhaps their
  doctor read. Write only what the user entered or did, never an estimate, a
  test value or something the App read there before.
- Keep the id where the App keeps the entry, so that deleting the entry can
  remove the record too. An App removes only what it wrote.
- `not_allowed`: the user does not let Hatch write this type. They change it on
  an iPhone in the Health app, under their profile, Apps, Hatch; on Android
  `health.request()` leads them there.
- `flow` `none` (a day without) is refused on Android with `invalid_argument`:
  its records are only of days with one.
- `invalid_argument` also comes for a value the phone finds impossible, such as a
  systolic value over 200 on Android 14, and then nothing of the call is
  written. Keep the entry in the App and say that the phone did not take it.
- Android keeps heart rates as whole numbers: 61.5 comes back as 62.

## Keeping it on the backend

To show history on other devices, or let the server work with it, send `daily`
of the last days to the App's backend when the App opens, and replace those
days there: a watch delivers late, so yesterday's numbers may still change.
Send the range too. A day of the range that is missing from the answer has no
data now, so delete it on the backend; a value the user deleted in the Health
app would stay there otherwise. With two exceptions, or the App deletes history
that is still true:

- The user may let Hatch read only recent data. Then
  `status().readableFrom?.[type]` is the moment it starts: replace and delete
  only days that start after it.
- When no day of the range came back, change nothing: the user may have switched
  reading off, which looks the same. A single value they deleted then stays on
  the backend, so let them remove a day in the App too.

```tsx
const { readableFrom } = await health.status();
const days = await health.daily('steps', { from, to });
const since = readableFrom?.steps ?? 0;
// Midnight on the phone, as `daily` counts.
const isWhole = (day: string) => new Date(`${day}T00:00`).getTime() >= since;
if (days.length > 0) {
  // The backend replaces the days of `range` and deletes those not in `days`.
  await saveSteps({
    range: daysBetween(from, to).filter(isWhole),
    days: days.filter(({ day }) => isWhole(day)),
  });
}
```

Health data is private. Send it only to the App's own backend; never to a
service of someone else, an AI model included, unless the user asked for exactly
that. Ask before showing it in a widget, a Live Activity or a notification:
those show on a locked screen.
