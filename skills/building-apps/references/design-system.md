# Design system for native-runtime Apps

Read this before writing the frontend of an App whose `app.runtime` is
`native`. Its screens are built only from `@hatch/ui`, a closed catalogue of
components that look like the Hatch platform around the App and adapt to
phones, tablets, desktops and the web by themselves.

## Rules

1. Import every piece of UI, and the state primitives, from `@hatch/ui`:
   `import { Page, Button, signal, mount } from '@hatch/ui'`. Do not import
   `nsh` or `nsh/base` outside `app/custom/`.
2. Start the App with `mount(App)` from `@hatch/ui` in `app/main.tsx`. It
   follows the viewer's theme and accent and hosts toasts and confirmations.
3. No component takes `class` or `style`. Vary a component only through its
   typed props (`kind`, `tone`, `size`, `gap`, `width`). The type checker
   rejects anything else, and the deploy check rejects colours and sizes
   written in source.
4. Components are functions that run once. Read a signal where it is used,
   inside JSX or a function (`{count()}`, `title={note().title}`), never in the
   component body to copy it.
5. Show a list with `<Each of={items()} key={(item) => item.id}>` and a
   condition with `<If when={...}>`, both from `@hatch/ui`. Do not use
   `array.map` in JSX.
6. `app/custom/` is the escape hatch for what the catalogue cannot express
   (a canvas, a game). Files there may use `nsh` directly but still only theme
   tokens: classes such as `bg-card`, `text-muted-foreground`,
   `rounded-(--radius-md)`. The build log lists every custom file.

## Which pattern fits which screen

| The screen                                             | Use                                                            |
| ------------------------------------------------------ | -------------------------------------------------------------- |
| The App has two to six top-level areas                 | `AppShell` with one section per area                           |
| A list of records, each with its own detail            | `ListDetailPage`                                               |
| Creating or editing one record                         | `FormPage` (a short edit inside a screen: `Dialog`)            |
| Preferences                                            | `SettingsPage` with `Section`s of `List`s                      |
| An overview with figures                               | `DashboardPage` with `Stat`s and `Card`s                       |
| Drilling down from a row to its own screen and back    | `NavStack` of `Page`s                                          |
| Switching between views of the same content            | `Tabs`                                                         |
| Records people compare, sort and scan in columns       | `DataTable`                                                    |
| A handful of items with a title, a meta line and value | `List` of `ListItem`s                                          |
| A conversation with an Agent or a person               | `Page` with `scroll={false}`: `ChatThread` above `Composer`    |
| Nothing to show yet                                    | `EmptyState`, inside the page or the list                      |
| Content that is loading                                | `Skeleton` in its shape; `List` and `DataTable` take `loading` |
| Anything else                                          | `Page` with `Section`s and `Card`s                             |

An App with one screen is a `Page` (or a pattern page) passed to `mount`; it
needs no `AppShell`. Each `AppShell` section's `content` is usually a `Page`,
a pattern page or a `NavStack`.

## Layout and spacing

- The App's layout follows its own pane, not the screen: an App in a narrow
  desktop window lays out as on a phone. Components decide this themselves;
  do not branch on the platform or the width in App code.
- `Page` gives every screen its title row, padding and scrolling. Pick its
  `width`: `narrow` for forms and settings, `default` for most screens,
  `wide` for dashboards and tables.
- Group related content in a `Card` or a `Section`. Do not put a `Card` in a
  `Card`; inside a card, separate groups with `Divider` or a `List`.
- Space with the `gap` of `Stack`, `Row`, `Grid`, `Card`, `Section` and
  `Page` only. The defaults are the Desk rhythm: 24 points between a page's
  blocks, 16 between fields, 12 inside a card, 8 between buttons. Change a
  gap one step at most, and only to show that things belong together (smaller)
  or apart (larger).
- Lay out side by side with `Row` (`collapse` turns it into a column in a
  compact pane) and in columns with `Grid`, which drops columns as the pane
  narrows.
- Put buttons in a `Row`: a lone button in a column keeps its own width.
  `fullWidth` stretches one across, for the main action at the foot of a
  phone form.

## Hierarchy

- One page title per screen, from `Page` or the pattern page. Inside it, use
  `Card` and `Section` titles; reach for `Heading` only for text that is a
  heading outside those.
- One primary button per view: its main action. Secondary actions are
  `default` buttons; low-emphasis ones in rows and toolbars are `subtle`;
  further actions go in a `Menu`. Destructive actions are `danger` and ask
  with `AlertDialog.confirm` first when they cannot be undone.
- Colour carries meaning, not decoration: `tone` says success, warning,
  danger or info and is always paired with a word or an icon. Keep ordinary
  metadata neutral; do not give each category its own colour.
- The accent (each viewer's own choice) marks the main action, the current
  navigation item and selection. Never choose colours: the theme does.
- Prefer text to icons. An icon without text (`IconButton`) needs a `label`.

## Forms

- Wrap fields in a `Form` with a stable `id`, and give every field a `name`.
  The form keeps the values, saves a draft on the device while the user types
  (a shell may stop a hidden App) and restores it, checks `required` fields,
  and passes the values to `onSubmit`. The draft is deleted after a
  successful submit. Password fields are never saved.
- Submit with `<Button type="submit" label="…" />`; it shows a spinner while
  `onSubmit`'s promise runs. Throw an `Error` from `onSubmit` to show its
  message above the fields.
- Every field has a visible `label`. Use `description` for what to enter and
  `placeholder` only for an example. The one exception is a search field at
  the top of a list: `kind="search"` with `labelHidden`, whose magnifier and
  placeholder ("Search plants") say what it does; its `label` still names it
  for screen readers. `ListDetailPage`'s `search` is such a field: give it
  `matches`, so that an open item stays open while the search hides its row.
  Errors say what to do: "Enter a date after the start date", not "Invalid".
- A long list with an order people know (days, letters) reads better under
  headings: sort it, and give `List` or `ListDetailPage` a `group`.
- Pick the control by the data: `TextField` (with `kind` for email, URL,
  password, phone, search, or `secret` for a key or token that is hidden
  but no password), `TextArea`, `NumberField`, `Select` for one of
  many, `RadioGroup` for one of a few that should all be visible, `Checkbox`
  for options set on submit, `Switch` for settings that apply at once,
  `Combobox` for searching many or choosing several, `DatePicker`, `Slider`
  for approximate values.

## Feedback

- `Toast` reports the outcome of an action that happened ("Saved"), with
  Undo where the action can be undone. Do not confirm reversible actions.
- `AlertDialog.confirm` asks before an action that cannot be undone;
  `AlertDialog.alert` tells something the user must read before going on.
- `Dialog` holds a short task in its own window (rename, a quick add);
  `Sheet` a longer side task or filters. On phones both come up from the
  bottom.
- `Tooltip` adds a hint on desktops only. Touch screens never see it, so
  never put information only in a tooltip.

## The user's text size

- Text follows the size the user set in the system, up to about three times
  the usual on iOS. The components grow with it: a button takes up to three
  lines, a `ListItem`'s value goes under its title, a `Composer`'s buttons go
  under its field. The labels of a bottom tab bar and a pushed page's title
  keep their size.
- Give a `Text` beside something else `lines`, so that it gives way instead
  of pushing the rest off the screen, and a `Stack` of texts in a `Row`
  `grow`, so that they wrap.

## Conversations

- A conversation screen is a `Page` with `scroll={false}`: a `ChatThread`
  fills it and scrolls on its own, and a `Composer` sits at its bottom,
  clear of the tab bar and the keyboard. In a `ListDetailPage` of
  conversations, set `detailScroll={false}`.
- `ChatThread`'s rows are `ChatMessage`s, and `AskCard`s for an Agent's
  questions. Give every message a stable id in `getKey`, and let a
  streaming reply grow in place under its id with `streaming`.
- `Composer` sends on Return on the desktops and with its button on touch
  screens; it never sends a composition in progress. Return `false` (or a
  promise of it) from `onSend` to keep the draft when sending fails.
- For things a message can point at (records, people), give `Composer` its
  `mentions`: typing `@` lists them, and `onSend` gets the place of each one
  picked beside the text. Store them with the message, and pass them to
  `ChatMessage`'s `mentions` so they stand out.
- A list of conversations marks a running or unread one with `ListItem`'s
  `status`, offers Archive and Delete as `swipeActions` (a context menu on
  the desktops), and loads older ones with `List`'s `onEndReached`.

## Copy

- Sentence case everywhere: titles, buttons, labels, menu items, badges.
- Buttons and menu items start with a verb that names the result: "Add
  plant", "Export CSV", "Delete note". Avoid "OK", "Yes" and "Submit".
- Labels are nouns without a colon. Descriptions are one sentence with a
  full stop; labels, titles and buttons have none.
- Say what happened and what to do next. Error messages never blame the
  user and never show codes or stack traces.
- Write numbers, dates and times with `Intl` in the user's locale. Use real,
  specific words from the App's domain; no lorem ipsum, no "Item 1".
- Write the App's UI in the language the user asked in.

## Platforms

The same source runs everywhere; the components adapt:

| Where                           | What changes                                                                                     |
| ------------------------------- | ------------------------------------------------------------------------------------------------ |
| Touch (phones, tablets)         | Controls and rows are at least 44 points tall; row actions always show; no tooltips              |
| Phones                          | `Dialog`, `Select`, `Combobox`, `DatePicker` and `Menu` come up as sheets from the bottom        |
| A wide pane (720 points up)     | `AppShell` shows a sidebar; `ListDetailPage` (960 up) shows the list and the detail side by side |
| A narrow pane on a touch screen | `AppShell` shows a bottom tab bar                                                                |
| A narrow pane with a pointer    | `AppShell` shows a row of tabs at the top                                                        |
| Compact panes (below 600)       | `Grid` shows one column, `Row collapse` stacks, page padding shrinks                             |

The platform changes the habits, never the brand. On iOS and Android (the
Mobile app, and native shells later), macOS (the macOS app) and Windows the
components take that platform's font (SF Pro, Roboto, Segoe UI Variable),
navigation, controls, popups, targets and feedback; the colours, the accent,
the radius scale, the icons and the App's content stay the theme's. The web
(and Linux) keeps the Desk look. On a desktop the layout still follows the
App's pane: an App in a narrow window or a split pane lays out as a narrow
App.

| Platform | What it looks like                                                                                                                                                                               |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| iOS      | Large page titles; a back button that names the page it leads to; a floating tab bar; fields as inset rows (label above the value); sheets with a grabber and Cancel; 44-point targets           |
| Android  | Material 3: a top app bar; a navigation bar with a tinted pill; outlined fields with the label on the border; pill buttons; bottom sheets with a drag handle; snackbars; 48-point targets        |
| macOS    | SF Pro at 13 points; a sidebar people can hide (its button starts the page's title row); 28-point push buttons and fields; an accent focus ring; translucent menus; compact alerts               |
| Windows  | Fluent: Segoe UI Variable at 14 points; a navigation pane with an accent line on the selection; 32-point buttons and fields with an accent underline on focus; content dialogs with a button bar |
| Web      | The Desk look (`DESIGN.md`)                                                                                                                                                                      |

Write the same App for all of them: never read the platform in App code,
never pass sizes or colours to make one platform look like another.

## Addresses and titles

The library keeps the App's address and title in the shell; App code does
not call the bridge for them.

- `AppShell`'s selected section is the first part of the address,
  `/<section id>`: a link, a pin or a reload opens that section, and the
  shell's back button and links move between sections. Use short, stable,
  lowercase section ids.
- A `NavStack` given `routes` keeps its pages in the rest of the address.
  `path` turns the stack into an address and `parse` turns an address back
  into the stack, first page included; `null` shows the first page. Write
  the return type on `parse`, so the routes' literal types are kept:

  ```tsx
  type Route = { name: 'list' } | { name: 'note'; id: string };
  const notes = createNavStack<Route>([{ name: 'list' }]);

  <NavStack
    stack={notes}
    routes={{
      path: (stack) => {
        const top = stack[stack.length - 1];
        return top?.name === 'note' ? `/${top.id}` : '';
      },
      parse: (path): Route[] | null => {
        const id = /^\/([\w-]+)$/.exec(path)?.[1];
        return id ? [{ name: 'list' }, { name: 'note', id }] : null;
      },
    }}
  >
    {(route) => (route.name === 'note' ? <Note id={route.id} /> : <Notes />)}
  </NavStack>;
  ```

  Inside an `AppShell` section the stack's address follows the section's:
  `/notes/42`. Each page shows its own data from the route (`Note` loads note
  `42`), because a deep link opens it without the pages before it running.

- The title of the `Page` on screen is the App's title in the shell: the
  selected section's page, the top page of a stack, an item's page in a
  `ListDetailPage`. Give each `Page` the specific name of what it shows
  ("Tomato seedlings", not "Detail").

## Cards

`@hatch/ui/card` holds the cards Hatch notifications show: a status pill,
a title, a sentence or two and a few data blocks (fields, steps, progress,
figures, a log excerpt), and questions answered in place. Use one where a
screen shows something with a state that changes and a shape, the way a
notification would: a deploy, a check run, an incident, a request waiting
for a decision. For ordinary grouped content use `Card` from `@hatch/ui`.

The names are the card markup's tags, so import them as one namespace and
write them as in markup; props are the markup's attributes in camelCase.
The inline marks are spelled out, since NSH has no lowercase tags: `Bold`
(`b`), `Italic` (`i`), `Strike` (`s`), `InlineCode` (`code`), `Link` (`a`),
`Time` (`time`), `LineBreak` (`br`). The markup itself, its components and
what each takes: [card markup](../../notification-content/references/card-markup.md).

```tsx
import * as Card from '@hatch/ui/card';

<Card.Card icon="deploy" status="Deployed" tone="success">
  <Card.Title>v12 is live</Card.Title>
  <Card.Text>
    Two changes; the data migration <Card.Bold>finished</Card.Bold>.
  </Card.Text>
  <Card.Fields>
    <Card.Field label="Version">v12</Card.Field>
    <Card.Field label="Took">48 s</Card.Field>
  </Card.Fields>
</Card.Card>;
```

- A card written in TSX is drawn, not stored. To store a card, send it as
  a notification or show one an Agent or the backend wrote, keep it as
  markup and show it with `<Card.CardMarkup source={markup} />` (or a
  render tree with `<Card.CardTree tree={tree} />`). It compiles the markup
  exactly as the platform does; markup it cannot use shows a notice with
  the problems (and `onError` gets them), never a blank space.
- Questions (`Choice` with `Option`s, `Buttons` with `Button`s, `Input`,
  `Submit`) are one form. `onSubmit` on the card gets the answers keyed by
  each question's `id`: an option id, a list of them for `multiple`, the
  text for `Input` (the shape a notification's answer has). Without its own
  `Submit` the card adds one when needed; when its last question is a
  `Buttons` row, pressing a button sends the card. A returned promise shows
  the card busy; a rejection shows its message on the card. After a submit
  the card shows the answers read-only, and the chosen option's
  `thenStatus` replaces the status; pass `repeatable` to keep it
  answerable, or `answers` to show an answer given elsewhere.
- A `Button` with `id` inside `Buttons` is an answer, with `href` a link.
  In TSX a `Button` may take `onPress` for an action of the App's own that
  is not an answer; markup has no handlers, so a markup button is always an
  answer or a link.
- Links (`Link`, `Step href`, `Button href`) to another App
  (`hatch://app/<slug>#/route`) open it, and web, `mailto:` and `tel:` links
  open outside the App. Pass `onLinkPress` to handle them yourself (open a
  page of the App for its own links). A link nothing here opens shows as
  text.
- Like every component, a card takes each platform's habits (type,
  buttons, fields, option rows) and keeps the theme's colours.

## Catalogue

Generated from the component types by `sdk-internal/ui/scripts/generate.ts`;
do not edit between the markers.

<!-- catalogue:start -->

### Layout

#### Page

One screen of the App: a scrolling body with the title row. In a `NavStack` above its first page, the title row starts with a back button. While it is shown (the selected section, the top of its stack) its title is the App's title in the shell; the deepest shown page wins. On iOS the first page of a stack shows a large title that scrolls with the content, and a page above it a navigation bar: back with the title of the page it leads to, the title in the middle, the actions at the end. On Android every page has a top app bar. On macOS the title row starts with the button that hides the `AppShell`'s sidebar. With `scroll={false}` the body does not scroll: the title stays in the bar (on iOS the inline title, never the large one) and the content fills the rest of the pane.

| Prop               | Type                     | Description                                                                                                                                                                                                                                                                                  |
| ------------------ | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `title` (required) | `string`                 | The page's title, in sentence case.                                                                                                                                                                                                                                                          |
| `description`      | `string`                 | One sentence under the title.                                                                                                                                                                                                                                                                |
| `actions`          | `JSX.Element`            | Buttons at the end of the title row: at most one primary.                                                                                                                                                                                                                                    |
| `children`         | `JSX.Element`            | The content.                                                                                                                                                                                                                                                                                 |
| `width`            | `PageWidth`              | The widest the content gets: `narrow` 672 points for forms and settings, `default` 1024, `wide` 1280, `full` the pane.                                                                                                                                                                       |
| `gap`              | `Space`                  | Space between the page's children; default `xl` (24 points).                                                                                                                                                                                                                                 |
| `hideTitle`        | `boolean`                | Hides the title row: for a page whose content starts with its own heading, such as an empty state. Screen readers still read the title.                                                                                                                                                      |
| `scroll`           | `boolean`                | `false`: the page does not scroll. Its content fills the pane under the title row, in a column, kept clear of the bottom tab bar, the home indicator and the keyboard: for a screen that scrolls a part of its own, such as a chat's `ChatThread` above a pinned `Composer`. Default `true`. |
| `onRefresh`        | `() => Promise<unknown>` | Reads the page's content again when the user pulls it down, on iOS and Android; the spinner stays until the promise settles. Give a refresh button too where there is no pull: the web and the desktops.                                                                                     |

#### Section

A titled group of content on a page.

| Prop          | Type          | Description                                              |
| ------------- | ------------- | -------------------------------------------------------- |
| `children`    | `JSX.Element` | The content.                                             |
| `title`       | `string`      | The title, in sentence case.                             |
| `description` | `string`      | One sentence under the title or label.                   |
| `actions`     | `JSX.Element` | Buttons at the end of the title row.                     |
| `gap`         | `Space`       | Space between the header and the children; default `md`. |

#### Stack

Children in a column.

| Prop       | Type          | Description                                       |
| ---------- | ------------- | ------------------------------------------------- |
| `children` | `JSX.Element` | The content.                                      |
| `gap`      | `Space`       | Space between children; default `md` (12 points). |
| `align`    | `Align`       | Cross-axis alignment; default `stretch`.          |
| `justify`  | `Justify`     | Main-axis distribution of the children.           |
| `grow`     | `boolean`     | Takes the space left in its parent.               |

#### Row

Children in a row.

| Prop       | Type          | Description                                                    |
| ---------- | ------------- | -------------------------------------------------------------- |
| `children` | `JSX.Element` | The content.                                                   |
| `gap`      | `Space`       | Space between children; default `sm` (8 points).               |
| `align`    | `Align`       | Cross-axis alignment; default `center`.                        |
| `justify`  | `Justify`     | Main-axis distribution of the children.                        |
| `wrap`     | `boolean`     | Wraps children onto more lines when they do not fit.           |
| `collapse` | `boolean`     | Becomes a column in a compact pane (narrower than 600 points). |
| `grow`     | `boolean`     | Takes the space left in its parent.                            |

#### Grid

Children in equal columns that follow the pane's width.

| Prop             | Type               | Description                                                                                |
| ---------------- | ------------------ | ------------------------------------------------------------------------------------------ |
| `children`       | `JSX.Element`      | The content.                                                                               |
| `columns`        | `1 \| 2 \| 3 \| 4` | Columns in a wide pane. A medium pane shows at most two and a compact pane one. Default 2. |
| `compactColumns` | `1 \| 2`           | Columns in a compact pane; default 1. Two suit small tiles such as `Stat`s.                |
| `gap`            | `Space`            | Default `lg` (16 points).                                                                  |

#### TileGrid

Tiles placed by column and row on a grid of equal columns and 80-point rows, such as a dashboard's widgets.

| Prop                 | Type          | Description                                                                                                       |
| -------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------- |
| `children`           | `JSX.Element` | The grid's `Tile`s.                                                                                               |
| `columns` (required) | `number`      | Columns across the grid, 1 to 12. Tiles are placed in these columns; one wider than the grid is cut to its width. |
| `gap`                | `Space`       | Space between tiles; default `lg` (16 points).                                                                    |

#### Tile

One tile of a `TileGrid`: its content (one element, such as a `Card`) fills the area it spans.

| Prop           | Type          | Description                  |
| -------------- | ------------- | ---------------------------- |
| `children`     | `JSX.Element` | The content.                 |
| `x` (required) | `number`      | The first column, from 0.    |
| `y` (required) | `number`      | The first row, from 0.       |
| `w` (required) | `number`      | Columns spanned, at least 1. |
| `h` (required) | `number`      | Rows spanned, 1 to 100.      |

#### Card

A white sheet that groups related content. Inside an App, cards sit flat on the window body with a hairline, as grouped content does in Desk windows.

| Prop          | Type                             | Description                                                                                                                              |
| ------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `children`    | `JSX.Element`                    | The content.                                                                                                                             |
| `title`       | `string`                         | The title, in sentence case.                                                                                                             |
| `description` | `string`                         | One sentence under the title or label.                                                                                                   |
| `actions`     | `JSX.Element`                    | Buttons at the end of the title row.                                                                                                     |
| `padding`     | `'none' \| 'sm' \| 'md' \| 'lg'` | Inner padding: `none`, `sm` 12, `md` 16 (default) or `lg` 24 points.                                                                     |
| `gap`         | `Space`                          | Space between the header and the content's children; default `md`.                                                                       |
| `onPress`     | `() => void`                     | Makes the whole card one button. Give it a `title`: screen readers read the title as the button's name. Do not put other buttons inside. |

#### Divider

A hairline between groups of content.

| Prop       | Type      | Description                             |
| ---------- | --------- | --------------------------------------- |
| `vertical` | `boolean` | A vertical line between items of a row. |

### Navigation

#### AppShell

The frame of an App with top-level sections. It decides the navigation from the App's own pane: a sidebar when the pane is wide, a bottom tab bar on narrow touch screens, a row of tabs at the top in a narrow desktop window. On macOS people can hide the sidebar. Each section's `content` is usually a `Page` or a `NavStack`. The selected section is the first segment of the App's address (`/<section id>`, then the section's `NavStack` path), so a deep link or a reload opens the same section and the shell can navigate between them.

| Prop                  | Type                    | Description                                                                                                                                                                                        |
| --------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `title` (required)    | `string`                | The App's name, shown above the sidebar.                                                                                                                                                           |
| `sections` (required) | `readonly AppSection[]` | Two to six top-level sections.                                                                                                                                                                     |
| `value`               | `string`                | The selected section's id, when the App controls it.                                                                                                                                               |
| `defaultValue`        | `string`                | The section shown first, when the App does not control it and the address names none.                                                                                                              |
| `onChange`            | `(id: string) => void`  | Called with the new value as the user changes it.                                                                                                                                                  |
| `actions`             | `JSX.Element`           | Buttons at the foot of the sidebar, or at the end of the top tab row: settings, account.                                                                                                           |
| `shortcuts`           | `AppShortcuts`          | What the user opens from every section: a list under the sections in the sidebar, a menu at the end of the top tab row. A bottom tab bar has no room for them: show them on a page of the App too. |

#### NavStack

Pages pushed on top of each other, with the platform's back gestures and keys. Each page above the first gets a back button in its title row. Only the top page counts as shown: it names the App's title.

| Prop                  | Type                        | Description                                                                                                                         |
| --------------------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `stack` (required)    | `NavStackState<R>`          | From `createNavStack`.                                                                                                              |
| `children` (required) | `(route: R) => JSX.Element` | The page of a route: a `Page`, or a page pattern.                                                                                   |
| `routes`              | `NavRoutes<R>`              | Keeps the stack in the App's address (deep links, reloads, the shell's back button). Without it the address names only the section. |

