# Device background tasks

The native capability `background-task` lets a `native` App run code on the
user's device while the App is not open: send what was saved offline, or
fetch what the next open needs. How an App uses it is in
`skills/building-apps/references/background-tasks.md`; this page is the
contract between `@hatch/app/native` and the shells.

Work that belongs on the server is an App task, which runs on time and keeps
a history (`skills/building-apps/references/tasks.md`). A device task has
neither: the system decides when it runs, and whether.

| Part                                           | What it does                                                            |
| ---------------------------------------------- | ----------------------------------------------------------------------- |
| `backgroundTasks`, `backgroundTaskStatus`      | The App's side, in `sdk-internal/app/src/native.ts`                     |
| `clients/phone-core/fixtures/background-tasks` | The rule for when tasks run, as cases every shell's core is tested with |
| `BackgroundTasks.swift` (`HatchAppCore`)       | That rule in Swift, the records and what `set` accepts                  |
| `BackgroundTaskCenter` (`HatchShellCore`)      | The iOS client: keeps the lists, runs what is due, clears               |
| `App/Sources/BackgroundRefresh.swift`          | `BGAppRefreshTask` behind it                                            |
| `BackgroundTasks.kt` (`hatch-app-core`)        | The same rule, records and `set` in Kotlin                              |
| `BackgroundTaskHost` (`shell-core`)            | The Android client: keeps the lists, runs what is due, clears           |
| `BackgroundApps.kt` (`clients/android`)        | WorkManager behind it, and where a run gets its engine                  |

The iOS client offers it, also as the app of one App
([standalone-ios.md](standalone-ios.md)), and so does the Android client
([standalone-android.md](standalone-android.md)). The desktop app and the web
player do not yet.

**On iOS it is built, not proven.** iOS never starts a background refresh on
a Simulator, so that iOS wakes the app at all, how often, on a locked device
and for the full 30 seconds has to be seen on an iPhone first.

## Contract

The App registers at run time; the manifest names only the capability, and
the platform's grant decides. A device where the App was never opened runs
none of its tasks. Host calls, each `hatch.native.background-task.<method>`:

| Method    | Arguments                         | Answer (`ok: true`)                                                                |
| --------- | --------------------------------- | ---------------------------------------------------------------------------------- |
| `set`     | `{ tasks: [{ name, triggers }] }` | `{}`. The App's whole list, which replaces the one before.                         |
| `status`  | `{}`                              | `{ available, reason, tasks: [{ name, everyMinutes, dueAt, failures, lastRun }] }` |
| `started` | `{ requestId }`                   | `{}`. The App took the request.                                                    |
| `done`    | `{ requestId, ok }`               | `{}`. The run ends.                                                                |

- A name is 1 to 64 letters, digits, `-` or `_`; an App has at most 8 tasks.
- `triggers` holds `{ kind, … }`. The one kind today is
  `{ kind: "interval", everyMinutes }`, 15 to 10080 whole minutes. A shell
  ignores a kind it does not know and leaves out a task with no other, so a
  push or health trigger can be added without a new call. Of several
  intervals the shortest counts.
- `reason` says why the device runs none now: `refresh-off` (the user turned
  background refresh off for Hatch), `restricted` (they may not turn it on)
  or `low-power`; null otherwise. The SDK answers `unsupported` itself, with
  no call, where the App does not hold the capability or the shell does not
  offer it. The shell shows no screen of its own.
- Times are Unix milliseconds. `lastRun` is `{ startedAt, endedAt, outcome }`
  with `done`, `failed` or `timedOut`, or null. During a run, `failures` are
  those before it, and `dueAt` is counted from its start.
- A shell offers the capability only in an engine that can register tasks:
  not in a Desk widget's.

A run is `{ requestId, name, deadline }`. It reaches the App in one of two
ways, and `backgroundTasks` answers both:

- **The App does not run.** The shell starts an engine with no window, as
  for a glance tap ([glance.md](glance.md#taps)), with `host.params.surface`
  `"background-task"` and the request in `host.params.backgroundTask`. That
  engine is granted the base calls and `background-task`, and no other
  capability the App holds.
- **The App runs**, on screen or off. The shell sends its engine the event
  `hatch.background-task` with the request. An App that does not call
  `started` within 2 s is skipped, and the call is then refused: the App
  runs the task only once `started` was accepted. The SDK runs one at a time,
  so a request waits for a run that the device ended and that still goes on.
  If the user comes back to the App meanwhile, the run goes on; the shell
  changes nothing on screen for it, and `run` must not either (no
  navigation, no dialog). The engine is the App's, with every capability it
  was opened with: the shell cannot tell what `run` calls from what the rest
  of the App does. That gives a run nothing the App could not do by itself
  while it is open. Whether the App may still run tasks is asked when such a
  run fails, and before each run in an engine of its own.

**A task never starts beside another engine of its App.** Engines that name
one `Storage` directory share its entries, so neither loses a write; but an
App that reads a list, waits for the network and writes the list back in two
engines at once loses an entry or sends one twice. So a task never starts
beside an open App or one that is opening. An App the user opens, or whose
glance button they tap, waits until its task's engine is stopped, and none of
its other tasks starts in the same window. Glance taps follow the same rule,
with two exceptions ([glance.md](glance.md#taps)). Two engines can still meet
in those, so an App keeps one `Storage` entry per item instead of a list.

## When tasks run

The rule is the same on every shell, and pure:
`clients/phone-core/fixtures/background-tasks/schedule.json` holds its cases.

- A task is due an interval after its last run began, or after it was
  registered. `set` keeps the times of a name that stays.
- The third failure in a row doubles the interval, and so does each one
  after it, up to a day (or the App's own interval, if longer). A new
  deployment starts again with no failures.
- While the system gives time, the task that waited longest runs, among all
  signed-in instances and Apps, one at a time and each once. The wait counts
  from when it was due or, if later, from when it was last tried, so one that
  is skipped again and again does not hold up the others.
- A run gets 25 s, or 1.5 s less than what is left if that is shorter, so
  that how it ended is still saved. Nothing starts with under 10 s left.
- An instance has 6 s to describe the App. One that does not answer in them
  is left out until the next time.
- With a task due that was skipped, the system is asked for time 15 minutes
  after the last try.
- While the lists of a signed-in account cannot be read, the client asks the
  system for nothing new and takes nothing back. Damaged lists count as none.
- A time ahead of the clock, which was set back since, says nothing: a task
  that started then is due, and one tried then was not.
- After the user force-quits the client (on Android, force-stops it), the
  system runs nothing until they open it again. What was due then still is.
- A run is saved as a failure before its App starts, so an App that takes the
  client down is not run again at once. How the run ended replaces that.

What a run came to:

- `ok: true` clears the failures.
- `ok: false`, an error the App did not catch, or no answer in time counts as
  a failure, if a check right after finds the instance answering and the App
  still allowed to run tasks. Otherwise the run is skipped or the list
  dropped, as below. The check has 6 s, or what is left of the system's time.
- **Skipped** leaves the task due and its failures as they were: no network,
  an instance that does not answer or refuses the session, a package that
  took all the time, no answer from an App that had under 10 s for its run,
  the system taking its time back, the user opening the App, no free engine,
  a signing key revoked while the App starts or runs (the next run opens the
  package the instance signed again).
- The App's list is dropped when the App is archived, deleted (said by the
  platform, not by a proxy), without a live deployment, a native frontend or
  a package the platform can make, without the grant, when its package is
  refused (a revoked signing key), or when its engine ran and never took the
  request. The App registers its tasks again when it is next opened.

## The user's session

Lists are kept per instance and account beside what Apps save, on the device
only: signing out deletes both, and tasks of an account that is not signed in
do not run. They are in no backup of the device: a new phone starts with none,
until the Apps set theirs there. A run uses the account's session and
reaches what the App reaches when it is open. A 401 in a run ends no
session: nobody is there to sign in again, and a captive portal answers so
too. In an open App that holds for each call made while the run is under way,
also when its answer comes after the run ended; the shell cannot tell the
user's own calls from the run's then.

Tasks run on a locked device, once it was unlocked since it started. Taps do
not (`docs/glance.md`): that rule keeps whoever holds a locked phone from
acting as its user, and nobody at the phone picks when a task runs. Devices
do most of this work while they are locked.

## The iOS client

iOS gives an app one pending `BGAppRefreshTask` (`<bundle
id>.background-tasks` in `Info.plist`, with the `fetch` background mode) and
up to 30 s for it. The client asks for one whenever it goes to the background
and at the start and end of each, no sooner than the first task is due.
Without tasks it asks for none, unless there are [alarms](alarms.md#ios): then
for one to ask the instances whether their Apps may still have them. iOS uses
up the request when it starts the task, so if the lists cannot be read then,
the client asks again for 15 minutes later. When iOS takes the time back, the
run is saved as skipped before the client calls the work complete.

A Simulator never starts one. A Debug build launched there with
`HATCH_RUN_BACKGROUND_TASKS=1` runs what is due whenever it goes to the
background; what it runs is what iOS would, and only the launch differs.

## The Android client

One periodic work of WorkManager, whose next run is moved to when the first
task is due and which waits for a network. WorkManager runs it at most every 15
minutes, and Android decides when: on a locked, charging emulator it ran 17
minutes after it was due. By Android's documentation it can be hours. In Doze
(unplugged, still, screen off) work waits for maintenance windows that grow
rarer, and an app the user seldom opens gets a total of 10 minutes for its jobs
in 24 hours.

The work is moved at each `set`, when the client comes to the front, when an
account signs in, and after each time the system gave; with no task left it is
cancelled. WorkManager keeps when it last ran: where that lies ahead, because
the clock did and was set back, the client replaces the work. The network must
be one Android found to reach the internet: on a local network without it,
tasks for an instance there wait. The work survives a restart of the phone.

If the client's process ends in the middle of the work, Android starts both
again at once. On an emulator WorkManager ended that second start within
moments, and the work waited for the time last asked for, 15 minutes on or
less. Either way the task that ran is not repeated: the start of each run is
saved before the App starts.

Each time, tasks run for up to 2 minutes, so several fit where iOS runs one.
They run whether or not Hatch is in front: an App that is not open gets an
engine with no window beside what the user looks at. That engine does not
count among the two for taps ([glance.md](glance.md#taps)). While one of the
App's glance buttons is worked on, or waits, its task is left out, also in an
App that is open. A button tapped while the open App runs its task runs beside
it, and ends no task.

What `status` gives as `reason`:

| Reason        | On Android                                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------------- |
| `refresh-off` | The user restricted Hatch's use of the battery in the background (Android 9 and later)                        |
| `low-power`   | Battery Saver is on, and Hatch is not among the apps the user left out of battery optimization                |
| `restricted`  | Never                                                                                                         |
| null          | Also where Android gives little: Data Saver on a metered network, or an app the user has not opened for weeks |

In a Debug build, the first command prints the lists kept, the second what
became of each run and which App lost its list, the third when the system runs
them next:

```sh
adb shell "run-as app.hatch.mobile.next.dev sh -c 'cat files/apps/*/accounts/*/background-tasks.json'"
adb logcat -s HatchTasks
adb shell dumpsys jobscheduler app.hatch.mobile.next.dev
```
