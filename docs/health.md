# Health data

A native App that holds the `health` capability reads and writes the health
data of the person who holds the phone (`@hatch/app/native/health`): Apple
Health on an iPhone or iPad. The data stays between the device and the App;
the instance hears only what the App sends to its own backend.

| Piece                                              | Where                                                                                                |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| App API                                            | `sdk-internal/app/src/native-health.ts`; for App authors `skills/building-apps/references/health.md` |
| Types an App may declare                           | `HEALTH_DATA_TYPES` in `packages/hatch-manifest/src/native-capabilities.ts`                          |
| Arguments, days, pages, the minutes of a night     | `Health.swift`, `HealthDays.swift` in `mobile/native/ios/HatchAppCore`                               |
| Shared cases, which every shell's core runs        | `mobile/native/fixtures/health/health.json`                                                          |
| The calls: what is granted, when the user is asked | `HealthHost.swift` in `clients/ios/HatchShellCore`                                                   |
| HealthKit                                          | `SystemHealth.swift` in `clients/ios/App`                                                            |

Only the iOS client offers it yet. Desktop and the web player do not: a Mac
has no health store.

## Types

A type has one unit on every device, so an App never converts. `kind` says
what a record holds and what a day comes to; "no" under Write is what only the
device computes.

| Id                       | Kind       | Unit        | HealthKit                       | Write |
| ------------------------ | ---------- | ----------- | ------------------------------- | ----- |
| `steps`                  | `amount`   | count       | `stepCount`                     | yes   |
| `distance`               | `amount`   | m           | `distanceWalkingRunning`        | yes   |
| `cycling-distance`       | `amount`   | m           | `distanceCycling`               | yes   |
| `floors`                 | `amount`   | count       | `flightsClimbed`                | yes   |
| `active-energy`          | `amount`   | kcal        | `activeEnergyBurned`            | yes   |
| `resting-energy`         | `amount`   | kcal        | `basalEnergyBurned`             | yes   |
| `exercise-minutes`       | `amount`   | min         | `appleExerciseTime`             | no    |
| `wheelchair-pushes`      | `amount`   | count       | `pushCount`                     | yes   |
| `workouts`               | `workout`  |             | `HKWorkout`                     | yes   |
| `heart-rate`             | `reading`  | bpm         | `heartRate`                     | yes   |
| `resting-heart-rate`     | `level`    | bpm         | `restingHeartRate`              | yes   |
| `walking-heart-rate`     | `level`    | bpm         | `walkingHeartRateAverage`       | no    |
| `heart-rate-variability` | `level`    | ms          | `heartRateVariabilitySDNN`      | no    |
| `blood-oxygen`           | `reading`  | %           | `oxygenSaturation`              | yes   |
| `respiratory-rate`       | `reading`  | /min        | `respiratoryRate`               | yes   |
| `vo2-max`                | `level`    | ml/(kg·min) | `vo2Max`                        | yes   |
| `blood-pressure`         | `pressure` | mmHg        | `bloodPressure`, of two samples | yes   |
| `blood-glucose`          | `reading`  | mmol/L      | `bloodGlucose`                  | yes   |
| `body-temperature`       | `reading`  | °C          | `bodyTemperature`               | yes   |
| `sleep`                  | `sleep`    |             | `sleepAnalysis`                 | yes   |
| `mindfulness`            | `period`   |             | `mindfulSession`                | yes   |
| `weight`                 | `level`    | kg          | `bodyMass`                      | yes   |
| `height`                 | `level`    | m           | `height`                        | yes   |
| `body-fat`               | `level`    | %           | `bodyFatPercentage`             | yes   |
| `lean-body-mass`         | `level`    | kg          | `leanBodyMass`                  | yes   |
| `water`                  | `intake`   | ml          | `dietaryWater`                  | yes   |
| `energy-eaten`           | `intake`   | kcal        | `dietaryEnergyConsumed`         | yes   |
| `caffeine`               | `intake`   | mg          | `dietaryCaffeine`               | yes   |
| `menstruation`           | `flow`     |             | `menstrualFlow`                 | yes   |

