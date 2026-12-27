# Alarms

Read this reference when the user wants a native App to wake them, or to
ring at a time or when a timer ends.

An alarm rings aloud on the phone until the user stops it (an Android phone
gives up after 10 minutes), also while the App and Hatch are closed, the
phone is silent or it has no network. For
anything the user may read later, send a
[notification](backend-integrations.md#notifications) instead: it reaches every device and needs
no permission on the phone.

Declare `alarm` in `app.native`; the user grants it on the App's manage page
(see [Native capabilities](native-capabilities.md)). Hatch's Android app offers
it, and its iOS app on iOS 26 and later, so the App must work without it.

```tsx
import { HostCallError, native } from '@hatch/app/native';
import { alarms } from '@hatch/app/native/alarm';

if (await native.supports('alarm')) {
  // Once, at a moment.
  await alarms.set({
    id: 'tea',
    title: 'Tea is ready',
    at: Date.now() + 4 * 60_000,
  });
  // Every working day, at 7:00 wherever the phone is.
  await alarms.set({
    id: 'wake',
    title: 'Wake up',
    time: '07:00',
    weekdays: [1, 2, 3, 4, 5],
  });
  // Once, the next time it is 7:00.
  await alarms.set({ id: 'early', title: 'Early start', time: '07:00' });
}
```

- `alarms.list()` answers the App's alarms with `next`, `alarms.remove(id)`
  takes one away. The phone's list is the truth: show it, rather than a copy
  in the App's data, and read it again when the App becomes visible. An alarm
  that rang for the last time is gone from it.
- `set` with an id that exists replaces that alarm. Use a stable id, such as
  the record the alarm is for.
- `title` is all the user sees beside the App's name: one line, at most 80
  characters. An iPhone shows about 45 with the App's name, so begin with
  what matters. It shows on the lock screen, so put nothing private in it.
- At most 20 alarms per App. For a longer schedule set the next few, and more
  when the App opens. One that still rings counts, though `alarms.list()` no
  longer has it.
- Alarms belong to one phone. To have one on each, the App sets it on each.

## Asking the user

The first `set` asks the phone's user whether the App may set alarms, and
the system may then ask too: Android for notifications, iOS for alarms. Call
it when the user does something that needs an alarm, never at startup. It
waits for their answer.

```tsx
try {
  await alarms.set(alarm);
} catch (error) {
  const code = error instanceof HostCallError ? error.code : '';
  if (code === 'not_consented') {
    // They said no. Say what will not work, and leave it at that.
  } else if (code === 'system_denied') {
    // The phone's settings silence Hatch: ask them to allow notifications
    // and alarms for Hatch there.
  } else {
    // Whatever the reason, no alarm is set: always tell the user.
    // 'not_in_front': the question went away unanswered.
    // 'invalid_argument': also a short timer whose time passed meanwhile.
    // 'too_many', 'internal', 'unavailable': the phone did not take it.
    showError('The alarm is not set. Try again.');
  }
}
```

After `not_consented` the same run of the App is refused without a question,
and going to another App and back is still the same run. Tell the user to
close the App and open it again if they change their mind.

`alarms.status()` never asks. Show a hint when `system` is `denied` or
`limited`, or when `consent` is false while the App counts on alarms. Among
the reasons for `limited`, `do-not-disturb` means that an alarm would not
ring at all while the phone stays in total silence, or in Do Not Disturb
without alarms. The user can take the consent back in Hatch (Me, "App
permissions"), which removes the App's alarms from that phone.

Only the App itself, on screen, can ask. A Desk widget may set alarms once
the user allowed them in the App; before that `set` fails with
`not_in_front`, so have the widget open the App instead. A button on a
[glance](glance.md) has no alarms at all: `native.supports('alarm')` is false
in its handler, also after the user allowed them, so
open the App from there.

A background task cannot set alarms: usually it runs with no window, where the
App has no `alarm` either. Set them while the App is open.

## When an alarm does not ring

Tell the user of these where the App is meant to wake them:

- The phone was off, or restarted by itself, for an update at night for
  example. An Android phone rings no alarm that is due before it is unlocked
  for the first time. On an iPhone one that comes due while it is off may
  never show.
- On Android: Hatch was force-stopped in the phone's settings, or by a
  battery saver, and not opened since; notifications are off for Hatch; or Do
  Not Disturb is on without alarms.
- On an iPhone: alarms are off for Hatch in the Settings app.
- The user signed out of Hatch, or the App lost its grant.