#### Tabs

A segmented control that switches between views of the same content. With `content` on its items it also shows the selected view.

| Prop               | Type                   | Description                                                          |
| ------------------ | ---------------------- | -------------------------------------------------------------------- |
| `label` (required) | `string`               | What the tabs choose between, for screen readers: "Views", "Period". |
| `items` (required) | `readonly TabItem[]`   | The items.                                                           |
| `value`            | `string`               | The selected id, when the App controls it.                           |
| `defaultValue`     | `string`               | The id selected at first, when the App does not control it.          |
| `onChange`         | `(id: string) => void` | Called with the new value as the user changes it.                    |
| `fullWidth`        | `boolean`              | Stretches the tabs across the width, each the same size.             |

#### PageDots

One dot per page, the current one filled: where you are among pages swiped or picked one at a time, such as dashboards. More dots than fit scroll, and the current one is kept in view.

| Prop               | Type                                       | Description                                                      |
| ------------------ | ------------------------------------------ | ---------------------------------------------------------------- |
| `count` (required) | `number`                                   | How many pages there are. With fewer than two, nothing shows.    |
| `index` (required) | `number`                                   | The page shown, from 0.                                          |
| `onSelect`         | `(index: number) => void`                  | Shows page `index`. Without it the dots only show where you are. |
| `pageLabel`        | `(index: number, count: number) => string` | Each dot's name for screen readers; default `Page 2 of 5`.       |

### Input

#### Button

A button that runs an action of the App.

| Prop               | Type                   | Description                                                                                                                                  |
| ------------------ | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `label` (required) | `string`               | The button's text, in sentence case: a verb for what it does.                                                                                |
| `kind`             | `ButtonKind`           | Its emphasis.                                                                                                                                |
| `size`             | `ControlSize`          | `sm` 30, `md` 36 (default), `lg` 46 points tall; taller on touch; on macOS 24, 28 and 36, on Windows 28, 32 and 40.                          |
| `icon`             | `IconData`             | An icon before the label.                                                                                                                    |
| `iconEnd`          | `IconData`             | An icon after the label, such as a chevron for a menu.                                                                                       |
| `loading`          | `boolean`              | Shows a spinner in place of the label and ignores presses.                                                                                   |
| `disabled`         | `boolean`              | Turns it off: it shows dimmed and takes no input.                                                                                            |
| `fullWidth`        | `boolean`              | Fills the width of its container.                                                                                                            |
| `type`             | `'button' \| 'submit'` | `submit` submits the `Form` the button is in.                                                                                                |
| `autoFocus`        | `boolean`              | Takes the keyboard focus when it is made (macOS, Windows, the web): for a step that takes the place of the one the user pressed a button in. |
| `onPress`          | `() => void`           | Called when it is pressed.                                                                                                                   |

#### IconButton

A square button with an icon only.

| Prop               | Type          | Description                                                                      |
| ------------------ | ------------- | -------------------------------------------------------------------------------- |
| `icon` (required)  | `IconData`    | An icon: one of the `Icon…` constants.                                           |
| `label` (required) | `string`      | What the button does. Screen readers read it, and desktops show it as a tooltip. |
| `kind`             | `ButtonKind`  | Default `subtle`.                                                                |
| `size`             | `ControlSize` | Its size.                                                                        |
| `disabled`         | `boolean`     | Turns it off: it shows dimmed and takes no input.                                |
| `selected`         | `boolean`     | A toggle that is on (a pressed state for screen readers).                        |
| `onPress`          | `() => void`  | Called when it is pressed.                                                       |

#### TextField

A one-line text field with its label.

| Prop               | Type                      | Description                                                                                                                                                                                      |
| ------------------ | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `label` (required) | `string`                  | The label above the control, in sentence case. Screen readers read it as the control's name.                                                                                                     |
| `description`      | `string`                  | One sentence under the label: what to enter, or what it is for.                                                                                                                                  |
| `error`            | `string`                  | An error under the control. Inside a `Form`, the form's errors for the field's `name` show here as well.                                                                                         |
| `required`         | `boolean`                 | Marks the field as required; a `Form` refuses to submit while it is empty.                                                                                                                       |
| `disabled`         | `boolean`                 | Turns it off: it shows dimmed and takes no input.                                                                                                                                                |
| `name`             | `string`                  | The key of the value in its `Form`: the form keeps the value, restores it from the draft and passes it to `onSubmit`.                                                                            |
| `value`            | `string`                  | The text, when the App controls it.                                                                                                                                                              |
| `onChange`         | `(value: string) => void` | Called with the new value as the user changes it.                                                                                                                                                |
| `onSubmit`         | `(value: string) => void` | Return was pressed.                                                                                                                                                                              |
| `placeholder`      | `string`                  | An example of what to enter, never the only instruction.                                                                                                                                         |
| `kind`             | `TextFieldKind`           | Its emphasis.                                                                                                                                                                                    |
| `icon`             | `IconData`                | An icon at the start of the well.                                                                                                                                                                |
| `maxLength`        | `number`                  | The most characters it takes.                                                                                                                                                                    |
| `readOnly`         | `boolean`                 | Shows the value for reading and copying, not editing.                                                                                                                                            |
| `autoFocus`        | `boolean`                 | Takes the keyboard as it shows, on the web and the desktops: for the first field of a `Dialog`, so typing starts there. Not on phones, where a keyboard nobody asked for covers half the screen. |
| `revealable`       | `boolean`                 | Adds a button that shows what a hidden field (`password`, `new-password`, `secret`) holds, and hides it again. Not on iOS: a field hidden again there loses its value to the next character.     |
| `labelHidden`      | `boolean`                 | Shows no label above the field; screen readers still read it. Only for `kind="search"` at the top of a list, where the magnifier and the placeholder say what the field does.                    |

#### TextArea

A multi-line text field with its label. It grows with its text.

| Prop               | Type                      | Description                                                                                                                                         |
| ------------------ | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `label` (required) | `string`                  | The label above the control, in sentence case. Screen readers read it as the control's name.                                                        |
| `description`      | `string`                  | One sentence under the label: what to enter, or what it is for.                                                                                     |
| `error`            | `string`                  | An error under the control. Inside a `Form`, the form's errors for the field's `name` show here as well.                                            |
| `required`         | `boolean`                 | Marks the field as required; a `Form` refuses to submit while it is empty.                                                                          |
| `disabled`         | `boolean`                 | Turns it off: it shows dimmed and takes no input.                                                                                                   |
| `name`             | `string`                  | The key of the value in its `Form`: the form keeps the value, restores it from the draft and passes it to `onSubmit`.                               |
| `value`            | `string`                  | The value, when the App controls it.                                                                                                                |
| `onChange`         | `(value: string) => void` | Called with the new value as the user changes it.                                                                                                   |
| `placeholder`      | `string`                  | An example shown while it is empty; never the only instruction.                                                                                     |
| `kind`             | `'text' \| 'code'`        | `text` for words (default), `code` for JSON, commands and the like: a fixed-width font, and no quotes, dashes or words corrected as the user types. |
| `rows`             | `3 \| 5 \| 8`             | Lines of text it shows before it grows: 3 (default), 5 or 8.                                                                                        |
| `maxRows`          | `12 \| 20`                | Lines it grows to; longer text scrolls inside it. For text that can be very long, so what follows the field stays near. Default: no limit.          |
| `maxLength`        | `number`                  | The most characters it takes.                                                                                                                       |
| `readOnly`         | `boolean`                 | Shows the value for reading and copying, not editing.                                                                                               |
| `autoFocus`        | `boolean`                 | Takes the keyboard as it shows, as `TextField`'s does.                                                                                              |