| Kind       | A record                                                             | A day of `daily`                                                         |
| ---------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `amount`   | period, `value`                                                      | `sum`                                                                    |
| `intake`   | moment, `value`                                                      | `sum`                                                                    |
| `reading`  | moment, `value`                                                      | `min`, `max`, `average`                                                  |
| `level`    | moment, `value`                                                      | `average`                                                                |
| `pressure` | moment, `systolic`, `diastolic`                                      | average `systolic`, `diastolic`                                          |
| `period`   | period                                                               | `sum`: minutes                                                           |
| `workout`  | period, `activity`, `minutes` without pauses                         | `sum`: minutes without pauses                                            |
| `sleep`    | period, `stage`: `in-bed`, `asleep`, `awake`, `light`, `deep`, `rem` | minutes: `asleep` (all stages), `light`, `deep`, `rem`, `awake`, `inBed` |
| `flow`     | period, `flow`, `cycleStart`                                         | none                                                                     |

A new type needs a new client: add it to the catalog, the SDK, the shared
table (`types` in the fixture) and each shell. Left out on purpose: clinical
records, medications, ECG, audiograms, routes and sexual activity.

## Contract

`app.native` names what the App reads and what it writes, apart; writing does
not include reading. At least one type is needed.

```ts
{ id: 'health', params: { read: ['steps', 'weight'], write: ['weight'] } }
```

Host calls `hatch.native.health.<method>`; answers are the usual envelope.
Times are Unix milliseconds.

| Method    | Arguments                                | Answer                                                        |
| --------- | ---------------------------------------- | ------------------------------------------------------------- |
| `status`  |                                          | `{ available, reason?, consent, read, write, readableFrom? }` |
| `request` |                                          | `{ answered, read, write, readableFrom? }`                    |
| `daily`   | `{ type, days }` or `{ type, from, to }` | `{ days }`, the oldest first                                  |
| `samples` | `{ type, from, to?, limit?, cursor? }`   | `{ samples, next }`, the oldest first                         |
| `latest`  | `{ type }`                               | `{ sample }`, or null                                         |
| `write`   | `{ type, samples }`                      | `{ ids }`, in the same order                                  |
| `remove`  | `{ type, ids }`                          | `{ removed }`: how many                                       |

- A **day** runs from midnight to midnight in the time zone the device is in
  now, whatever zone the data was recorded in, 23 or 25 hours long when the
  clocks change. For `sleep` it runs from 18:00 the evening before to 18:00,
  so a night counts whole for the day it ends on, a nap in the afternoon for
  its own day and one after 18:00 for the next.
- A day without data is **left out**, never 0. One that was asked for and is
  missing has no data now: whoever keeps the days elsewhere removes it there,
  or a value deleted in Health stays. That there is none and that the App may
  not read it look the same on iOS, so nothing is removed for a day that starts
  before `readableFrom`, nor when no day came back at all. The price: the last
  value of a range, deleted in Health, stays there.
- **Daily numbers** count every moment once, however many devices recorded it.
  Workouts and mindful minutes that overlap count once, and the pauses of a
  workout not at all. A record that says how long a workout was, but not when it
  paused, counts from its start.
- **A night** is joined from what phone, watch and other apps recorded. At
  any moment the source counts that knows the stages of most of that night,
  others only where it has nothing. `inBed` is the time any of them covers.
- `samples` gives the records that **start** from `from` up to before `to`,
  100 of them, or `limit`. `next` is the `cursor` of the next page, for the
  same `from` and `to`. A record of which the App may read only a part is left
  out, never filled up, so a page may have fewer records, or none, and a next
  one all the same. `latest` answers the newest whole one.
- A record has `id`, `start`, `end`, what its kind holds, `source` (the name of
  the app or device) and `own`: this App wrote it. One of
  `heart-rate-variability` also says by which formula: `measure`, `sdnn` or
  `rmssd`, whose numbers must not be compared.
- `minutes` of a workout is its time without pauses. `write` does not take it.
- `activity` is one of 13 names both phone systems know, or `other`; what has
  none of them is `other`, in an answer and in `write`, never an error.
- `cycleStart` says whether a cycle begins there. `write` needs it, as
  HealthKit does; in an answer it is null where the store does not say.
- `write` takes `at` for a moment, `start` and `end` for a period of up to 24
  hours, none in the future. All records are written or none.
