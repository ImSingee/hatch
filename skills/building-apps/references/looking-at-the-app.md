# Looking at the App

A build that passes says nothing about what people see. Before a change reaches
the App people use, deploy it to a test App, open that in a browser, use it as
its user would, and look at it.

## When

Look at every change people can see or operate: a new App, a screen, a page's
layout, a form, a flow, a fix for something that looked or behaved wrong. Look
again after fixing what you found.

Widgets are the exception: the link below opens the App's page, not the
dashboards and Home Screens that draw widgets. Say in your reply that you did
not see the widget; a picture of the App's page says nothing about it.

You may deploy without looking when there is nothing to see (a backend, a cron
job, a schema with no screen over it) or the user asks you to skip it. Then say
in your reply that you did not look at the App, and why. Never say that a
screen works or looks right when you did not see it. The same goes when the
look itself fails: the platform refuses the test App, or there is no browser
(`agent-browser: command not found`).

## A test App

```bash
hatch app test create <id> --json
```

It is a whole App of its own, with its own address, data and files, made from
the App's source. It starts empty: nothing of the App's data is copied, so make
the rows you need by using the page, or with `hatch app invoke backend` or
`hatch app data-table mutate` on the test App's id. Never put a secret or data
about a real person in it. A schema change that would delete data meets none
here: the App's own deploy still asks for approval.

It touches nothing real: schedules do not fire (start one by hand with
`hatch app cron run` or `hatch app task run`), notifications reach no device,
and other Apps can only be read. Outbound requests and AI calls are made as
the manifest says: do not press what orders, pays, posts or sends something
outside unless the user agreed.

Make one test App for each App you change and keep using it for the whole chat:
`hatch app test list <id> --json` finds the one made earlier for that App. It
takes no other App's code, and is deleted by itself after 24 hours.

Commit in the App's checkout, then deploy that commit to the test App. The
manifest keeps the App's own id:

```bash
hatch app deploy --directory <path> --test-app <test-id> --message 'Try tags' --json
```

## Opening it

`agent-browser` drives a headless browser that stays open between commands.
Nobody is signed in to it, so it opens the test App with a link of its own.
Save the pictures outside the checkout, whose tree has to stay clean:

```bash
mkdir -p screenshots
agent-browser set viewport 390 844
LINK=$(hatch app test link <test-id> --platform ios) &&
  agent-browser open "$(head -n 1 <<<"$LINK")"
agent-browser wait 1500
agent-browser snapshot -i
agent-browser screenshot screenshots/list.png
```

- The link works for two hours for anyone who has it. Use it inside the
  command as above; do not print it, and do not give it to the user, who opens
  `/app/<slug>` of the test App like any App.
- `--platform` (`web`, `ios`, `android`, `macos`, `windows`) picks the look of a
  native frontend. Look at a phone (390 × 844, `ios`) and a desktop (1280 × 800,
  `web`); add others when the change concerns them. Each look is a new `open`.
- After deploying to the test App again, `agent-browser reload` shows the new
  version.
- The page is drawn in the user's own theme.

Then look at the picture with `read_file`, which shows it to you and to the
user in the chat:

```json
{ "path": "screenshots/list.png" }
```

A snapshot alone is not a look: it lists what is on the page, not text that is
cut off, overlaps or cannot be read. If you cannot see pictures (the model
takes none), work from the snapshot and say so in your reply.

## Operating it

Work through what the user asked for, from start to end, with real input:

```bash
agent-browser find role textbox fill 'Buy seeds' --name 'New task'
agent-browser find role button click --name Add
agent-browser wait 800
agent-browser snapshot -i
agent-browser screenshot screenshots/added.png
```

`click @e3` and `fill @e3 '...'` take the refs of the newest snapshot; they are
gone once the page changes. `press Enter`, `scroll down 400`, `select`, `hover`
and `mouse` do the rest; `agent-browser --help` lists them all. A native
frontend draws its own controls: what `find` and refs cannot reach, click by
its place in the picture with
`agent-browser mouse move <x> <y> && agent-browser mouse down && agent-browser mouse up`.

Look at least at:

- the empty App, as its user first sees it;
- the App with data in it, a long text among it;
- what happens on a wrong or missing input;
- the state after a `reload`: what should be kept is there.

When something is wrong, `agent-browser errors` and `agent-browser console`
show what the page reported, and `hatch app backend status <test-id> --json`
how the backend is doing.

The browser reaches the platform only. Pictures, fonts and scripts a page loads
from other sites stay missing there, which says nothing about the App. What
needs a phone or Hatch's own app (the camera, alarms, health data, file
pickers, sharing) cannot be tried here either: say so rather than guess.

## After looking

Fix what you found, commit, deploy to the test App and look again. When it is
right, deploy the same commit to the App itself, without `--test-app`, and
delete the test App:

```bash
hatch app deploy --directory <path> --message 'Add tags' --json
hatch app test delete <test-id> --yes --json
```

Keep the test App instead when the user wants to try the change first: give
them its address and the time it is deleted at. Leave it out of
`report_deployed_apps`, which is for the Apps people use.

Say in the reply, in a sentence, what you tried and saw.