#### NumberField

A number with buttons to step it, and its label.

| Prop               | Type                              | Description                                                                                                           |
| ------------------ | --------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `label` (required) | `string`                          | The label above the control, in sentence case. Screen readers read it as the control's name.                          |
| `description`      | `string`                          | One sentence under the label: what to enter, or what it is for.                                                       |
| `error`            | `string`                          | An error under the control. Inside a `Form`, the form's errors for the field's `name` show here as well.              |
| `required`         | `boolean`                         | Marks the field as required; a `Form` refuses to submit while it is empty.                                            |
| `disabled`         | `boolean`                         | Turns it off: it shows dimmed and takes no input.                                                                     |
| `name`             | `string`                          | The key of the value in its `Form`: the form keeps the value, restores it from the draft and passes it to `onSubmit`. |
| `value`            | `number \| null`                  | The number, or `null` while empty.                                                                                    |
| `onChange`         | `(value: number \| null) => void` | Called with the new value as the user changes it.                                                                     |
| `min`              | `number`                          | The smallest value.                                                                                                   |
| `max`              | `number`                          | The largest value.                                                                                                    |
| `step`             | `number`                          | The step of the buttons and arrow keys; default 1.                                                                    |
| `placeholder`      | `string`                          | An example shown while it is empty; never the only instruction.                                                       |
| `unit`             | `string`                          | A unit after the number, such as "kg" or "%".                                                                         |
| `labelHidden`      | `boolean`                         | Only for screen readers: what is around it says what it is.                                                           |

#### Select

One value chosen from a list: a popup on desktops, a sheet on phones.

| Prop                 | Type                              | Description                                                                                                           |
| -------------------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `label` (required)   | `string`                          | The label above the control, in sentence case. Screen readers read it as the control's name.                          |
| `description`        | `string`                          | One sentence under the label: what to enter, or what it is for.                                                       |
| `error`              | `string`                          | An error under the control. Inside a `Form`, the form's errors for the field's `name` show here as well.              |
| `required`           | `boolean`                         | Marks the field as required; a `Form` refuses to submit while it is empty.                                            |
| `disabled`           | `boolean`                         | Turns it off: it shows dimmed and takes no input.                                                                     |
| `name`               | `string`                          | The key of the value in its `Form`: the form keeps the value, restores it from the draft and passes it to `onSubmit`. |
| `options` (required) | `readonly SelectOption[]`         | The choices.                                                                                                          |
| `value`              | `string \| null`                  | The chosen option's value, or `null` for none.                                                                        |
| `onChange`           | `(value: string \| null) => void` | Called with the new value as the user changes it.                                                                     |
| `placeholder`        | `string`                          | Shown while nothing is chosen; the library's `choose` label ("Choose") by default.                                    |
| `searchable`         | `boolean`                         | Adds a search field above long lists.                                                                                 |
| `clearable`          | `boolean`                         | Lets the user go back to no choice.                                                                                   |
| `labelHidden`        | `boolean`                         | Does not show the label, which still names the field: where what stands beside it says it already.                    |

#### Combobox

Values chosen from a list filtered by typing.

| Prop                 | Type                                 | Description                                                                                                           |
| -------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `label` (required)   | `string`                             | The label above the control, in sentence case. Screen readers read it as the control's name.                          |
| `description`        | `string`                             | One sentence under the label: what to enter, or what it is for.                                                       |
| `error`              | `string`                             | An error under the control. Inside a `Form`, the form's errors for the field's `name` show here as well.              |
| `required`           | `boolean`                            | Marks the field as required; a `Form` refuses to submit while it is empty.                                            |
| `disabled`           | `boolean`                            | Turns it off: it shows dimmed and takes no input.                                                                     |
| `name`               | `string`                             | The key of the value in its `Form`: the form keeps the value, restores it from the draft and passes it to `onSubmit`. |
| `options` (required) | `readonly SelectOption[]`            | The choices.                                                                                                          |
| `value`              | `readonly string[]`                  | The chosen values; one at most unless `multiple`.                                                                     |
| `onChange`           | `(value: readonly string[]) => void` | Called with the new value as the user changes it.                                                                     |
| `multiple`           | `boolean`                            | Lets the user choose several values.                                                                                  |
| `placeholder`        | `string`                             | An example shown while it is empty; never the only instruction.                                                       |

#### Checkbox

An option that is on or off, set with others on submit.

| Prop               | Type                         | Description                                                                                                           |
| ------------------ | ---------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `label` (required) | `string`                     | The label above the control, in sentence case. Screen readers read it as the control's name.                          |
| `description`      | `string`                     | One sentence under the label: what to enter, or what it is for.                                                       |
| `error`            | `string`                     | An error under the control. Inside a `Form`, the form's errors for the field's `name` show here as well.              |
| `disabled`         | `boolean`                    | Turns it off: it shows dimmed and takes no input.                                                                     |
| `name`             | `string`                     | The key of the value in its `Form`: the form keeps the value, restores it from the draft and passes it to `onSubmit`. |
| `checked`          | `boolean`                    | Checked, when the App controls it.                                                                                    |
| `onChange`         | `(checked: boolean) => void` | Called with the new value as the user changes it.                                                                     |
| `indeterminate`    | `boolean`                    | Neither checked nor unchecked: some of the items it stands for are.                                                   |

#### Switch

A setting that takes effect at once when turned on or off.

| Prop               | Type                         | Description                                                                                                                       |
| ------------------ | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `label` (required) | `string`                     | The label above the control, in sentence case. Screen readers read it as the control's name.                                      |
| `description`      | `string`                     | One sentence under the label: what to enter, or what it is for.                                                                   |
| `error`            | `string`                     | An error under the control. Inside a `Form`, the form's errors for the field's `name` show here as well.                          |
| `disabled`         | `boolean`                    | Turns it off: it shows dimmed and takes no input.                                                                                 |
| `name`             | `string`                     | The key of the value in its `Form`: the form keeps the value, restores it from the draft and passes it to `onSubmit`.             |
| `checked`          | `boolean`                    |                                                                                                                                   |
| `onChange`         | `(checked: boolean) => void` | Called with the new value as the user changes it.                                                                                 |
| `labelHidden`      | `boolean`                    | Shows the switch alone, as a `ListItem`'s control whose title already says what it turns on. Screen readers still read the label. |

#### RadioGroup

Exactly one of a few options, all visible at once.

| Prop                 | Type                      | Description                                                                                                           |
| -------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `label` (required)   | `string`                  | The label above the control, in sentence case. Screen readers read it as the control's name.                          |
| `description`        | `string`                  | One sentence under the label: what to enter, or what it is for.                                                       |
| `error`              | `string`                  | An error under the control. Inside a `Form`, the form's errors for the field's `name` show here as well.              |
| `required`           | `boolean`                 | Marks the field as required; a `Form` refuses to submit while it is empty.                                            |
| `disabled`           | `boolean`                 | Turns it off: it shows dimmed and takes no input.                                                                     |
| `name`               | `string`                  | The key of the value in its `Form`: the form keeps the value, restores it from the draft and passes it to `onSubmit`. |
| `options` (required) | `readonly RadioOption[]`  | The choices.                                                                                                          |
| `value`              | `string \| null`          | The chosen value, when the App controls it.                                                                           |
| `onChange`           | `(value: string) => void` | Called with the new value as the user changes it.                                                                     |
| `direction`          | `'column' \| 'row'`       | `row` lays short options side by side; default `column`.                                                              |

#### Slider

A number picked along a track, for values where the exact number matters less than the position: volume, brightness, a target.

| Prop               | Type                        | Description                                                                                                           |
| ------------------ | --------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `label` (required) | `string`                    | The label above the control, in sentence case. Screen readers read it as the control's name.                          |
| `description`      | `string`                    | One sentence under the label: what to enter, or what it is for.                                                       |
| `error`            | `string`                    | An error under the control. Inside a `Form`, the form's errors for the field's `name` show here as well.              |
| `disabled`         | `boolean`                   | Turns it off: it shows dimmed and takes no input.                                                                     |
| `name`             | `string`                    | The key of the value in its `Form`: the form keeps the value, restores it from the draft and passes it to `onSubmit`. |
| `value`            | `number`                    | The value, when the App controls it.                                                                                  |
| `onChange`         | `(value: number) => void`   | Called with the new value as the user changes it.                                                                     |
| `min`              | `number`                    | The smallest value.                                                                                                   |
| `max`              | `number`                    | The largest value.                                                                                                    |
| `step`             | `number`                    |                                                                                                                       |
| `formatValue`      | `(value: number) => string` | Writes the value beside the label: `(value) => \`${value} %\``.                                                       |

#### DatePicker

A date, or a date and time, picked from a calendar: a popup on desktops, a sheet on phones.

| Prop               | Type                              | Description                                                                                                           |
| ------------------ | --------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `label` (required) | `string`                          | The label above the control, in sentence case. Screen readers read it as the control's name.                          |
| `description`      | `string`                          | One sentence under the label: what to enter, or what it is for.                                                       |
| `error`            | `string`                          | An error under the control. Inside a `Form`, the form's errors for the field's `name` show here as well.              |
| `required`         | `boolean`                         | Marks the field as required; a `Form` refuses to submit while it is empty.                                            |
| `disabled`         | `boolean`                         | Turns it off: it shows dimmed and takes no input.                                                                     |
| `name`             | `string`                          | The key of the value in its `Form`: the form keeps the value, restores it from the draft and passes it to `onSubmit`. |
| `value`            | `string \| null`                  | The date as ISO 8601: `2026-04-12`, or `2026-04-12T09:30` with `withTime`; `null` for none.                           |
| `onChange`         | `(value: string \| null) => void` | Called with the new value as the user changes it.                                                                     |
| `withTime`         | `boolean`                         | Also picks a time of day.                                                                                             |
| `placeholder`      | `string`                          | Shown while no date is picked; the library's `pickDate` label ("Pick a date") by default.                             |
| `clearable`        | `boolean`                         | Lets the user go back to no date.                                                                                     |

#### Form

A form: keeps its named fields' values, saves them as a draft while the user types, checks required fields and submits.