- Limits: 366 days, 1000 records a page, 500 a `write` or `remove`, 60 calls
  a minute for each run of an App.

`reason` of a `status` that is not `available`: `restricted` by whoever manages
the device; from the SDK, which then does not call, `not-granted` where the
client offers health and the App lacks the grant, else `unsupported-device`.

Failures: `type_unsupported` (this client does not know the type),
`type_not_granted`, `invalid_argument`, `busy`, `not_consented`,
`not_in_front` (the user would have to be asked, and is only while the App is
on screen), `not_allowed` (the user does not let Hatch write that type),
`device_locked`, `unavailable`, `internal`.

## Three gates

1. The **grant** on the instance names the types.
2. The **consent** of the device's user, for this App of this account on this
   instance ([Device consent](app-native-runtime.md)). Every call needs it but
   `status`. A later grant of more types asks again, one of fewer does not. The
   question, and so the consent, is about the types this client knows; a newer
   client asks about the others.
3. The **system's sheet**. The system knows one app, Hatch: it asks about each
   type once for the whole client.

The second is the one that protects here. Once one App was allowed to read
steps, the system would let every App in Hatch read them, of any account and
any instance signed in on that device, without a word. Whose data it is, the
system decides: that of the person whose Health it is, not of a Hatch account.

A call that finds the system was not asked about all the App's types shows the
sheet itself, once for all of them, if the App is on screen; else it fails with
`not_in_front`. A sheet that goes without an answer counts as not asked. The
type, its grant and the arguments are checked before the system's sheet, but
after the App's consent, which covers the whole grant and not one call.

The user may take any time over the sheet. Right before the store is used the
session and the consent are checked again, and after a sheet also that the App
still runs; session and consent once more before what was read goes to the App.
A write that needed no sheet goes on when the user closes the App, but none
starts after a sign-out or once the instance refused the session.

## Between Apps

To the health store all Apps are one. Each record carries the id of the App
that wrote it (HealthKit metadata `hatch.app`); `own` and `remove` go by it, so
an App never removes another's records. An App that may read a type also sees
what other Apps in Hatch wrote, as it does those of any other source.

What an App wrote stays when its grant or consent ends, or the user signs out:
it is the user's record. They delete it in the Health app.

## iOS

- `HKHealthStore.isHealthDataAvailable()` decides whether the client offers
  it: false on an iPad before iPadOS 17. The app of one App offers it only when
  that App declared `health` as its folder was made
  ([standalone-ios.md](standalone-ios.md)).
- An open App has the calls. A Desk widget and an engine with no window (a
  background task, a tap) do not.
- The system never tells whether the user refused **reading**: the App then
  gets no data. So `read` says `unknown` once asked, never `refused`. `write`
  is told.
- Blood pressure is two types to the user, who may allow one half: HealthKit
  then answers the record without the other, and no App gets it.
- Since iOS 27 the user may allow only the last 30 days and what comes after.
  `readableFrom` has the moment it starts, by type. `daily` has no day before
  it, and only a part of the one it falls in; `samples` still has what Hatch
  itself wrote.
- The store is encrypted while the device is locked: every read fails with
  `device_locked`.
- Daily numbers come from `HKStatisticsCollectionQuery`, which leaves out what
  a watch and a phone both recorded. Raw samples are not cleaned so.
- HealthKit ends an app that asks to write a type only the system writes, or
  makes a sample longer than its type allows: `isWritable` and the check in
  `write` keep both from happening.
- The interval of a statistics query must name its calendar and time zone.
  Without them days were missing when the process's zone changed the clocks and
  that of the system's health service did not (iOS 27.2 Simulator).
- In a Simulator that was just started, health calls may never return: its
  `healthd` waits for the task scheduler. End `com.apple.dasd` there once
  (`xcrun simctl spawn <id> launchctl list` has its pid), not `healthd`.

## Privacy

The client logs types and counts, never values, and keeps no health data. What
an App sends elsewhere is under Apple's rules for HealthKit: no advertising, no
selling, no third party without the user's consent.

There is no CLI command for the data: it exists only on the device. Whether an
App may use it is its grant (`hatch app native list / grant / revoke`).
