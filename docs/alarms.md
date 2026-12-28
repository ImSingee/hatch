# Alarms

A native App that holds the `alarm` capability sets alarms on the phone it
runs on (`@hatch/app/native/alarm`). The phone's Hatch client keeps them and
rings them, with the App and the client closed, the phone silenced or
offline. No App code runs as one rings, and the instance never hears of them.

| Piece                                                   | Where                                                                                                                                          |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| App API                                                 | `sdk-internal/app/src/native-alarm.ts`; for App authors `skills/building-apps/references/alarms.md`                                            |
| Arguments, next ring time, what becomes of a kept alarm | `Alarms.kt` in `clients/phone-core/android/core`, `Alarms.swift` in `clients/phone-core/ios/HatchAppCore`                                                |
| Shared cases, which every shell's core runs             | `clients/phone-core/fixtures/alarms/schedule.json`                                                                                                  |
| What is kept, the limits, when alarms go                | `AlarmHost.kt`, `NativeStanding.kt` in `clients/android/shell-core`; `AlarmHost.swift`, `NativeStanding.swift` in `clients/ios/HatchShellCore` |
| Setting, ringing, settings                              | `Alarms.kt`, `AlarmService.kt`, `AlarmSound.kt`, `AlarmActivity.kt` in `clients/android/app`; `SystemAlarms.swift` in `clients/ios/App`        |

The Android client offers it, and the iOS client on iOS 26 and later. Desktop
and the web player do not.

`alarm` is sensitive: besides the platform's grant, the phone's user allows
it per App, when the App first sets one
([Device consent](app-native-runtime.md)), and takes it back in Me, "App
permissions".

## Contract

Host calls `hatch.native.alarm.<method>`; answers are the usual envelope.

| Method   | Arguments                                               | Answer                         | Needs consent |
| -------- | ------------------------------------------------------- | ------------------------------ | ------------- |
| `set`    | `{ id, title, at }` or `{ id, title, time, weekdays? }` | `{ alarm }`                    | yes           |
| `list`   |                                                         | `{ alarms }`, next one first   | no            |
| `remove` | `{ id }`                                                |                                | no            |
| `status` |                                                         | `{ consent, system, reasons }` | no            |

- `id`: 1 to 64 letters, digits, `-` or `_`. Setting an id that exists
  replaces that alarm; if it rings now it goes on ringing, so that an App that
  sets its alarms anew cannot silence one (`remove` ends it). `title`: one line of plain text, at most 80 characters.
- `at` is a moment in Unix milliseconds and must be to come. `time` is
  `HH:MM` in the zone the phone is in then; `weekdays` are 1 (Monday) to 7
  (Sunday), and without any the alarm rings once, the next time it is that
  time. A time the clocks skip that day rings as much later; one they repeat
  rings the first time.
- An alarm in an answer is what was set, with `next`: when it rings next.
- `set` answers once the system has the alarm. It may wait for the user, so
  the SDK gives it no time limit.
- An App sees its own alarms only: at most 20, and 200 on a device. One that
  still rings counts, though `list` has it no more.

`set` fails with `not_consented` (the user said no; the same run of the App
is not asked again), `not_in_front` (the user would have to be asked, and is
only while the App is on screen; also when the question went away
unanswered), `system_denied` (it would not ring), `too_many` or
`invalid_argument` (also for a time that passed while the user was asked).
`set` and `remove` fail with `internal` when the device could not write it
down: then nothing changed, but one that `remove` names rings no more.

An App off screen never asks the user, but may set alarms once they allowed
them. A Desk widget's engine is the same. An engine with no window, which
answers a tap on a glance or runs a background task, has no capability but the
one it was started for, so it sets none.

`status` answers `system`:

| `system`  | Means                                               | `reasons`                                                                                                                                                                                                                            |
| --------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ready`   | It rings                                            |                                                                                                                                                                                                                                      |
| `limited` | Something keeps it from ringing as the user expects | `no-full-screen` (the screen may stay dark), `no-sound` (the alarm volume is 0), `do-not-disturb` (total silence is on now, or Do Not Disturb without alarms: until it is off, one that is due neither sounds nor lights the screen) |
| `unasked` | The system asks the user as the first alarm is set  |                                                                                                                                                                                                                                      |
| `denied`  | It would not ring, and `set` is refused             | `notifications-off`, `exact-alarms-off`, `alarms-off` (the system has a permission for alarms, and the user does not give it to Hatch)                                                                                               |

## What becomes of a kept alarm

The client's record is the truth. It is `alarms.json` in the signed-in
account's directory, written before the system is told. On iOS neither it nor
the user's consents are in the device's backup: a new phone starts with none.
An alarm that rang for the last time leaves it; a repeating one goes on. How
long one rings, and what becomes of one that is late, is each system's own. A
client that starts drops the alarms of an App without the user's consent,
should their removal not have been written; consents that cannot be read end
nothing. So it does with those of an instance whose sign-out it stopped in,
before any rings.

An alarm at a time of day moves with the zone; one at a moment does not.
Where that time has just passed in the new zone, one without weekdays rings,
if it is no more than 10 minutes ago, or was missed: it has no other day. A
repeating one skips to its next day, and nothing says so.

| Event                                                        | Its alarms                                                                                                                                                                                         |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign-out, instance removed                                   | Go at once                                                                                                                                                                                         |
| Consent withdrawn on the device (Me, "App permissions")      | Go at once                                                                                                                                                                                         |
| Grant revoked or no longer declared, App archived or deleted | Go when the client next learns of it: the App or the client opens, or its periodic refresh runs. Until then one may still ring. Only the instance's definite answer counts, never a failed request |
| Session expired                                              | Stay, and ring: the user did not sign out                                                                                                                                                          |
| Another account signs in to the instance                     | The other accounts' go                                                                                                                                                                             |
| New deployment                                               | Stay                                                                                                                                                                                               |

The same App on two instances has two sets.

## Android

`AlarmManager.setAlarmClock` calls the client at the exact time in Doze too.
The client then plays the sound and vibrates itself (`AlarmSound`), with the
alarm usage, so it sounds with the ringer off. A foreground service of the
type `systemExempted`, which Android 14 and later give apps that may set
exact alarms, keeps the process while anything rings (`AlarmService`). The
notification makes no sound: its full-screen intent shows `AlarmActivity`
over the lock screen, and on a phone in use it is a heads-up notification.

A notification cannot do the sounding. Android has one player for the sounds
of all of them, so the next message ends the alarm's; stopping one of two
alarms silences the other; and one posted during a call never sounds.

- The sound is the user's own for alarms. Where they chose none, or it cannot
  be played, it is one that comes with the client.
- Alarms that ring at once share one sound, until each is stopped. The
  screen and the one notification show the newest, then the one before it.
- During a call it is quieter, and loud again after. It takes the audio focus,
  so that music pauses, but sounds without it too.
- What rings is kept, so that it goes on should the process end and start
  again, for what is left of its 10 minutes.

The client itself rings an alarm. It looks at a kept one as it is due, when
the client starts, after the phone restarted, and when the clock, the zone or
a permission changed:

- Due by up to 10 minutes: it rings. Later than that: it was missed, which a
  silent notification says. A repeating one goes on either way, and its
  latest time counts: it rings if that is no more than 10 minutes ago, also
  when an earlier one was missed.
- One the system calls for that is not in the record does not ring.
- It rings for 10 minutes at most, then it was missed.
- One that could not be shown, since the user turned the alarms' notification
  channel off, does not sound either: nobody could stop it. It was missed.

| Android      | Exact alarms                                                                                                                 | Notifications                      | Full screen                                           |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ----------------------------------------------------- |
| 8 to 9       | No permission                                                                                                                | On at install                      | No permission                                         |
| 10 to 11     | No permission                                                                                                                | On at install                      | At install                                            |
| 12 and 12L   | `SCHEDULE_EXACT_ALARM`, on at install. The user can turn it off, which drops every alarm; they are set again once it is back | On at install                      | At install                                            |
| 13           | `USE_EXACT_ALARM`, at install; nobody can turn it off                                                                        | The system asks at the first `set` | At install                                            |
| 14 and later | As 13                                                                                                                        | As 13                              | At install for an alarm app; the user can turn it off |

`USE_EXACT_ALARM` and the full-screen permission are for alarm and calendar
apps on Google Play: Hatch's client is distributed directly, and a release on
Play would need another way.

Not covered:

- After a restart the phone tells the client nothing until it is unlocked for
  the first time, and what the client keeps cannot be read before. An alarm
  due in that time does not ring then; it rings at the unlock if it is less
  than 10 minutes late.
- A force stop drops every alarm until the client is opened again.
- With notifications off, an alarm makes no sound and shows nothing. `set`
  refuses then. If they are turned off later, the client says so once when it
  is next opened, and `status` answers `denied`.
- Do Not Disturb silences alarms too when it is set to total silence, or to
  let no alarms through.
- A maker's battery saver may stop the client as a force stop does.

## iOS

On iOS and iPadOS 26 and later the system rings the alarms (AlarmKit), with
its own sound and screen; older versions offer none. It calls nobody as one
rings, and draws Stop itself. The client gives it the title and an Open
button, which ends the alarm and shows the App. The system names only Hatch,
so the title starts with the App's: "Notes: Tea is ready".

- iOS asks the user once, after the host's own question and only while the
  App is on screen. `status` answers `unasked` until then, and `denied` with
  `alarms-off` once they said no; the switch is in the Settings app, under
  Hatch.
- Each `set` gives the system a new alarm, and the one before it goes, unless
  it rings: that one goes on until it is stopped or removed. Of one that is set
  anew each time it rings, only the newest rings on.
- Stop on a repeating alarm also starts the client in the background, which
  compares (below): had the App set that alarm anew while it rang, the system
  would ring the old one again at its next time (`StopAlarm`).
- `at` is given as a moment, `time` as a time of day, which the system follows
  into another zone, and tells the client only that the zone changed. Flown
  west, one whose time has passed where it was set is still to come: while the
  system has it waiting, it is not over.
- Apple names no number for how many alarms an app may have; the Simulator
  took 1000. Where the system takes no more, `set` answers `too_many`.
- As the client starts or comes to the front, and whenever the system says
  that its alarms, the permission or the zone changed, the client compares:
  an alarm the system misses is set again, and one that is not in the
  record goes.
- Nothing says that an alarm was missed, and `list` answers from the time it
  is now.
- An App that is renamed has its alarms set again under the new name.
- While there are alarms, the client's background refresh asks the instances
  whether their Apps still may have them, every 4 hours at most
  (`StandingSchedule`). iOS decides when it runs, if at all.

What AlarmKit does with them, as seen in the iOS 27.2 Simulator. A real
device has not been tried, nor how it sounds:

- One rings on after the client's process ended, and until it is stopped: one
  rang for 19 minutes. Open starts the client, but ends nothing by itself:
  the client has to (`OpenAlarmApp`). It finds the App as Open App of
  `docs/app-actions.md` does, whose address may be another App's by now.
- On a phone in use it is a banner with Open and Stop, over a locked one the
  whole screen, with about 45 characters of the title. The side button stops
  it there, and only locks a phone in use.
- Of two that ring, the second shows once the first was stopped.
- All that wait outlive a restart. One that comes due while the device is
  off, or that rang as it went off, counts as ringing once it is on, but in
  four of five restarts nothing showed it: it went on like that until it was
  ended. Twice a later alarm was set after such a restart, and showed. The
  client does not end such a ring: it cannot tell it from one that nobody
  has heard yet.
- A moment that has passed is refused. A time of day that has passed today is
  taken for tomorrow.