| Prop                  | Type                                                          | Description                                                                                                                                                                                       |
| --------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id` (required)       | `string`                                                      | Names the form's draft: unique in the App and stable across releases, such as `"new-expense"` or `"edit-note"`.                                                                                   |
| `onSubmit` (required) | `(values: FormValues) => unknown`                             | Runs when the form is submitted and every required field has a value. A promise keeps submit buttons busy; a rejection shows its message above the fields. The draft is deleted once it resolves. |
| `initialValues`       | `FormValues`                                                  | Values the fields start with, by `name`.                                                                                                                                                          |
| `onChange`            | `() => void`                                                  | The user changed a field that has a `name`.                                                                                                                                                       |
| `validate`            | `(values: FormValues) => Record<string, string> \| undefined` | Extra checks on submit: an error message by field `name`, or nothing.                                                                                                                             |
| `saveDraft`           | `boolean`                                                     | Keeps unsent input on the device so it survives the shell stopping a hidden App. Default true. Password fields are never kept.                                                                    |
| `disabled`            | `boolean`                                                     | Turns every field and submit button off.                                                                                                                                                          |
| `gap`                 | `Space`                                                       | Space between the fields; default `lg` (16 points).                                                                                                                                               |
| `children`            | `JSX.Element`                                                 | Fields with a `name`, and a `Button` with `type="submit"`.                                                                                                                                        |

#### Field

A form control's label, description and error around the control.

| Prop               | Type          | Description                                                                                                                                   |
| ------------------ | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `label` (required) | `string`      | The label above the control, in sentence case. Screen readers read it as the control's name.                                                  |
| `description`      | `string`      | One sentence under the label: what to enter, or what it is for.                                                                               |
| `error`            | `string`      | An error under the control. Inside a `Form`, the form's errors for the field's `name` show here as well.                                      |
| `required`         | `boolean`     | Marks the field as required; a `Form` refuses to submit while it is empty.                                                                    |
| `children`         | `JSX.Element` | The control.                                                                                                                                  |
| `labelHidden`      | `boolean`     | Leaves the label to screen readers (the control names itself with it): only for a search field whose icon and placeholder say what it is for. |

### Display

#### Text

Body text.

| Prop         | Type                              | Description                                                           |
| ------------ | --------------------------------- | --------------------------------------------------------------------- |
| `children`   | `JSX.Element`                     | The text. Nested `Text` elements are spans of the same paragraph.     |
| `size`       | `'sm' \| 'md' \| 'lg'`            | `sm` caption (12), `md` body (14, default), `lg` lead paragraph (16). |
| `weight`     | `'regular' \| 'strong' \| 'bold'` | `regular` (500, default), `strong` (600) or `bold` (700).             |
| `tone`       | `TextTone`                        | Ink by default; `muted` for secondary text.                           |
| `align`      | `'start' \| 'center' \| 'end'`    |                                                                       |
| `lines`      | `1 \| 2 \| 3 \| 4`                | Cuts the text to this many lines with an ellipsis.                    |
| `mono`       | `boolean`                         | JetBrains Mono, for identifiers, codes and values people copy.        |
| `selectable` | `boolean`                         | Lets people select and copy the text. Only for content they copy.     |

#### Heading

A heading, announced as one by screen readers.

| Prop       | Type                           | Description                                                                    |
| ---------- | ------------------------------ | ------------------------------------------------------------------------------ |
| `children` | `JSX.Element`                  | The heading's text.                                                            |
| `level`    | `1 \| 2 \| 3 \| 4`             | 1 display (30), 2 page title (24, default), 3 section (20), 4 subsection (17). |
| `tone`     | `'default' \| 'muted'`         | What its colour means.                                                         |
| `align`    | `'start' \| 'center' \| 'end'` |                                                                                |
| `lines`    | `1 \| 2`                       |                                                                                |

#### Badge

A short label for a status or a count (DESIGN.md "Status chip"). On Android it is Material's outlined chip, the tone in its text and dot.

| Prop               | Type      | Description                                           |
| ------------------ | --------- | ----------------------------------------------------- |
| `label` (required) | `string`  | One or two words in sentence case: "Active", "3 due". |
| `tone`             | `Tone`    | Default `neutral`. Keep ordinary metadata neutral.    |
| `dot`              | `boolean` | A dot before the label, for a status.                 |

#### Avatar

A person's picture, or a monogram on a colour chosen from their name.

| Prop              | Type                 | Description                                                                                                |
| ----------------- | -------------------- | ---------------------------------------------------------------------------------------------------------- |
| `name` (required) | `string`             | The person's or the thing's name: its first letter is the monogram, and screen readers read it.            |
| `src`             | `string`             | An image URL; the monogram shows while it loads and when it fails.                                         |
| `colorKey`        | `string`             | Picks the monogram colour; default the name. Pass an id so the colour stays when the name changes.         |
| `size`            | `AvatarSize`         | `sm` 24, `md` 32 (default), `lg` 40, `xl` 56 points.                                                       |
| `shape`           | `'circle' \| 'tile'` | `circle` for people (default), `tile` for things such as a project.                                        |
| `decorative`      | `boolean`            | Hidden from screen readers: for an avatar beside the name it shows, inside a control that already says it. |

#### List

Rows of related items on one sheet, divided by hairlines.

| Prop           | Type                             | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `title`        | `string`                         | A short label above the list, written in sentence case; it shows as a small uppercase group label.                                                                                                                                                                                                                                                                                                                                                                     |
| `items`        | `readonly T[]`                   | The items, with `renderItem`; or pass `ListItem`s as children.                                                                                                                                                                                                                                                                                                                                                                                                         |
| `renderItem`   | `(item: () => T) => JSX.Element` | One `ListItem` per item; `item()` follows the row.                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `getKey`       | `(item: T) => string`            | Keeps rows by an id of each item; default the item itself.                                                                                                                                                                                                                                                                                                                                                                                                             |
| `group`        | `(item: T) => string`            | The heading an item goes under, such as its day. Items that follow one another with the same heading are a group, on a sheet of its own: sort them so. `''` shows none. Needs `items` and `renderItem`; give it from the start.                                                                                                                                                                                                                                        |
| `children`     | `JSX.Element`                    | Rows as children, when there is no `items`.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `empty`        | `string`                         | The line shown when `items` is empty; the library's `empty` label ("Nothing here yet.") by default.                                                                                                                                                                                                                                                                                                                                                                    |
| `loading`      | `boolean`                        | Shows placeholder rows while the items load.                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `onEndReached` | `() => void`                     | The rows came within a screen of the end of the scroll view the list is in: load the next page of `items`. Called again as the list nears its end after it grows, and at once while the rows do not fill the screen. Needs `items` and `renderItem`; rows are then made as they come near the screen, so keep their state in the App's data. Keep passing it once there is nothing more to load (return without loading): adding or removing it makes every row again. |
| `loadingMore`  | `boolean`                        | The next page is loading: a spinner after the rows, and `onEndReached` waits for it to end.                                                                                                                                                                                                                                                                                                                                                                            |

#### ListItem

One row of a `List` (DESIGN.md "List row").

| Prop               | Type                                                                            | Description                                                                                                                                                                                                                                                                                                                        |
| ------------------ | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `title` (required) | `string`                                                                        | The title, in sentence case.                                                                                                                                                                                                                                                                                                       |
| `description`      | `string`                                                                        | One meta line under the title.                                                                                                                                                                                                                                                                                                     |
| `wrap`             | `boolean`                                                                       | The description goes on to further lines, up to six, instead of being cut to one: for a row whose description says what nothing else shows.                                                                                                                                                                                        |
| `icon`             | `IconData`                                                                      | A 34-point tile with this icon at the start.                                                                                                                                                                                                                                                                                       |
| `avatar`           | `{ name: string; src?: string; shape?: 'circle' \| 'tile'; colorKey?: string }` | An avatar at the start: a person's (a circle), or a thing's such as an App's icon (`shape: 'tile'`). `colorKey` keeps the monogram's colour when the name changes.                                                                                                                                                                 |
| `value`            | `string`                                                                        | A value at the end: "6 plants", "Tomorrow". Keep it short: a long one takes two lines at most, and shares the row with a long title. With the user's largest text sizes it goes under the title.                                                                                                                                   |
| `badge`            | `BadgeProps`                                                                    | A status chip at the end.                                                                                                                                                                                                                                                                                                          |
| `control`          | `JSX.Element`                                                                   | A control at the end, such as a `Switch` without its own label row.                                                                                                                                                                                                                                                                |
| `onPress`          | `() => void`                                                                    | Makes the row open something; it gets a chevron.                                                                                                                                                                                                                                                                                   |
| `chevron`          | `boolean`                                                                       | `false`: a press picks the row or acts at once, so it gets none.                                                                                                                                                                                                                                                                   |
| `selected`         | `boolean`                                                                       | The current item of a navigation list.                                                                                                                                                                                                                                                                                             |
| `disabled`         | `boolean`                                                                       | Turns it off: it shows dimmed and takes no input.                                                                                                                                                                                                                                                                                  |
| `actions`          | `readonly Action[]`                                                             | Icon actions at the end: shown on hover and keyboard focus with a pointer, always on touch screens.                                                                                                                                                                                                                                |
| `status`           | `{ tone: Tone; label: string }`                                                 | A coloured dot before the title and its meaning for screen readers: a running task, something unread. Colour never says it alone: the label is read with the title.                                                                                                                                                                |
| `swipeActions`     | `readonly RowAction[]`                                                          | Actions a finger reveals by swiping the row toward the start, on iOS and Android: Archive, Delete. Elsewhere they are the row's context menu, unless `menu` is given; screen readers offer them as the row's actions. Keep them to one to three. A row made without them never swipes: pass `[]` for one whose actions come later. |
| `menu`             | `readonly MenuEntry[]`                                                          | The row's context menu: a right click (or Control-click) on the desktops and the web, a held finger on touch screens.                                                                                                                                                                                                              |

#### IconTileGrid

Icon tiles in rows, as many to a row as fit.

| Prop           | Type          | Description                                                                                                       |
| -------------- | ------------- | ----------------------------------------------------------------------------------------------------------------- |
| `children`     | `JSX.Element` | The grid's `IconTile`s.                                                                                           |
| `minTileWidth` | `number`      | The narrowest a tile gets, in points; default 88. The grid fits as many columns as its width takes, one at least. |

#### IconTile

One tile of an `IconTileGrid`.

| Prop               | Type                   | Description                                                                                                            |
| ------------------ | ---------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `label` (required) | `string`               | The name under the icon; screen readers read it as the button's.                                                       |
| `icon` (required)  | `IconTileIcon`         | The icon: an image, else a monogram.                                                                                   |
| `onPress`          | `() => void`           | Called when it is pressed.                                                                                             |
| `menu`             | `readonly MenuEntry[]` | The tile's context menu: a right click (or Control-click) on the desktops and the web, a held finger on touch screens. |
| `disabled`         | `boolean`              | Turns it off: it shows dimmed and takes no input.                                                                      |

#### DataTable

Rows of records in columns, for data people compare and sort. It scrolls sideways in narrow panes and down past `visibleRows`.

| Prop                 | Type                            | Description                                                                                          |
| -------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `label` (required)   | `string`                        | What the table lists, for screen readers: "Expenses".                                                |
| `columns` (required) | `readonly DataTableColumn<T>[]` |                                                                                                      |
| `rows` (required)    | `readonly T[]`                  |                                                                                                      |
| `onRowPress`         | `(row: T) => void`              | A row was pressed, or chosen with the arrow keys and Return: open it.                                |
| `visibleRows`        | `5 \| 10 \| 15 \| 20`           | Rows the table shows before it scrolls; default 10.                                                  |
| `loading`            | `boolean`                       | Shows a spinner in place of rows that have not loaded yet.                                           |
| `empty`              | `string`                        | One line shown when there are no rows; the library's `empty` label ("Nothing here yet.") by default. |

#### Stat

A key figure with its label and change.

| Prop               | Type                       | Description                                             |
| ------------------ | -------------------------- | ------------------------------------------------------- |
| `label` (required) | `string`                   | What is measured: "Harvested this month".               |
| `value` (required) | `string`                   | The figure, formatted: "12.4 kg", "86 %".               |
| `change`           | `string`                   | The change against a comparison, formatted: "+8 %".     |
| `trend`            | `'up' \| 'down' \| 'flat'` | Whether the change is up, down or flat.                 |
| `upIsGood`         | `boolean`                  | Whether up is good (default) or bad, such as for costs. |
| `comparison`       | `string`                   | What the change compares with: "vs last month".         |
| `icon`             | `IconData`                 | An icon: one of the `Icon…` constants.                  |

#### Progress

How far a task has come.

| Prop               | Type                                             | Description                                                                         |
| ------------------ | ------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `label` (required) | `string`                                         | What is in progress, for screen readers and shown above the bar.                    |
| `value`            | `number`                                         | From 0 to 100.                                                                      |
| `indeterminate`    | `boolean`                                        | Work whose end is not known: the bar moves without a value.                         |
| `showValue`        | `boolean`                                        | Writes the value beside the label; default the percentage. Pass `false` to hide it. |
| `tone`             | `'accent' \| 'success' \| 'warning' \| 'danger'` | What its colour means.                                                              |

#### EmptyState

What a page or a list shows while it has nothing to show.

| Prop               | Type                    | Description                                                                              |
| ------------------ | ----------------------- | ---------------------------------------------------------------------------------------- |
| `title` (required) | `string`                | What would be here: "No harvests yet".                                                   |
| `description`      | `string`                | One or two sentences: why it is empty and what to do.                                    |
| `icon`             | `IconData`              | An icon: one of the `Icon…` constants.                                                   |
| `action`           | `Action`                | The way forward: at most one, shown as the primary button.                               |
| `secondaryAction`  | `Action`                | A second, quieter way forward.                                                           |
| `tone`             | `'neutral' \| 'accent'` | `accent` tints the icon tile; default `neutral`.                                         |
| `compact`          | `boolean`               | One muted line in place of a list's rows, for an empty list or a search without results. |

#### Skeleton

A placeholder in the shape of content that is loading.

| Prop    | Type                            | Description                                                                                    |
| ------- | ------------------------------- | ---------------------------------------------------------------------------------------------- |
| `shape` | `'text' \| 'circle' \| 'block'` | `text` lines (default), a `circle` such as an avatar, or a `block` such as an image or a card. |
| `lines` | `1 \| 2 \| 3 \| 4 \| 5`         | Lines of text; default 3. The last is shorter.                                                 |

#### Icon

An icon from the `@hatch/ui` set, drawn natively.

| Prop              | Type       | Description                                                                                                    |
| ----------------- | ---------- | -------------------------------------------------------------------------------------------------------------- |
| `icon` (required) | `IconData` | The icon: one of the `Icon…` constants exported by `@hatch/ui`.                                                |
| `size`            | `IconSize` | 12 (`xs`) to 26 (`2xl`) points; default `md` (16).                                                             |
| `tone`            | `IconTone` | Default ink. A tone never carries meaning alone: pair it with text.                                            |
| `label`           | `string`   | Makes the icon an image a screen reader announces. Leave it out when text beside the icon says the same thing. |

### Feedback

#### Dialog

A modal window over the App for a short task: a centred window on desktops, a sheet from the bottom on phones. Content longer than the window scrolls by itself. What scrolls on its own (`ChatThread`, `Page`, `NavStack`) belongs in a page.

| Prop                      | Type                      | Description                                                                                              |
| ------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------- |
| `open` (required)         | `boolean`                 | Shown while true.                                                                                        |
| `onOpenChange` (required) | `(open: boolean) => void` | The user closed it (Escape, the backdrop, a swipe, the close button), or it opened. Set `open` to match. |
| `title` (required)        | `string`                  | The title, which screen readers read as its name.                                                        |
| `description`             | `string`                  | One or two sentences under the title.                                                                    |
| `children`                | `JSX.Element`             | The content.                                                                                             |
| `actions`                 | `JSX.Element`             | Buttons at the bottom: the main action last, at most one primary.                                        |
| `locked`                  | `boolean`                 | Only the App closes it, with a button of its own: for work that must end first, or a secret shown once.  |
| `size`                    | `'sm' \| 'md' \| 'lg'`    | Its width on desktops: `sm` 384, `md` 512 (default), `lg` 672 points.                                    |

#### Sheet

A panel for a longer side task: from the bottom on touch screens and in compact panes, from the end edge on desktops. Its content scrolls by itself, as a `Dialog`'s, with the same exceptions.

| Prop                      | Type                      | Description                                                                                              |
| ------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------- |
| `open` (required)         | `boolean`                 | Shown while true.                                                                                        |
| `onOpenChange` (required) | `(open: boolean) => void` | The user closed it (Escape, the backdrop, a swipe, the close button), or it opened. Set `open` to match. |
| `title` (required)        | `string`                  | The title, which screen readers read as its name.                                                        |
| `description`             | `string`                  | One or two sentences under the title.                                                                    |
| `children`                | `JSX.Element`             | The content.                                                                                             |
| `actions`                 | `JSX.Element`             | Buttons at the bottom: the main action last, at most one primary.                                        |
| `locked`                  | `boolean`                 | Only the App closes it, with a button of its own: for work that must end first, or a secret shown once.  |

#### AlertDialog

Asks the user to confirm before an action that cannot be undone. Do not ask for actions that can be undone: do them, and offer Undo in a `Toast`.

| Member    | Type                                                                                                                                                                                                             | Description                                              |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `confirm` | `confirm(options: { title: string; description?: string; /** The action, as a verb: "Delete", "Leave". */ confirmLabel: string; cancelLabel?: string; /** Draws the action in red. */ destructive?: boolean; })` | Resolves to true when the user confirms.                 |
| `alert`   | `alert(options: { title: string; description?: string; buttonLabel?: string; })`                                                                                                                                 | Tells the user something they must read before going on. |

#### Toast

Short messages over the App that go away on their own: "Saved", "Could not send · Try again". Call from anywhere after `mount`.

| Member    | Type                                           | Description                            |
| --------- | ---------------------------------------------- | -------------------------------------- |
| `show`    | `show(options: ToastOptions)`                  | Shows a toast; returns its id.         |
| `success` | `success(title: string, description?: string)` | Shows a success toast.                 |
| `error`   | `error(title: string, description?: string)`   | Shows a toast for a failure.           |
| `dismiss` | `dismiss(id: string)`                          | Removes a toast before its time is up. |

#### Tooltip

A hint shown while the pointer rests on its element, on desktops. Touch screens have no hover, so never put information only in a tooltip.

| Prop               | Type          | Description                                                     |
| ------------------ | ------------- | --------------------------------------------------------------- |
| `label` (required) | `string`      | A short hint, one line: what the element does or what it shows. |
| `children`         | `JSX.Element` | The element the hint is about.                                  |

#### Menu

Actions behind a button: a popup on desktops and wide touch screens (a tablet, an unfolded phone), a sheet on phones. Use it for secondary actions; keep the main action of a view on a visible button.

| Prop               | Type                   | Description                                                                                                                                                                                                                                                                                          |
| ------------------ | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `label` (required) | `string`               | What the menu holds, as the trigger's name: "More actions", "Sort".                                                                                                                                                                                                                                  |
| `items` (required) | `readonly MenuEntry[]` | The items.                                                                                                                                                                                                                                                                                           |
| `search`           | `MenuSearch`           | A search field above the entries, for a menu of many: give the entries that match in `items`, and one that is `disabled` to say that none does. The field keeps the keyboard: the arrows go through the entries, and an entry with `items` shows those in place of the others, until the user types. |
| `footer`           | `readonly MenuEntry[]` | Entries under the others. With `search`, they stay in view while those scroll.                                                                                                                                                                                                                       |
| `trigger`          | `'icon' \| 'button'`   | `icon` (default) shows an icon button; `button` a button with the label and a chevron, the label cut short when there is no room.                                                                                                                                                                    |
| `quiet`            | `boolean`              | A `button` without an outline, for a `Composer`'s `endTools`. On the web; the other looks keep theirs.                                                                                                                                                                                               |
| `detail`           | `string`               | Said after the label of a `button`, quieter than it: "Medium" after a model's name.                                                                                                                                                                                                                  |
| `icon`             | `IconData`             | The trigger's icon; default three dots.                                                                                                                                                                                                                                                              |

### Chat

#### ChatThread

The messages of a conversation, filling the space it is given and scrolling on its own: put it in a `Page` with `scroll={false}`, above a `Composer`. It opens at the newest message and rests at the bottom while the messages are short. A reader at the bottom stays there as messages arrive and a reply streams in; one scrolled up keeps their place.

| Prop                    | Type                                          | Description                                                                                                                                                                                                                                                         |
| ----------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `label` (required)      | `string`                                      | What screen readers call the conversation: "Conversation".                                                                                                                                                                                                          |
| `items` (required)      | `readonly T[]`                                | The messages, oldest first.                                                                                                                                                                                                                                         |
| `getKey` (required)     | `(item: T) => string`                         | The id of each message: a message keeps its row, and what it holds, as messages arrive and older ones load.                                                                                                                                                         |
| `renderItem` (required) | `(item: () => T) => JSX.Element`              | One `ChatMessage` (or anything else, such as an `AskCard`) per message; `item()` follows the message as it changes. A row that scrolls far away is made again when it returns: keep what the user entered in it, such as an `AskCard`'s `draft`, in the App's data. |
| `onLoadOlder`           | `() => void`                                  | The reader scrolled near the oldest message: load older ones and put them before `items`. The messages on screen stay where they are.                                                                                                                               |
| `loadingOlder`          | `boolean`                                     | Older messages are loading: a spinner above the first message, and `onLoadOlder` waits for it to end.                                                                                                                                                               |
| `empty`                 | `JSX.Element`                                 | Shown in place of the messages while there are none: an `EmptyState`, suggestions.                                                                                                                                                                                  |
| `onViewable`            | `(keys: readonly string[]) => void`           | The keys of the messages on screen, oldest first, each time they change: whether the reader reached the newest, which they read.                                                                                                                                    |
| `scrollTo`              | `{ key: string; animated?: boolean } \| null` | Scrolls to a message, its top at the top of the thread: each new request (a new object) scrolls once, when that message is listed. `animated: false` goes there at once.                                                                                            |
| `rest`                  | `'start' \| 'end'`                            | Where messages shorter than the thread rest: at its `end`, next to the composer (default), or at its `start`.                                                                                                                                                       |
| `maxWidth`              | `number`                                      | The widest the messages get, in points.                                                                                                                                                                                                                             |

#### ChatMessage

One message of a conversation. The user's sits at the end in a bubble; the Agent's reply fills the column as Markdown, as it streams in.

| Prop              | Type                                                                                                 | Description                                                                                                                                                                                     |
| ----------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `role` (required) | `'user' \| 'agent'`                                                                                  | Who wrote it: the user's own message, or the Agent's reply.                                                                                                                                     |
| `text` (required) | `string`                                                                                             | The message: the user's as plain text, the Agent's as Markdown.                                                                                                                                 |
| `mentions`        | `readonly ComposerMention[]`                                                                         | The mentions in the user's text, as `Composer` sent them: they stand out from the words around them.                                                                                            |
| `fold`            | `{ open: boolean; onToggle: () => void; labels: { open: string; close: string }; inside?: boolean }` | Folds a long message of the user's: more than about eight lines show in part, with a button under them to see all. Keep `open` in the App's data, as a row that scrolls far away is made again. |
| `streaming`       | `boolean`                                                                                            | The reply is still arriving: Markdown its end leaves open shows as if closed, and a caret marks where the text grows.                                                                           |
| `children`        | `JSX.Element`                                                                                        | Content under the text: attachments, an `AskCard`, a card.                                                                                                                                      |
| `meta`            | `string`                                                                                             | A short line under the message: its time, "Sending…", "Stopped".                                                                                                                                |
| `onLinkPress`     | `(url: string) => void`                                                                              | A link in the Agent's reply was pressed. Without it another App's link opens here, and a web, mail or phone link outside the App.                                                               |

#### Composer

The field a message is written in, with its send and stop button. It starts one line tall (two on the web) and grows with the text. On the web and the desktops Return sends and Shift+Return starts a new line; on touch screens Return starts a new line and the send button sends. A Return never sends while an input method composes, nor the Return that picks its candidate (pinyin, kana). On Android, whose keyboards compose the word being typed, the send button ends the composition and sends the text as shown, in a browser on an Android device too; on iOS and the desktops it waits for the composition to end (`compositionHoldsSend`).

| Prop                 | Type                                                                                                                                                                 | Description                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `label` (required)   | `string`                                                                                                                                                             | What screen readers call the field: "Message". It shows no label.                                                                                                                                                                                                                                                                                                                                                                     |
| `placeholder`        | `string`                                                                                                                                                             | "Ask anything", "Reply to the Agent".                                                                                                                                                                                                                                                                                                                                                                                                 |
| `value`              | `string`                                                                                                                                                             | The text, when the App controls it (a draft kept across screens).                                                                                                                                                                                                                                                                                                                                                                     |
| `onChange`           | `(value: string) => void`                                                                                                                                            | Called with the new value as the user changes it.                                                                                                                                                                                                                                                                                                                                                                                     |
| `onSend` (required)  | `((text: string) => boolean \| void \| Promise<boolean \| void>) \| (( text: string, mentions: ComposerMention[], ) => boolean \| void \| Promise<boolean \| void>)` | Send the message. The text comes trimmed. The field empties once it returns, unless it returns `false`; a promise keeps the text, and the send button busy, until it settles, then takes the sent text out of the field unless it gives `false` or rejects: what the user typed meanwhile stays. With `mentions`, the second argument has the places of the text that mention something, in order: `@` and the name, from `start` on. |
| `running`            | `boolean`                                                                                                                                                            | The Agent is answering: the send button becomes a stop button.                                                                                                                                                                                                                                                                                                                                                                        |
| `onSendOther`        | `ComposerProps['onSend']`                                                                                                                                            | Sends the message the other way while the Agent answers, as `onSend` does it the usual one: for a chat where a message can wait its turn or steer the answer. Command+Return (Ctrl+Return) calls it; say so in `sendHint`. While nothing runs, those keys send with `onSend`.                                                                                                                                                         |
| `sendHint`           | `string`                                                                                                                                                             | What the send button does, where its name does not say it: a tooltip on the desktops.                                                                                                                                                                                                                                                                                                                                                 |
| `onStop`             | `() => void`                                                                                                                                                         | Stop the answer. Without it, the composer only waits while running.                                                                                                                                                                                                                                                                                                                                                                   |
| `sendWhileRunning`   | `boolean`                                                                                                                                                            | A message can be sent while the Agent answers (it waits its turn): the stop and send buttons show side by side.                                                                                                                                                                                                                                                                                                                       |
| `attachments`        | `readonly Attachment[]`                                                                                                                                              | Attachments of the message, shown above the text. No message goes while one uploads or has failed: a send during an upload says so until it is ready, and the user sends again.                                                                                                                                                                                                                                                       |
| `onRemoveAttachment` | `(id: string) => void`                                                                                                                                               | Adds a remove button to each attachment: the App drops it from `attachments`.                                                                                                                                                                                                                                                                                                                                                         |
| `onAttach`           | `() => void`                                                                                                                                                         | Adds an attach button: call `device.pickFiles` or `device.pickPhotos` of `@hatch/app/native` in it, before anything else.                                                                                                                                                                                                                                                                                                             |
| `onPasteFiles`       | `(pasted: PastedFiles) => void`                                                                                                                                      | Takes the files pasted into the field, on the web and the desktops: add them to `attachments`. Text still goes into the field. Without it a paste is text only.                                                                                                                                                                                                                                                                       |
| `tools`              | `JSX.Element`                                                                                                                                                        | Controls of the App's beside the text: a model picker, a mode. Small buttons and selects. They sit in a row under the text.                                                                                                                                                                                                                                                                                                           |
| `endTools`           | `JSX.Element`                                                                                                                                                        | Controls at the end of that row, beside the send button. On phones they follow `tools`.                                                                                                                                                                                                                                                                                                                                               |
| `mentions`           | `ComposerMentions`                                                                                                                                                   | Typing `@` offers these to mention.                                                                                                                                                                                                                                                                                                                                                                                                   |
| `disabled`           | `boolean`                                                                                                                                                            | Turns it off: it shows dimmed and takes no input.                                                                                                                                                                                                                                                                                                                                                                                     |
| `maxWidth`           | `number`                                                                                                                                                             | The widest it gets, in points.                                                                                                                                                                                                                                                                                                                                                                                                        |
| `autoFocus`          | `boolean`                                                                                                                                                            | The field takes the focus as it appears, for a page the user opened to write in. Not on touch, where the keyboard would cover the page.                                                                                                                                                                                                                                                                                               |
| `labels`             | `ComposerLabels`                                                                                                                                                     | The built-in button names, in the App's language.                                                                                                                                                                                                                                                                                                                                                                                     |

#### AttachmentStrip

The attachments of a message being written, as a row of chips that scrolls sideways: each with its icon, name, size or progress, and a remove button. A failed one says why in red, and comes into view.

| Prop                     | Type                       | Description                                        |
| ------------------------ | -------------------------- | -------------------------------------------------- |
| `attachments` (required) | `readonly Attachment[]`    | The files, in the order they were added.           |
| `onRemove`               | `(id: string) => void`     | Adds a remove button to each attachment.           |
| `removeLabel`            | `(name: string) => string` | The remove button's name; default "Remove {name}". |
| `disabled`               | `boolean`                  | The remove buttons take no presses.                |

#### AskCard

Questions an Agent asks in a conversation: each with options to pick, one or several, and an answer of the user's own. The answers go once every question has one; then the card shows them.

| Prop                   | Type                             | Description                                                                                                                                                                                                                                     |
| ---------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `title`                | `string`                         | A line above the questions: "The Agent has a question".                                                                                                                                                                                         |
| `questions` (required) | `readonly AskQuestion[]`         | The questions, each with its options; all show at once.                                                                                                                                                                                         |
| `answers`              | `readonly AskAnswer[]`           | The answers given: the card shows them and takes no more.                                                                                                                                                                                       |
| `draft`                | `AskDraft`                       | What the user has picked and written so far. Keep it in the App's data, with `onDraftChange`, where the card can be made again: a `ChatThread` remakes a row that scrolled far away. Without it the card keeps the draft itself while it shows. |
| `onDraftChange`        | `(draft: AskDraft) => void`      | The user picked an option or wrote: the whole new draft.                                                                                                                                                                                        |
| `onSubmit` (required)  | `(answers: AskAnswer[]) => void` | The user answered every question.                                                                                                                                                                                                               |
| `onSkip`               | `() => void`                     | Adds a skip button: the user declines to answer.                                                                                                                                                                                                |
| `submitting`           | `boolean`                        | The answers are being sent: the submit button is busy.                                                                                                                                                                                          |
| `disabled`             | `boolean`                        | Turns it off: it shows dimmed and takes no input.                                                                                                                                                                                               |
| `labels`               | `AskCardLabels`                  | The built-in button and field names, in the App's language.                                                                                                                                                                                     |

### Page patterns

#### ListDetailPage

A list of records and the detail of the chosen one: side by side in a wide pane, one after the other with a back button in a narrow one.

| Prop                      | Type                                                                                                                         | Description                                                                                                                                                                                                                                                                                                                     |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `title` (required)        | `string`                                                                                                                     | The title, in sentence case.                                                                                                                                                                                                                                                                                                    |
| `description`             | `string`                                                                                                                     | One sentence under the title or label.                                                                                                                                                                                                                                                                                          |
| `actions`                 | `JSX.Element`                                                                                                                | Buttons at the end of the title row, such as Add.                                                                                                                                                                                                                                                                               |
| `items` (required)        | `readonly T[]`                                                                                                               | The items.                                                                                                                                                                                                                                                                                                                      |
| `getKey` (required)       | `(item: T) => string`                                                                                                        | A stable id of an item.                                                                                                                                                                                                                                                                                                         |
| `group`                   | `(item: T) => string`                                                                                                        | The heading an item goes under in the list, such as its day (see `List`'s `group`).                                                                                                                                                                                                                                             |
| `renderItem` (required)   | `( item: T, ) => Omit<ListItemProps, 'onPress' \| 'selected' \| 'chevron'>`                                                  | How an item reads in the list.                                                                                                                                                                                                                                                                                                  |
| `detailTitle` (required)  | `(item: T) => string`                                                                                                        | The title of the detail of an item.                                                                                                                                                                                                                                                                                             |
| `renderDetail` (required) | `(item: () => T) => JSX.Element`                                                                                             | The detail of the selected item: the content of its page. Called once per selected item; `item()` follows the record when the App replaces it with a newer one of the same key, so input in the detail is kept.                                                                                                                 |
| `selectedKey`             | `string \| null`                                                                                                             | The selected item's id, when the App controls it.                                                                                                                                                                                                                                                                               |
| `onSelect`                | `(key: string \| null) => void`                                                                                              |                                                                                                                                                                                                                                                                                                                                 |
| `search`                  | `{ value: string; onChange: (value: string) => void; label?: string; placeholder?: string; matches?: (item: T) => boolean }` | A search field above the list. `label` names it for screen readers and is its placeholder unless `placeholder` is given (default "Search <title>", from the `search` label). Filtering is the App's: `items` that match, or all of them with `matches`.                                                                         |
| `empty`                   | `EmptyStateProps`                                                                                                            | What shows when there are no items.                                                                                                                                                                                                                                                                                             |
| `notice`                  | `{ title: string; description?: string; action?: Action }`                                                                   | A problem with the items shown, above them: "Couldn't refresh" with Try again while the list keeps its last items.                                                                                                                                                                                                              |
| `loading`                 | `boolean`                                                                                                                    |                                                                                                                                                                                                                                                                                                                                 |
| `onEndReached`            | `() => void`                                                                                                                 | The list came near its end: load the next page of items (see `List`'s `onEndReached`).                                                                                                                                                                                                                                          |
| `loadingMore`             | `boolean`                                                                                                                    | The next page is loading: a spinner after the rows, and `onEndReached` waits.                                                                                                                                                                                                                                                   |
| `detailScroll`            | `boolean`                                                                                                                    | `false`: the detail's page does not scroll and its content fills the pane (`Page`'s `scroll`), for a detail that scrolls a part of its own, such as a chat. Default `true`.                                                                                                                                                     |
| `start`                   | `{ title: string; open: boolean; onClose: () => void; render: () => JSX.Element }`                                           | A page for what is not in the list yet, such as a new record's form. Beside the list it shows whenever nothing is selected; in one column it covers the list while `open`, and the back button calls `onClose`. What is typed in it must live outside `render`, which runs again when the pane goes between one column and two. |
| `detailLoading`           | `boolean`                                                                                                                    | The selected item is still looked for, as for one a link names: the detail pane waits, in place of `start` or "Nothing selected".                                                                                                                                                                                               |

#### FormPage

A page that is one form: creating or editing one record.

| Prop                     | Type                                                          | Description                                                           |
| ------------------------ | ------------------------------------------------------------- | --------------------------------------------------------------------- |
| `title` (required)       | `string`                                                      | The title, in sentence case.                                          |
| `description`            | `string`                                                      | One sentence under the title or label.                                |
| `formId` (required)      | `string`                                                      | The form's id, which names its draft (see `Form`).                    |
| `onSubmit` (required)    | `(values: FormValues) => unknown`                             | Runs on submit with the fields' values, as `Form`'s `onSubmit`.       |
| `initialValues`          | `FormValues`                                                  | Values the fields start with, by `name`.                              |
| `validate`               | `(values: FormValues) => Record<string, string> \| undefined` | Extra checks on submit: an error message by field `name`, or nothing. |
| `submitLabel` (required) | `string`                                                      | The submit button's label: a verb for the result, "Add plant".        |
| `onCancel`               | `() => void`                                                  | A way out without saving.                                             |
| `children`               | `JSX.Element`                                                 | Named fields. Group long forms with `Section`s.                       |

#### SettingsPage

A page of preferences, grouped and narrow enough to scan.

| Prop               | Type          | Description                                                          |
| ------------------ | ------------- | -------------------------------------------------------------------- |
| `title` (required) | `string`      | The title, in sentence case.                                         |
| `description`      | `string`      | One sentence under the title or label.                               |
| `children`         | `JSX.Element` | `Section`s of `List`s whose rows carry `Switch`es, values and links. |

#### DashboardPage

An overview: key figures, then cards of detail.

| Prop               | Type                   | Description                                             |
| ------------------ | ---------------------- | ------------------------------------------------------- |
| `title` (required) | `string`               | The title, in sentence case.                            |
| `description`      | `string`               | One sentence under the title or label.                  |
| `actions`          | `JSX.Element`          |                                                         |
| `stats`            | `readonly StatProps[]` | Key figures in a row at the top: two to four read best. |
| `children`         | `JSX.Element`          | Cards below the figures, in columns.                    |
| `columns`          | `1 \| 2 \| 3`          | Columns of the cards in a wide pane; default 2.         |

### State and start-up

#### mount

Starts the App: renders `app` into the shell, follows the shell's theme, keeps the shell's title on the shown page's and hosts toasts. Call it once, in `app/main.tsx`. An App with translations (`nsh/i18n`) shows in the user's language also where the device's tag names a script the App's does not (`zh-Hans-CN` finds `zh-CN`), until the App sets one (`setLocale`). A host that shows one of the App's widgets starts the same bundle with `host.params.surface` set to `widget:<id>`: `mount` then renders that widget instead of `app`, never the App around it.

`mount(app: Component): () => void`

#### setLabels

Gives the library's own words in the App's language: `labels` is read each time one shows, so pass a function that reads the App's translations (`() => ({ cancel: t('common.cancel') })`). Labels it leaves out stay in English.

`setLabels(labels: () => LibraryLabels): void`

#### signal

A value that components follow: `const count = signal(0)`; read `count()`, write `count.set(1)` or `count.update((n) => n + 1)`.

#### memo

A value derived from signals, computed again when they change: `const total = memo(() => items().length)`.

#### effect

Runs after rendering and again when the signals it reads change; a returned function cleans up.

#### resource

Loads a value asynchronously: `const notes = resource(() => client.listNotes({}))`, or `resource(source, (value) => …)` to load again when the `source` accessor changes. Read `notes()` (undefined until loaded); `notes.loading()`, `notes.error()`, `notes.state()`, `notes.refetch()` and `notes.mutate(value)` control it.

#### If

Renders its children while `when` is truthy, else `else`.

| Prop              | Type                                                            | Description                                                                                                                         |
| ----------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `when` (required) | `T`                                                             | Shows the children while this is truthy.                                                                                            |
| `else`            | `JSX.Element`                                                   | Shown while `when` is falsy.                                                                                                        |
| `children`        | `JSX.Element \| ((value: () => NonNullable<T>) => JSX.Element)` | The content, or a function of an accessor of `when`'s value, written with that parameter: `{(user) => <Text>{user().name}</Text>}`. |

#### Each

Renders one row per item of `of`, kept by `key`.

| Prop                  | Type                                                  | Description                                                                                                 |
| --------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `of` (required)       | `readonly T[] \| null \| undefined`                   | The items.                                                                                                  |
| `key`                 | `'index' \| ((item: T, index: number) => unknown)`    | How rows are kept: by a key of each item (default: the item itself), or `"index"` to keep rows by position. |
| `children` (required) | `(item: () => T, index: () => number) => JSX.Element` | One row per item; `item()` and `index()` follow the row.                                                    |

#### createNavStack

The state of a `NavStack`: its routes, with `push`, `pop`, `popToRoot`, `replace` and `setRoutes`. Make it once, outside components, with the first route: `const nav = createNavStack<Route>([{ name: 'list' }])`.

`createNavStack(routes: R[]): NavStackState<R>`

#### onScreen

Whether the content that calls it is on screen: its `AppShell` section is the selected one and its page the top one of its `NavStack`. Call it while the component is made; read the function it returns (reactive) when the content does something only a person looking at it should cause, such as marking what it shows as read. A hidden section stays mounted and keeps running.

`onScreen(): () => boolean`

### Cards (`@hatch/ui/card`)

The cards notifications show, for an App to compose in TSX or to show from markup. The names are the card markup's tags: import them as one namespace, `import * as Card from '@hatch/ui/card'`, and write `<Card.Card>`, `<Card.Title>`. Props are the markup's attributes in camelCase (`then-status` is `thenStatus`).

#### The card

##### Card.Card

A card. Its questions (`Choice`, `Buttons`, `Input`) are one form whose answers reach `onSubmit`. A card written in TSX is drawn, not stored: to send or store a card, write it as markup.

| Prop          | Type                                               | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `onSubmit`    | `(answers: ReplyAnswers) => void \| Promise<void>` | Called with the answers when the card is submitted: its submit button, or the last row of `Buttons`. A returned promise shows the card busy until it settles; a rejection shows its message on the card. Without it the card's inputs are only shown, with their defaults.                                                                                                                                                                                                                                                                                                                                                                                                       |
| `onChange`    | `(answers: ReplyAnswers) => void`                  | Called with the answers as people change them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `draft`       | `ReplyAnswers \| null`                             | The answers a card shown again starts from, as `onChange` last gave them (a row of a list that scrolled away and back): its inputs show them, still editable, in place of the defaults. Read when the card is made.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `answers`     | `ReplyAnswers \| null`                             | An answer already given: the inputs show it read-only, and the status becomes the chosen option's `thenStatus`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `busy`        | `boolean`                                          | Shows the card busy, as while `onSubmit`'s promise runs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `submitLabel` | `string`                                           | The submit button's text when the card adds one; default "Submit".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `repeatable`  | `boolean`                                          | Keeps the card answerable after a submit, with its inputs reset. Without it a submitted card shows its answers read-only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `onLinkPress` | `(href: string) => void`                           | Opens a link of the card (`Link`, `Step href`, `Button href`). Without it the card opens links to other Apps (`hatch://app/<slug>#route`) and, outside the App, web, mail and phone links; others show as text.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `labels`      | `Partial<CardLabels>`                              | The card's own words, for a card shown in another language; a key left out keeps its English default. Text: `submit` (the submit button the card adds), `enterAnswer` (under a required text answer left blank), `chooseAnswer` (under a required choice left unanswered), `failed` (`onSubmit` failed without a message), `invalidCard` (over a card that cannot be shown). Functions returning text: `chooseExactly(count)` and `chooseBetween(min, max)` (under a multiple choice with too few or too many options), `maxCharacters(count)` (under a text answer too long), `pickExactly(count)` and `pickBetween(min, max)` (beside a multiple choice while it is answered). |
| `children`    | `JSX.Element`                                      | The card's content.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `icon`        | `CardIconName`                                     | Shown at the start of the card's head.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `status`      | `string`                                           | A short state shown as a pill, such as "CI failed".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `tone`        | `ContentTone`                                      | Tone of the status; default `neutral`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `flag`        | `string`                                           | An urgent marker beside the status, such as "Urgent".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

##### Card.CardMarkup

A card from markup, drawn as the Desk and the phone draw a notification card.

| Prop                | Type                                               | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `onSubmit`          | `(answers: ReplyAnswers) => void \| Promise<void>` | Called with the answers when the card is submitted: its submit button, or the last row of `Buttons`. A returned promise shows the card busy until it settles; a rejection shows its message on the card. Without it the card's inputs are only shown, with their defaults.                                                                                                                                                                                                                                                                                                                                                                                                       |
| `onChange`          | `(answers: ReplyAnswers) => void`                  | Called with the answers as people change them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `draft`             | `ReplyAnswers \| null`                             | The answers a card shown again starts from, as `onChange` last gave them (a row of a list that scrolled away and back): its inputs show them, still editable, in place of the defaults. Read when the card is made.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `answers`           | `ReplyAnswers \| null`                             | An answer already given: the inputs show it read-only, and the status becomes the chosen option's `thenStatus`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `busy`              | `boolean`                                          | Shows the card busy, as while `onSubmit`'s promise runs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `submitLabel`       | `string`                                           | The submit button's text when the card adds one; default "Submit".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `repeatable`        | `boolean`                                          | Keeps the card answerable after a submit, with its inputs reset. Without it a submitted card shows its answers read-only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `onLinkPress`       | `(href: string) => void`                           | Opens a link of the card (`Link`, `Step href`, `Button href`). Without it the card opens links to other Apps (`hatch://app/<slug>#route`) and, outside the App, web, mail and phone links; others show as text.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `labels`            | `Partial<CardLabels>`                              | The card's own words, for a card shown in another language; a key left out keeps its English default. Text: `submit` (the submit button the card adds), `enterAnswer` (under a required text answer left blank), `chooseAnswer` (under a required choice left unanswered), `failed` (`onSubmit` failed without a message), `invalidCard` (over a card that cannot be shown). Functions returning text: `chooseExactly(count)` and `chooseBetween(min, max)` (under a multiple choice with too few or too many options), `maxCharacters(count)` (under a text answer too long), `pickExactly(count)` and `pickBetween(min, max)` (beside a multiple choice while it is answered). |
| `source` (required) | `string`                                           | Card markup, as `hatch notification card catalog` lists it, such as an Agent or the App's backend wrote.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `onError`           | `(issues: ContentIssue[]) => void`                 | Called with the problems when the markup cannot be shown.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `fallback`          | `JSX.Element`                                      | Shown in place of an unusable card; default a short notice with the first problems.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

##### Card.CardTree

A card from its render tree.

| Prop              | Type                                               | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `onSubmit`        | `(answers: ReplyAnswers) => void \| Promise<void>` | Called with the answers when the card is submitted: its submit button, or the last row of `Buttons`. A returned promise shows the card busy until it settles; a rejection shows its message on the card. Without it the card's inputs are only shown, with their defaults.                                                                                                                                                                                                                                                                                                                                                                                                       |
| `onChange`        | `(answers: ReplyAnswers) => void`                  | Called with the answers as people change them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `draft`           | `ReplyAnswers \| null`                             | The answers a card shown again starts from, as `onChange` last gave them (a row of a list that scrolled away and back): its inputs show them, still editable, in place of the defaults. Read when the card is made.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `answers`         | `ReplyAnswers \| null`                             | An answer already given: the inputs show it read-only, and the status becomes the chosen option's `thenStatus`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `busy`            | `boolean`                                          | Shows the card busy, as while `onSubmit`'s promise runs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `submitLabel`     | `string`                                           | The submit button's text when the card adds one; default "Submit".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `repeatable`      | `boolean`                                          | Keeps the card answerable after a submit, with its inputs reset. Without it a submitted card shows its answers read-only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `onLinkPress`     | `(href: string) => void`                           | Opens a link of the card (`Link`, `Step href`, `Button href`). Without it the card opens links to other Apps (`hatch://app/<slug>#route`) and, outside the App, web, mail and phone links; others show as text.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `labels`          | `Partial<CardLabels>`                              | The card's own words, for a card shown in another language; a key left out keeps its English default. Text: `submit` (the submit button the card adds), `enterAnswer` (under a required text answer left blank), `chooseAnswer` (under a required choice left unanswered), `failed` (`onSubmit` failed without a message), `invalidCard` (over a card that cannot be shown). Functions returning text: `chooseExactly(count)` and `chooseBetween(min, max)` (under a multiple choice with too few or too many options), `maxCharacters(count)` (under a text answer too long), `pickExactly(count)` and `pickBetween(min, max)` (beside a multiple choice while it is answered). |
| `tree` (required) | `ContentNode`                                      | A card's render tree, such as a notification's stored content.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `onError`         | `(issues: ContentIssue[]) => void`                 | Called with the problems when the tree cannot be shown.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `fallback`        | `JSX.Element`                                      | Shown in place of an unusable card.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

##### Card.ContentTree

A notification's content from its stored tree: a card in its frame, or a Markdown document's blocks.

| Prop              | Type                                               | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `onSubmit`        | `(answers: ReplyAnswers) => void \| Promise<void>` | Called with the answers when the card is submitted: its submit button, or the last row of `Buttons`. A returned promise shows the card busy until it settles; a rejection shows its message on the card. Without it the card's inputs are only shown, with their defaults.                                                                                                                                                                                                                                                                                                                                                                                                       |
| `onChange`        | `(answers: ReplyAnswers) => void`                  | Called with the answers as people change them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `draft`           | `ReplyAnswers \| null`                             | The answers a card shown again starts from, as `onChange` last gave them (a row of a list that scrolled away and back): its inputs show them, still editable, in place of the defaults. Read when the card is made.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `answers`         | `ReplyAnswers \| null`                             | An answer already given: the inputs show it read-only, and the status becomes the chosen option's `thenStatus`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `busy`            | `boolean`                                          | Shows the card busy, as while `onSubmit`'s promise runs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `submitLabel`     | `string`                                           | The submit button's text when the card adds one; default "Submit".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `repeatable`      | `boolean`                                          | Keeps the card answerable after a submit, with its inputs reset. Without it a submitted card shows its answers read-only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `onLinkPress`     | `(href: string) => void`                           | Opens a link of the card (`Link`, `Step href`, `Button href`). Without it the card opens links to other Apps (`hatch://app/<slug>#route`) and, outside the App, web, mail and phone links; others show as text.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `labels`          | `Partial<CardLabels>`                              | The card's own words, for a card shown in another language; a key left out keeps its English default. Text: `submit` (the submit button the card adds), `enterAnswer` (under a required text answer left blank), `chooseAnswer` (under a required choice left unanswered), `failed` (`onSubmit` failed without a message), `invalidCard` (over a card that cannot be shown). Functions returning text: `chooseExactly(count)` and `chooseBetween(min, max)` (under a multiple choice with too few or too many options), `maxCharacters(count)` (under a text answer too long), `pickExactly(count)` and `pickBetween(min, max)` (beside a multiple choice while it is answered). |
| `tree` (required) | `ContentNode`                                      | A notification's stored render tree: a `Card`, or the `Document` a Markdown notification compiles into. Drawn as stored, without compiling it again: a component a newer platform added shows its children, as the Desk and the phone show it.                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `form`            | `ReplyForm \| null`                                | The notification's stored reply form, which the tree's inline inputs answer. Taken only when the tree has inputs: a form drawn below the content is a `ReplyCard`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `head`            | `CardHeadShown`                                    | The status and flag in the card's fixed places, in place of the card's own and an answer's `thenStatus`: the notification's (`answeredCardHead`), which keeps the sender's status once they edited the card after the answer.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `bare`            | `boolean`                                          | Without the card's frame: what shows it has one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

##### Card.ReplyCard

A notification's reply form as a card of questions: answered with the form's own rules (a hand-written form's fields are required unless they say not), its submit label, and its last row of buttons submitting.

| Prop              | Type                                               | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `onSubmit`        | `(answers: ReplyAnswers) => void \| Promise<void>` | Called with the answers when the card is submitted: its submit button, or the last row of `Buttons`. A returned promise shows the card busy until it settles; a rejection shows its message on the card. Without it the card's inputs are only shown, with their defaults.                                                                                                                                                                                                                                                                                                                                                                                                       |
| `onChange`        | `(answers: ReplyAnswers) => void`                  | Called with the answers as people change them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `draft`           | `ReplyAnswers \| null`                             | The answers a card shown again starts from, as `onChange` last gave them (a row of a list that scrolled away and back): its inputs show them, still editable, in place of the defaults. Read when the card is made.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `answers`         | `ReplyAnswers \| null`                             | An answer already given: the inputs show it read-only, and the status becomes the chosen option's `thenStatus`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `busy`            | `boolean`                                          | Shows the card busy, as while `onSubmit`'s promise runs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `submitLabel`     | `string`                                           | The submit button's text when the card adds one; default "Submit".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `repeatable`      | `boolean`                                          | Keeps the card answerable after a submit, with its inputs reset. Without it a submitted card shows its answers read-only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `onLinkPress`     | `(href: string) => void`                           | Opens a link of the card (`Link`, `Step href`, `Button href`). Without it the card opens links to other Apps (`hatch://app/<slug>#route`) and, outside the App, web, mail and phone links; others show as text.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `labels`          | `Partial<CardLabels>`                              | The card's own words, for a card shown in another language; a key left out keeps its English default. Text: `submit` (the submit button the card adds), `enterAnswer` (under a required text answer left blank), `chooseAnswer` (under a required choice left unanswered), `failed` (`onSubmit` failed without a message), `invalidCard` (over a card that cannot be shown). Functions returning text: `chooseExactly(count)` and `chooseBetween(min, max)` (under a multiple choice with too few or too many options), `maxCharacters(count)` (under a text answer too long), `pickExactly(count)` and `pickBetween(min, max)` (beside a multiple choice while it is answered). |
| `form` (required) | `ReplyForm`                                        | A notification's reply form: its questions, drawn below the content of a notification whose content does not hold them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `bare`            | `boolean`                                          | Without the card's frame: what shows it has one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

##### Card.compileCard

Compiles card markup or a tree as the platform does: the tree and its form, or the problems that make it unusable (`line:column` for markup, a path for a tree).

`Card.compileCard(source: string | ContentNode): { ok: true; content: ContentNode; reply: CompiledCard['reply'] } | { ok: false; issues: ContentIssue[] }`

#### Card layout

##### Card.Column

Children stacked vertically.

| Prop       | Type                                        | Description                            |
| ---------- | ------------------------------------------- | -------------------------------------- |
| `children` | `JSX.Element`                               | The content.                           |
| `gap`      | `Spacing`                                   | Space between children; default `sm`.  |
| `align`    | `'start' \| 'center' \| 'end' \| 'stretch'` | Cross-axis alignment; default stretch. |

##### Card.Row

Children side by side; a row of buttons stacks on a narrow card.

| Prop       | Type                                                      | Description                           |
| ---------- | --------------------------------------------------------- | ------------------------------------- |
| `children` | `JSX.Element`                                             | The content.                          |
| `gap`      | `Spacing`                                                 |                                       |
| `justify`  | `'start' \| 'center' \| 'end' \| 'between'`               | Main-axis distribution.               |
| `align`    | `'start' \| 'center' \| 'end' \| 'baseline' \| 'stretch'` | Cross-axis alignment; default center. |
| `wrap`     | `boolean`                                                 | Wraps children onto more lines.       |

##### Card.Grid

Equal columns; four become two on a narrow card.

| Prop       | Type          | Description              |
| ---------- | ------------- | ------------------------ |
| `children` | `JSX.Element` | The content.             |
| `columns`  | `2 \| 3 \| 4` | Columns, 2-4; default 2. |
| `gap`      | `Spacing`     |                          |

##### Card.Box

A group on a tinted surface.

| Prop       | Type                   | Description                           |
| ---------- | ---------------------- | ------------------------------------- |
| `children` | `JSX.Element`          | The content.                          |
| `surface`  | `'muted' \| 'outline'` | A muted fill (default) or an outline. |
| `padding`  | `'sm' \| 'md' \| 'lg'` | Inner spacing; default `md`.          |
| `tone`     | `ContentTone`          | Tints the surface.                    |

##### Card.Divider

A hairline between sections.

`Card.Divider(): JSX.Element`

##### Card.Spacer

Extra vertical space.

| Prop   | Type      | Description                   |
| ------ | --------- | ----------------------------- |
| `size` | `Spacing` | How much space; default `md`. |

##### Card.Collapse

Content hidden behind a toggle until opened.

| Prop                 | Type          | Description                                      |
| -------------------- | ------------- | ------------------------------------------------ |
| `children`           | `JSX.Element` | The content.                                     |
| `summary` (required) | `string`      | The toggle's label, such as "Show 12 log lines". |

#### Card text

##### Card.Title

A heading.

| Prop       | Type                           | Description                 |
| ---------- | ------------------------------ | --------------------------- |
| `children` | `JSX.Element`                  | The content.                |
| `size`     | `'sm' \| 'md' \| 'lg' \| 'xl'` | Heading size; default `md`. |
| `align`    | `'start' \| 'center' \| 'end'` |                             |
| `lines`    | `number`                       | Clamps to this many lines.  |

##### Card.Text

A paragraph. Large or bold text is a figure or a lead: full ink.

| Prop       | Type                              | Description                                            |
| ---------- | --------------------------------- | ------------------------------------------------------ |
| `children` | `JSX.Element`                     | The content.                                           |
| `size`     | `Spacing`                         | Text size, xs-xl; default `md`.                        |
| `weight`   | `'regular' \| 'medium' \| 'bold'` | Default `regular`.                                     |
| `tone`     | `'dimmed' \| ContentTone`         | Ink: dimmed, or a tone's colour; default the body ink. |
| `align`    | `'start' \| 'center' \| 'end'`    |                                                        |
| `mono`     | `boolean`                         | Monospaced, for identifiers.                           |
| `lines`    | `number`                          | Clamps to this many lines.                             |

##### Card.Caption

Small dimmed text, such as "Updated 10:52".

| Prop       | Type                           | Description          |
| ---------- | ------------------------------ | -------------------- |
| `children` | `JSX.Element`                  | The content.         |
| `tone`     | `'dimmed' \| ContentTone`      | Ink; default dimmed. |
| `align`    | `'start' \| 'center' \| 'end'` |                      |
| `lines`    | `number`                       |                      |

##### Card.Markdown

Markdown inside a card, read as the platform reads it.

| Prop       | Type     | Description                                                              |
| ---------- | -------- | ------------------------------------------------------------------------ |
| `children` | `string` | The Markdown: headings, emphasis, lists, quotes, code, links and tables. |

##### Card.Bold

Bold text inside a paragraph.

| Prop       | Type          | Description  |
| ---------- | ------------- | ------------ |
| `children` | `JSX.Element` | The content. |

##### Card.Italic

Italic text inside a paragraph.

| Prop       | Type          | Description  |
| ---------- | ------------- | ------------ |
| `children` | `JSX.Element` | The content. |

##### Card.Strike

Struck-through text inside a paragraph.

| Prop       | Type          | Description  |
| ---------- | ------------- | ------------ |
| `children` | `JSX.Element` | The content. |

##### Card.InlineCode

Inline code inside a paragraph.

| Prop       | Type     | Description  |
| ---------- | -------- | ------------ |
| `children` | `string` | The content. |

##### Card.Link

A link inside a paragraph; opened only when pressed. A link the card cannot open (see `onLinkPress`) shows as its text.

| Prop              | Type          | Description                              |
| ----------------- | ------------- | ---------------------------------------- |
| `children`        | `JSX.Element` | The content.                             |
| `href` (required) | `string`      | http(s), another app or a hatch:// page. |

##### Card.Time

A time inside a paragraph, in the reader's language and time zone.

| Prop                  | Type                             | Description                                                   |
| --------------------- | -------------------------------- | ------------------------------------------------------------- |
| `datetime` (required) | `string`                         | An ISO-8601 time.                                             |
| `format`              | `'datetime' \| 'date' \| 'time'` | What to show; default the time today, else the date and time. |

##### Card.LineBreak

A line break inside a paragraph.

`Card.LineBreak(): JSX.Element`

#### Card markers and data

##### Card.Badge

A small tinted label, among blocks or inside a paragraph.

| Prop       | Type          | Description            |
| ---------- | ------------- | ---------------------- |
| `children` | `string`      | The label.             |
| `tone`     | `ContentTone` | What its colour means. |

##### Card.Icon

An icon from the card's set, decorative: the text around it says what it means.

| Prop              | Type           | Description            |
| ----------------- | -------------- | ---------------------- |
| `name` (required) | `CardIconName` | One of the card icons. |
| `tone`            | `ContentTone`  | What its colour means. |

##### Card.Progress

A bar filled to `percent`.

| Prop                 | Type          | Description                          |
| -------------------- | ------------- | ------------------------------------ |
| `label`              | `string`      | What is measured.                    |
| `value`              | `string`      | The value as text, such as "3 / 14". |
| `percent` (required) | `number`      | 0-100.                               |
| `tone`               | `ContentTone` | What its colour means.               |

##### Card.Stat

One figure with its label, on a muted tile.

| Prop               | Type          | Description             |
| ------------------ | ------------- | ----------------------- |
| `value` (required) | `string`      | The figure.             |
| `label` (required) | `string`      | What it counts.         |
| `delta`            | `string`      | Change, such as "+62%". |
| `tone`             | `ContentTone` | Tone of the delta.      |

##### Card.Fields

Label and value pairs.

| Prop       | Type          | Description        |
| ---------- | ------------- | ------------------ |
| `children` | `JSX.Element` | The content.       |
| `mono`     | `boolean`     | Monospaced values. |

##### Card.Field

One label and its value, inside `Fields`.

| Prop               | Type          | Description       |
| ------------------ | ------------- | ----------------- |
| `children`         | `JSX.Element` | The value.        |
| `label` (required) | `string`      | The label.        |
| `mono`             | `boolean`     | Monospaced value. |

##### Card.Steps

A checklist of steps or checks.

| Prop       | Type          | Description                                       |
| ---------- | ------------- | ------------------------------------------------- |
| `children` | `JSX.Element` | The content.                                      |
| `mono`     | `boolean`     | Monospaced names in an outlined list, for checks. |

##### Card.Step

One step of `Steps`.

| Prop       | Type          | Description                                                |
| ---------- | ------------- | ---------------------------------------------------------- |
| `children` | `JSX.Element` | The step's name.                                           |
| `state`    | `StepState`   | Default `pending`.                                         |
| `detail`   | `string`      | Shown at the end, such as "2m 14s".                        |
| `at`       | `string`      | When it happened; shown as a time when there is no detail. |
| `href`     | `string`      | Opens the step, such as its log.                           |

##### Card.List

A bulleted, numbered or task list.

| Prop       | Type          | Description  |
| ---------- | ------------- | ------------ |
| `children` | `JSX.Element` | The content. |
| `ordered`  | `boolean`     | Numbered.    |

##### Card.Item

One item of `List`.

| Prop       | Type          | Description                                  |
| ---------- | ------------- | -------------------------------------------- |
| `children` | `JSX.Element` | The content.                                 |
| `checked`  | `boolean`     | A task item: true when done, false when not. |

##### Card.Table

Rows of cells; leading rows of header cells form the head.

| Prop       | Type          | Description  |
| ---------- | ------------- | ------------ |
| `children` | `JSX.Element` | The content. |

##### Card.Tr

A table row.

| Prop       | Type          | Description  |
| ---------- | ------------- | ------------ |
| `children` | `JSX.Element` | The content. |

##### Card.Th

A header cell.

| Prop       | Type                           | Description  |
| ---------- | ------------------------------ | ------------ |
| `children` | `JSX.Element`                  | The content. |
| `align`    | `'start' \| 'center' \| 'end'` |              |

##### Card.Td

A cell.

| Prop       | Type                           | Description  |
| ---------- | ------------------------------ | ------------ |
| `children` | `JSX.Element`                  | The content. |
| `align`    | `'start' \| 'center' \| 'end'` |              |

##### Card.Quote

Something someone said, such as a review comment.

| Prop       | Type          | Description                            |
| ---------- | ------------- | -------------------------------------- |
| `children` | `JSX.Element` | The content.                           |
| `author`   | `string`      | Who said it.                           |
| `location` | `string`      | Where, such as "idle-shutdown.ts:142". |

##### Card.Code

Preformatted text, such as a log excerpt or a diff; scrolls sideways.

| Prop       | Type               | Description                             |
| ---------- | ------------------ | --------------------------------------- |
| `children` | `string`           | The text, kept as written.              |
| `language` | `'text' \| 'diff'` | `diff` colours added and removed lines. |

##### Card.Trend

A small bar chart; bars over the threshold are highlighted.

| Prop                | Type       | Description                |
| ------------------- | ---------- | -------------------------- |
| `values` (required) | `number[]` | The numbers, oldest first. |
| `threshold`         | `number`   | Highlights bars above it.  |
| `unit`              | `string`   | Such as "¥" or "ms".       |
| `label`             | `string`   | What is charted.           |

##### Card.Callout

A highlighted note.

| Prop       | Type          | Description            |
| ---------- | ------------- | ---------------------- |
| `children` | `JSX.Element` | The content.           |
| `tone`     | `ContentTone` | What its colour means. |
| `title`    | `string`      | A bold first line.     |

#### Card questions

##### Card.Choice

A single or multiple choice question, its options as rows.

| Prop               | Type          | Description                               |
| ------------------ | ------------- | ----------------------------------------- |
| `children`         | `JSX.Element` | The options.                              |
| `id` (required)    | `string`      | The answer's key in `onSubmit`'s answers. |
| `label` (required) | `string`      | The question.                             |
| `description`      | `string`      | Help text.                                |
| `required`         | `boolean`     | Must be answered.                         |
| `multiple`         | `boolean`     | Several options may be chosen.            |
| `min`              | `number`      | With `multiple`: the fewest options.      |
| `max`              | `number`      | With `multiple`: the most options.        |

##### Card.Option

One option of a `Choice`.

| Prop            | Type          | Description                                                     |
| --------------- | ------------- | --------------------------------------------------------------- |
| `children`      | `string`      | The option's label.                                             |
| `id` (required) | `string`      | The answer's value.                                             |
| `note`          | `string`      | Shown beside it, such as "about 1 minute"; read with the label. |
| `badge`         | `string`      | A tag, such as "breaking"; read with the label.                 |
| `default`       | `boolean`     | Chosen to begin with.                                           |
| `thenStatus`    | `string`      | The card's status once this is chosen.                          |
| `thenTone`      | `ContentTone` | Tone of `thenStatus`.                                           |

##### Card.Buttons

A row of buttons answering one question: pressing one answers it. When the row is the card's last question, a press submits the card.

| Prop            | Type          | Description                               |
| --------------- | ------------- | ----------------------------------------- |
| `children`      | `JSX.Element` | The buttons.                              |
| `id` (required) | `string`      | The answer's key in `onSubmit`'s answers. |
| `label`         | `string`      | The question.                             |
| `description`   | `string`      | Help text.                                |

##### Card.Button

A button: with `id` inside `Buttons`, an answer; with `href`, a link; with `onPress`, an action of the App's.

| Prop          | Type          | Description                                                                        |
| ------------- | ------------- | ---------------------------------------------------------------------------------- |
| `children`    | `string`      | The button's text.                                                                 |
| `id`          | `string`      | Inside `Buttons`: the answer's value.                                              |
| `href`        | `string`      | Opens this link instead of answering.                                              |
| `primary`     | `boolean`     | The main action.                                                                   |
| `destructive` | `boolean`     | A destructive action.                                                              |
| `thenStatus`  | `string`      | The card's status once this is chosen.                                             |
| `thenTone`    | `ContentTone` | Tone of `thenStatus`.                                                              |
| `onPress`     | `() => void`  | An action of the App's own, not an answer (TSX only: card markup has no handlers). |

##### Card.Input

A text answer.

| Prop               | Type      | Description                               |
| ------------------ | --------- | ----------------------------------------- |
| `id` (required)    | `string`  | The answer's key in `onSubmit`'s answers. |
| `label` (required) | `string`  | The question.                             |
| `description`      | `string`  | Help text.                                |
| `placeholder`      | `string`  | An example of an answer.                  |
| `multiline`        | `boolean` | Several lines.                            |
| `maxLength`        | `number`  | The longest answer; default 1000.         |
| `required`         | `boolean` | Must be answered.                         |

##### Card.Submit

The card's submit button; the card adds one when it needs one and has none. Gone once the card shows an answer.

| Prop       | Type     | Description                                          |
| ---------- | -------- | ---------------------------------------------------- |
| `children` | `string` | The button's text; default the card's `submitLabel`. |

### Shared types

#### Action

An action shown as a button: in an empty state, a menu, a row.

| Field                | Type         | Description                                                       |
| -------------------- | ------------ | ----------------------------------------------------------------- |
| `label` (required)   | `string`     | What it is, in sentence case; screen readers read it as its name. |
| `onPress` (required) | `() => void` | Called when it is pressed.                                        |
| `icon`               | `IconData`   | An icon: one of the `Icon…` constants.                            |
| `disabled`           | `boolean`    | Turns it off: it shows dimmed and takes no input.                 |

#### AppSection

One top-level section of the App.

| Field                | Type                | Description                                                       |
| -------------------- | ------------------- | ----------------------------------------------------------------- |
| `id` (required)      | `string`            | Stable id: the value `onChange` reports.                          |
| `label` (required)   | `string`            | What it is, in sentence case; screen readers read it as its name. |
| `icon` (required)    | `IconData`          | Sections show an icon in every layout.                            |
| `badge`              | `string`            | A short count or word beside the label, such as unread items.     |
| `disabled`           | `boolean`           | Turns it off: it shows dimmed and takes no input.                 |
| `content` (required) | `() => JSX.Element` |                                                                   |

#### AppShortcuts

What the user keeps at hand from every section, such as pinned things.

| Field              | Type                     | Description                                                  |
| ------------------ | ------------------------ | ------------------------------------------------------------ |
| `title` (required) | `string`                 | The heading over them, and the name of their menu: "Pinned". |
| `icon` (required)  | `IconData`               | The icon of the menu's button.                               |
| `items` (required) | `readonly AppShortcut[]` | The items.                                                   |

#### AppShortcut

One of the `AppShell`'s shortcuts.

| Field                | Type                   | Description                                                                                              |
| -------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------- |
| `id` (required)      | `string`               |                                                                                                          |
| `label` (required)   | `string`               | What it is, in sentence case; screen readers read it as its name.                                        |
| `icon` (required)    | `IconTileIcon`         | The picture before the label: an image, else a monogram.                                                 |
| `onPress` (required) | `() => void`           | Called when it is pressed.                                                                               |
| `menu`               | `readonly MenuEntry[]` | The row's context menu in the sidebar: a right click (or Control-click), a held finger on touch screens. |

#### TabItem

One tab of `Tabs` or one section of `AppShell`.

| Field              | Type                | Description                                                                                                            |
| ------------------ | ------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `id` (required)    | `string`            | Stable id: the value `onChange` reports.                                                                               |
| `label` (required) | `string`            | What it is, in sentence case; screen readers read it as its name.                                                      |
| `icon`             | `IconData`          | An icon: one of the `Icon…` constants.                                                                                 |
| `badge`            | `string`            | A short count or word beside the label, such as unread items.                                                          |
| `disabled`         | `boolean`           | Turns it off: it shows dimmed and takes no input.                                                                      |
| `content`          | `() => JSX.Element` | What the tab shows. A visited tab stays mounted while hidden, so its scroll position and input survive switching back. |

#### SelectOption

One choice of a `Select` or `Combobox`.

| Field              | Type      | Description                                                       |
| ------------------ | --------- | ----------------------------------------------------------------- |
| `value` (required) | `string`  | The value, when the App controls it.                              |
| `label` (required) | `string`  | What it is, in sentence case; screen readers read it as its name. |
| `disabled`         | `boolean` | Turns it off: it shows dimmed and takes no input.                 |
| `group`            | `string`  | Options with the same group are listed under it.                  |

#### RadioOption

One option of a `RadioGroup`.

| Field              | Type      | Description                                                       |
| ------------------ | --------- | ----------------------------------------------------------------- |
| `value` (required) | `string`  | The value, when the App controls it.                              |
| `label` (required) | `string`  | What it is, in sentence case; screen readers read it as its name. |
| `description`      | `string`  | One sentence under the title or label.                            |
| `disabled`         | `boolean` | Turns it off: it shows dimmed and takes no input.                 |

#### MenuEntry

One entry of a `Menu`: an action or an option (`onSelect`), or a menu of its own (`items`). Or `'separator'`.

| Field         | Type                   | Description                                                                                                                                               |
| ------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `label`       | `string`               | What it is, in sentence case; screen readers read it as its name.                                                                                         |
| `onSelect`    | `() => void`           |                                                                                                                                                           |
| `icon`        | `IconData`             | An icon: one of the `Icon…` constants.                                                                                                                    |
| `destructive` | `boolean`              | Draws the item in red: for deleting and leaving.                                                                                                          |
| `disabled`    | `boolean`              | Turns it off: it shows dimmed and takes no input.                                                                                                         |
| `checked`     | `boolean`              | A check mark: the item is an option that is on.                                                                                                           |
| `note`        | `string`               | A word at the item's end, quieter than its label: "Default".                                                                                              |
| `items`       | `readonly MenuEntry[]` | In place of `onSelect`: the entries this one opens, beside it on the desktops, in place of the others on a phone. Its `note` can say which of them is on. |
| `heading`     | `string`               |                                                                                                                                                           |

#### MenuSearch

The search field of a `Menu` with many entries.

| Field                 | Type                      | Description                                                  |
| --------------------- | ------------------------- | ------------------------------------------------------------ |
| `label` (required)    | `string`                  | What it searches: "Search models".                           |
| `value` (required)    | `string`                  | What the user typed so far, which the App keeps.             |
| `onChange` (required) | `(value: string) => void` | The user typed, or the menu closed, which empties the field. |

#### ComposerMentions

What `@` offers in a `Composer`, and the mentions its text holds.

| Field                | Type                                                                                       | Description                                                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `options` (required) | `readonly MentionOption[]`                                                                 | What can be mentioned, in the order to show it. The list shows those whose name or detail holds what follows the `@`.                |
| `state`              | `'ready' \| 'loading' \| 'failed'`                                                         | The options are still loading, or could not be read: the list says so. A message waits while its mention is looked up and they load. |
| `value`              | `readonly ComposerMention[]`                                                               | The mentions of the text, when the App controls it (`value`).                                                                        |
| `onChange`           | `(mentions: ComposerMention[]) => void`                                                    | Called with the new value as the user changes it.                                                                                    |
| `onOpen`             | `() => void`                                                                               | The list opened: a time to read the options again.                                                                                   |
| `max`                | `number`                                                                                   | The most one message can mention: `@` offers nothing after that.                                                                     |
| `needsText`          | `boolean`                                                                                  | A message needs words besides its mentions, or an attachment, to be sent.                                                            |
| `labels`             | `{ list?: string; loading?: string; failed?: string; empty?: string; noMatches?: string }` | What the list is of and what it says, in the App's language.                                                                         |

#### MentionOption

Something a message can mention.

| Field             | Type     | Description                                                                 |
| ----------------- | -------- | --------------------------------------------------------------------------- |
| `id` (required)   | `string` | The App's id of it.                                                         |
| `name` (required) | `string` | What the message shows after the `@`.                                       |
| `detail`          | `string` | A short line under the name, which the search looks at too: a path, a role. |
| `src`             | `string` | Its picture; a monogram of the name without one.                            |

#### ComposerMention

A mention in a composer's text: `@` and the name, from `start` on.

| Field              | Type     | Description |
| ------------------ | -------- | ----------- |
| `id` (required)    | `string` |             |
| `name` (required)  | `string` |             |
| `start` (required) | `number` |             |

#### PastedFiles

Files pasted into a composer's field.

| Field                 | Type                                             | Description                                                                                                                           |
| --------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `files` (required)    | `File[]`                                         | Those that came with their bytes: a screenshot, an image copied from a page or an app.                                                |
| `uris` (required)     | `string[]`                                       | `file:` URLs of those copied in a file manager, folders among them; their bytes are read only where the host lets the App read files. |
| `tooLarge` (required) | `{ name: string; type: string; size: number }[]` | Those too large to read: name them to the user.                                                                                       |

#### DataTableColumn

| Field              | Type                                             | Description                                                     |
| ------------------ | ------------------------------------------------ | --------------------------------------------------------------- |
| `key` (required)   | `keyof T & string`                               | The row field the column shows.                                 |
| `title` (required) | `string`                                         | The title, in sentence case.                                    |
| `width`            | `keyof typeof COLUMN_WIDTH`                      | `xs` 72 to `xl` 320 points; default fits the content.           |
| `align`            | `'start' \| 'center' \| 'end'`                   | `end` for numbers and amounts.                                  |
| `sortable`         | `boolean`                                        | Lets the user sort by this column.                              |
| `format`           | `(value: T[keyof T & string], row: T) => string` | Turns a field into the text shown, such as a date or an amount. |
| `fixed`            | `boolean`                                        | Keeps the column in place while the others scroll sideways.     |

#### ToastOptions

| Field              | Type        | Description                                                     |
| ------------------ | ----------- | --------------------------------------------------------------- |
| `title` (required) | `string`    | A short sentence: what happened.                                |
| `description`      | `string`    | More detail, one sentence.                                      |
| `tone`             | `ToastTone` | What its colour means.                                          |
| `action`           | `Action`    | One action, such as Undo. Pressing it also dismisses the toast. |
| `duration`         | `number`    | Seconds the toast stays; default 5, 8 with an action.           |

#### IconTileIcon

An icon tile's picture: the image at `src`, else the first letter of `name` on a colour picked by `colorKey` (pass an id, so it stays when the name changes), as `Avatar` draws a tile.

| Field             | Type     | Description                                                            |
| ----------------- | -------- | ---------------------------------------------------------------------- |
| `name` (required) | `string` | The name whose first letter shows without an image.                    |
| `src`             | `string` | An image URL; the monogram shows while it loads and when it fails.     |
| `colorKey`        | `string` | Picks the monogram's colour: an id, so it stays when the name changes. |

#### LibraryLabels

The library's own words, by key, for `setLabels`: give any of them in the App's language; those left out stay in English (the word each one describes: Back, Cancel, Close, …). An App that means to give every one can check its object with `satisfies Required<LibraryLabels>`.

| Field                        | Type     | Description                                                                                                                                                                           |
| ---------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `back`                       | `string` | A pushed page's back button, where it shows no page title.                                                                                                                            |
| `cancel`                     | `string` | Leaves a sheet or a confirmation without acting.                                                                                                                                      |
| `close`                      | `string` | Closes a desktop dialog or sheet.                                                                                                                                                     |
| `resize`                     | `string` | A sheet's grabber, for screen readers.                                                                                                                                                |
| `search`                     | `string` | The search field of a long `Select` list, and the start of a `ListDetailPage` search field's default name ("Search <title>").                                                         |
| `clear`                      | `string` | Empties a `Select` or `DatePicker` that may be left empty ("Clear <field>").                                                                                                          |
| `ok`                         | `string` | Acknowledges an `AlertDialog.alert`.                                                                                                                                                  |
| `discard`                    | `string` | Leaves a form and drops what was typed.                                                                                                                                               |
| `loading`                    | `string` | A placeholder while content loads, for screen readers.                                                                                                                                |
| `sections`                   | `string` | The `AppShell`'s list of sections, for screen readers.                                                                                                                                |
| `showSidebar`                | `string` | Shows the `AppShell`'s sidebar.                                                                                                                                                       |
| `hideSidebar`                | `string` | Hides the `AppShell`'s sidebar.                                                                                                                                                       |
| `previousMonth`              | `string` | Turns a `DatePicker`'s calendar to the month before.                                                                                                                                  |
| `nextMonth`                  | `string` | Turns a `DatePicker`'s calendar to the month after.                                                                                                                                   |
| `time`                       | `string` | A `DatePicker`'s time field (`withTime`).                                                                                                                                             |
| `fieldTime`                  | `string` | That time field's name for screen readers, with `{field}` where the picker's own label goes ("{field} time"). Left out while `time` is given, it is the picker's label and that word. |
| `showValue`                  | `string` | Shows what a hidden `TextField` holds (`revealable`), with `{field}` where the field's own label goes ("Show {field}").                                                               |
| `hideValue`                  | `string` | Hides it again.                                                                                                                                                                       |
| `choose`                     | `string` | A `Select` with nothing chosen and no `placeholder`.                                                                                                                                  |
| `pickDate`                   | `string` | A `DatePicker` with no date and no `placeholder`.                                                                                                                                     |
| `empty`                      | `string` | A `List` or `DataTable` with no rows and no `empty`.                                                                                                                                  |
| `required`                   | `string` | A `Form` field marked `required` that was left empty.                                                                                                                                 |
| `submitFailed`               | `string` | A `Form` whose `onSubmit` failed without a message of its own.                                                                                                                        |
| `restored`                   | `string` | A `Form` that brought back what was typed before the App closed.                                                                                                                      |
| `nothingSelected`            | `string` | The detail pane of a `ListDetailPage` before anything is picked.                                                                                                                      |
| `nothingSelectedDescription` | `string` | What that pane says under it.                                                                                                                                                         |

### Icons

Pass an icon constant: `<Icon icon={IconLeaf} />`, `<Button icon={IconPlus} … />`. There are 197; a bundle keeps only those it imports.

- Actions: `IconPlus`, `IconMinus`, `IconX`, `IconCheck`, `IconPencil`, `IconTrash`, `IconCopy`, `IconClipboard`, `IconShare`, `IconDownload`, `IconUpload`, `IconSend`, `IconRefresh`, `IconRotate`, `IconSearch`, `IconFilter`, `IconAdjustmentsHorizontal`, `IconSortAscending`, `IconSortDescending`, `IconDots`, `IconDotsVertical`, `IconExternalLink`, `IconLink`, `IconPaperclip`, `IconPrinter`, `IconZoomIn`, `IconZoomOut`, `IconMaximize`, `IconMinimize`, `IconLogout`, `IconLogin`, `IconGripVertical`
- Navigation: `IconChevronLeft`, `IconChevronRight`, `IconChevronUp`, `IconChevronDown`, `IconSelector`, `IconArrowLeft`, `IconArrowRight`, `IconArrowUp`, `IconArrowDown`, `IconArrowUpRight`, `IconMenu2`, `IconHome`, `IconHome2`, `IconLayoutSidebar`, `IconLayoutGrid`, `IconList`, `IconTable`, `IconDashboard`, `IconTypography`, `IconSettings`
- Status: `IconCircleCheck`, `IconCircleX`, `IconAlertTriangle`, `IconAlertCircle`, `IconInfoCircle`, `IconHelpCircle`, `IconCirclePlus`, `IconSquareCheck`, `IconEye`, `IconEyeOff`, `IconLock`, `IconLockOpen`, `IconKey`, `IconShield`, `IconBell`, `IconFlag`, `IconPin`, `IconStar`, `IconHeart`, `IconBookmark`, `IconBolt`, `IconSparkles`, `IconCircle`, `IconLoader2`, `IconActivity`, `IconBug`
- Objects: `IconUser`, `IconUsers`, `IconUserPlus`, `IconCalendar`, `IconCalendarEvent`, `IconClock`, `IconAlarm`, `IconHourglass`, `IconHistory`, `IconMail`, `IconInbox`, `IconArchive`, `IconMessage`, `IconMessages`, `IconPhone`, `IconAt`, `IconHash`, `IconTag`, `IconFolder`, `IconFile`, `IconFileText`, `IconNotebook`, `IconNotes`, `IconBook`, `IconNews`, `IconRss`, `IconChecklist`, `IconListCheck`, `IconPhoto`, `IconCamera`, `IconMusic`, `IconVideo`, `IconMicrophone`, `IconVolume`, `IconPlayerPlay`, `IconPlayerPause`, `IconPlayerStop`, `IconRepeat`, `IconMap`, `IconMapPin`, `IconWorld`, `IconWifi`, `IconDeviceMobile`, `IconDeviceDesktop`, `IconApps`, `IconRocket`, `IconGitPullRequest`, `IconCode`, `IconTerminal`, `IconDatabase`, `IconServer`, `IconRobot`, `IconWand`, `IconBulb`, `IconPalette`, `IconBrush`, `IconTool`, `IconHammer`, `IconBox`, `IconPackage`, `IconStack2`, `IconLayersSubtract`, `IconQrcode`, `IconSpeakerphone`, `IconTicket`, `IconTarget`, `IconAward`, `IconTrophy`, `IconConfetti`, `IconGift`
- Money and shopping: `IconCurrencyDollar`, `IconCoin`, `IconCash`, `IconWallet`, `IconCreditCard`, `IconReceipt`, `IconPercentage`, `IconShoppingCart`, `IconBasket`, `IconBuildingStore`, `IconTruck`, `IconScale`
- Charts: `IconChartBar`, `IconChartLine`, `IconChartPie`, `IconTrendingUp`, `IconTrendingDown`
- Life and nature: `IconSun`, `IconMoon`, `IconCloud`, `IconCloudRain`, `IconSnowflake`, `IconTemperature`, `IconUmbrella`, `IconDroplet`, `IconFlame`, `IconPlant`, `IconLeaf`, `IconTree`, `IconMountain`, `IconBeach`, `IconCoffee`, `IconGlass`, `IconSalad`, `IconBread`, `IconCake`, `IconRun`, `IconBarbell`, `IconBed`, `IconHeartbeat`, `IconPill`, `IconPaw`, `IconDog`, `IconCat`, `IconCar`, `IconPlane`, `IconBriefcase`, `IconSchool`, `IconMoodSmile`

<!-- catalogue:end -->
