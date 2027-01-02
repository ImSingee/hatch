import {
  Scroll,
  Text,
  View,
  computed,
  effect,
  platform,
  signal,
  untracked,
} from 'nsh';
import type { JSX } from 'nsh';
import { Each, If } from '../core/control';
import {
  PaneContext,
  SectionsContext,
  WIDE_MIN,
  byLook,
  currentPane,
  deskPhone,
  look,
  mobileLook,
  pageInsets,
} from '../core/env';
import { splitAtFold } from '../core/fold';
import {
  ListBodyContext,
  ListTopContext,
  PhonePageContext,
} from '../core/list-top';
import {
  GroundOffsetContext,
  PhoneGround,
  windowOffset,
} from '../layout/Ground';
import { SideStripContext } from '../navigation/side-strip';
import { SurfaceContext } from '../core/surface';
import { DetailThemeContext, ThemeScopeContext } from '../core/theme-scope';
import { ShellScopeContext, claimTitle } from '../core/shell';
import type { ShellScope } from '../core/shell';
import type { Action } from '../core/types';
import { EmptyState, Stat } from '../display/Display';
import type { EmptyStateProps, StatProps } from '../display/Display';
import { List, ListItem, loadFirstPage } from '../display/List';
import type { ListItemProps } from '../display/List';
import { BODY, HeadingText, TITLE } from '../display/Text';
import { Spinner } from '../display/Spinner';
import { Glyph } from '../icons/Icon';
import {
  IconAlertCircle,
  IconArrowLeft,
  IconChevronLeft,
  IconSearch,
} from '../icons/icons.gen';
import { Button, IconButton } from '../input/Button';
import { Form } from '../input/Form';
import type { FormValues } from '../input/Form';
import { TextField } from '../input/TextField';
import { Card } from '../layout/Card';
import { Page, SidebarToggleButton } from '../layout/Page';
import { Grid, Row } from '../layout/Stack';
import { BackScopeContext, closeOnBack } from '../navigation/back';
import { NavStack, createNavStack } from '../navigation/NavStack';
import {
  BesideListContext,
  BottomChromeContext,
  CoversBarContext,
  DetailOriginContext,
  PageNavContext,
  StackOriginContext,
  StillPagesContext,
  WayOutContext,
} from '../navigation/nav-context';
import { label } from '../core/labels';

/** Every prop of a list page's row, which it passes one by one: a new
 * `ListItem` prop must be passed there too. */
type RowProps = Omit<ListItemProps, 'onPress' | 'selected' | 'chevron'>;
const ROW_PROPS = [
  'title',
  'description',
  'wrap',
  'icon',
  'avatar',
  'value',
  'badge',
  'control',
  'disabled',
  'actions',
  'status',
  'swipeActions',
  'menu',
] as const satisfies readonly (keyof RowProps)[];
// Fails to type-check when `RowProps` has a key `ROW_PROPS` lacks.
const ROW_PROPS_COMPLETE: Exclude<
  keyof RowProps,
  (typeof ROW_PROPS)[number]
> extends never
  ? true
  : never = true;
void ROW_PROPS_COMPLETE;

export type ListDetailPageProps<T> = {
  title: string;
  description?: string;
  /** Buttons at the end of the title row, such as Add. */
  actions?: JSX.Element;
  items: readonly T[];
  /** A stable id of an item. */
  getKey: (item: T) => string;
  /** The heading an item goes under in the list, such as its day (see
   * `List`'s `group`). */
  group?: (item: T) => string;
  /** How an item reads in the list. */
  renderItem: (
    item: T,
  ) => Omit<ListItemProps, 'onPress' | 'selected' | 'chevron'>;
  /** The title of the detail of an item. */
  detailTitle: (item: T) => string;
  /** The detail of the selected item: the content of its page. Called once
   * per selected item; `item()` follows the record when the App replaces it
   * with a newer one of the same key, so input in the detail is kept. */
  renderDetail: (item: () => T) => JSX.Element;
  /** The selected item's id, when the App controls it. */
  selectedKey?: string | null;
  onSelect?: (key: string | null) => void;
  /** A search field above the list. `label` names it for screen readers
   * and is its placeholder unless `placeholder` is given (default "Search
   * <title>", from the `search` label). Filtering is the App's: `items` that
   * match, or all of them with `matches`. */
  search?: {
    value: string;
    onChange: (value: string) => void;
    /** The field's name for screen readers, and its placeholder unless
     * `placeholder` is given; default "Search <title>". */
    label?: string;
    placeholder?: string;
    /** Whether the list shows an item for `value`. The detail of an open
     * item stays when its row goes, which it does not when `items` leaves
     * the item out. */
    matches?: (item: T) => boolean;
  };
  /** What shows when there are no items. */
  empty?: EmptyStateProps;
  /** A problem with the items shown, above them: "Couldn't refresh" with
   * Try again while the list keeps its last items. */
  notice?: { title: string; description?: string; action?: Action };
  loading?: boolean;
  /** The list came near its end: load the next page of items (see
   * `List`'s `onEndReached`). */
  onEndReached?: () => void;
  /** The next page is loading: a spinner after the rows, and
   * `onEndReached` waits. */
  loadingMore?: boolean;
  /** `false`: the detail's page does not scroll and its content fills the
   * pane (`Page`'s `scroll`), for a detail that scrolls a part of its own,
   * such as a chat. Default `true`. */
  detailScroll?: boolean;
  /** A page for what is not in the list yet, such as a new record's form.
   * Beside the list it shows whenever nothing is selected; in one column it
   * covers the list while `open`, and the back button calls `onClose`. What
   * is typed in it must live outside `render`, which runs again when the
   * pane goes between one column and two. */
  start?: {
    title: string;
    open: boolean;
    onClose: () => void;
    render: () => JSX.Element;
  };
  /** The selected item is still looked for, as for one a link names: the
   * detail pane waits, in place of `start` or "Nothing selected". */
  detailLoading?: boolean;
};

/** A list page's two columns on a wide pane: on iOS and Android on the
 * page's ground, as their `Page`s are. */
const WIDE_FRAME = byLook({
  web: 'flex-1 flex-row',
  ios: 'flex-1 flex-row bg-background',
  android: 'flex-1 flex-row bg-background',
  macos: 'flex-1 flex-row',
  windows: 'flex-1 flex-row',
});
/** Over a fold, the narrowest side that still takes a list or a detail. */
const FOLD_SIDE_MIN = 260;

/** The Desk's phone app on an iPhone or iPad: an item's page slides over the
 * list, and a swipe from the left edge takes it away again. */
const SWIPED_BACK = deskPhone && platform.os === 'ios';

/** The list and the item's page of a `ListDetailPage` in one column, as the
 * pages of a stack of the system's. What is open stays the caller's: the
 * stack follows `open`, and tells `leave` of a page swiped away. */
function SwipedBack<T>(props: {
  open: () => boolean;
  item: () => T | null;
  /** The item was opened from another page, where Back leads: it shows at
   * once, and the list, which is not that page, stays out of sight. */
  still: () => boolean;
  /** That page is in another section, which the shell uncovers itself. */
  leadsOut: () => boolean;
  /** Draws that page under the item's, where nothing else shows it. */
  behind: () => (() => JSX.Element) | undefined;
  list: () => JSX.Element;
  page: (item: () => T | null) => JSX.Element;
  leave: () => void;
}): JSX.Element {
  const stack = createNavStack<'list' | 'item'>(
    untracked(props.open) ? ['list', 'item'] : ['list'],
  );
  // The item last shown: its page keeps it while it slides away.
  const held = signal<T | null>(untracked(props.item), { equals: false });
  let depth = untracked(stack.routes).length;
  effect(() => {
    const open = props.open();
    const item = props.item();
    const now = stack.routes().length;
    const swiped = depth > 1 && now === 1;
    depth = now;
    untracked(() => {
      if (open) held.set(item);
      if (open && swiped) props.leave();
      else if (open && now === 1) stack.push('item');
      else if (!open && now > 1) stack.pop();
    });
  });
  return (
    <StackOriginContext.Provider value={() => null}>
      <StillPagesContext.Provider
        value={{
          enters: props.still,
          stays: (route) => route === 'item' && props.leadsOut(),
        }}
      >
        <NavStack stack={stack}>
          {(route) =>
            route === 'item' ? (
              props.page(() => held())
            ) : (
              <View
                class="flex-1 self-stretch"
                accessibilityElementsHidden={props.still()}
              >
                <View
                  class={`flex-1 self-stretch ${props.still() ? 'opacity-0' : ''}`}
                >
                  {props.list()}
                </View>
                <If when={props.behind() !== undefined}>
                  <View
                    class="absolute inset-0"
                    style={{ pointerEvents: 'none' }}
                  >
                    {untracked(() => props.behind()?.())}
                  </View>
                </If>
              </View>
            )
          }
        </NavStack>
      </StillPagesContext.Provider>
    </StackOriginContext.Provider>
  );
}

/**
 * A list of records and the detail of the chosen one: side by side in a
 * wide pane, one after the other with a back button in a narrow one.
 */
export function ListDetailPage<T>(props: ListDetailPageProps<T>): JSX.Element {
  const own = signal<string | null>(null);
  const selectedKey = () =>
    props.selectedKey === undefined ? own() : props.selectedKey;
  const select = (key: string | null) => {
    own.set(key);
    props.onSelect?.(key);
  };
  const selected = () =>
    props.items.find((item) => props.getKey(item) === selectedKey()) ?? null;
  /** The items the list shows. */
  const rows = computed(() => {
    const matches = props.search?.matches;
    return matches ? props.items.filter(matches) : props.items;
  });
  const body = ListBodyContext();
  const pane = currentPane();
  const insets = pageInsets(pane);
  // Over a fold the list and the detail take a side each, however wide the
  // pane: the fold never runs through either.
  const folded = computed(() => {
    const fold = pane.fold();
    return fold ? splitAtFold(pane.width(), fold, 0, FOLD_SIDE_MIN) : null;
  });
  // Over a fold, two columns only on either side of it: one too near an
  // edge to leave each side room stacks them as on a phone.
  const wide = () =>
    pane.fold()
      ? folded() !== null && !body?.acrossFold
      : pane.width() >= WIDE_MIN;
  // The empty state replaces the list, which is then not there to ask for
  // the first page: the page asks instead.
  loadFirstPage({
    get items() {
      return props.empty === undefined ? undefined : props.items;
    },
    get loading() {
      return props.loading;
    },
    get loadingMore() {
      return props.loadingMore;
    },
    get onEndReached() {
      return props.onEndReached;
    },
  });
  const how = PhonePageContext();
  const nav = PageNavContext();
  const top = ListTopContext();
  const topShown = () => top?.shown() ?? false;
  // Wide, the list column draws the page title itself: it names the App's
  // title until an item's page (one level deeper) is shown beside it.
  const scope = ShellScopeContext();
  const column: ShellScope = {
    ...scope,
    depth: scope.depth + 1,
    active: () => scope.active() && wide(),
  };
  claimTitle(column, () => props.title);
  const cameFrom = DetailOriginContext();
  const origin = () => (selected() === null ? null : cameFrom());
  /** The sides of a phone's fold, where the list looks as the page it is
   * while the phone is closed. */
  const split = () => (deskPhone ? folded() : null);
  const strip = SideStripContext();
  // One column shows the item's page over the list: Android's back closes
  // it, as the arrow in its title row does. An item opened from another page
  // leads back there.
  const leaveDetail = () => {
    const from = untracked(origin);
    if (untracked(selected) === null) props.start?.onClose();
    else select(null);
    from?.back();
  };
  const covered = () => selected() !== null || props.start?.open === true;
  let swipedAside: (() => boolean) | undefined;
  const leadsOut = (): boolean => {
    const from = origin();
    return swipedAside?.() === true && from !== null && from.page === undefined;
  };
  swipedAside = WayOutContext()?.({
    leads: () => scope.active() && !wide() && leadsOut(),
    page: selectedKey,
    back: leaveDetail,
  });
  const chrome = BottomChromeContext();
  const coversBar = CoversBarContext();
  coversBar?.(() => scope.active() && !wide() && covered());
  const backScope = closeOnBack(
    () => scope.active() && (wide() ? origin() !== null : covered()),
    leaveDetail,
  );
  // Beside the list this page may not go back itself: what is inside the
  // detail then still tells the page around.
  const outerScope = BackScopeContext();
  const wideScope = {
    add(goesBack: () => boolean) {
      const removes = [backScope.add(goesBack), outerScope?.add(goesBack)];
      return () => {
        for (const remove of removes) remove?.();
      };
    },
  };
  const searchLabel = () =>
    props.search?.label ?? `${label('search')} ${props.title.toLowerCase()}`;

  // `If`, not ternaries: the App passes a new `search` object and a new
  // `items` array as they change, and a ternary would rebuild the search
  // field (losing what is typed) and the list (losing its scroll) each time.
  const list = (inColumn: boolean) => (
    <>
      {body?.top?.()}
      <If when={props.search !== undefined && !body?.noSearch?.()}>
        <TextField
          label={searchLabel()}
          labelHidden
          kind="search"
          icon={IconSearch}
          value={props.search?.value ?? ''}
          onChange={(value) => props.search?.onChange(value)}
          placeholder={props.search?.placeholder ?? searchLabel()}
        />
      </If>
      <If when={props.notice !== undefined}>
        <View
          class="flex-row flex-wrap items-center gap-x-3 gap-y-2 rounded-(--radius-md) bg-danger-tint px-3 py-2.5"
          role="alert"
        >
          <Glyph icon={IconAlertCircle} size="sm" color="danger-strong" />
          <View class="min-w-0 flex-1 basis-40 gap-0.5">
            <Text class={`${BODY.body} text-danger-tint-foreground`}>
              {props.notice?.title}
            </Text>
            <If when={props.notice?.description !== undefined}>
              <Text class={`${BODY.caption} text-danger-tint-foreground`}>
                {props.notice?.description}
              </Text>
            </If>
          </View>
          <If when={props.notice?.action !== undefined}>
            <Button
              label={props.notice?.action?.label ?? ''}
              icon={props.notice?.action?.icon}
              kind="subtle"
              size="sm"
              disabled={props.notice?.action?.disabled}
              onPress={() => props.notice?.action?.onPress()}
            />
          </If>
        </View>
      </If>
      <If
        when={
          !props.loading &&
          props.loadingMore !== true &&
          rows().length === 0 &&
          props.empty !== undefined
        }
        else={
          body?.rows && props.loading !== true ? (
            body.rows()
          ) : (
            <List
              items={rows()}
              getKey={props.getKey}
              group={props.group}
              loading={props.loading}
              onEndReached={props.onEndReached}
              loadingMore={props.loadingMore}
              renderItem={(item) => {
                // A row stays while its item changes (`getKey`): each prop
                // reads the item's latest row, which a spread would not.
                const row = computed(() => props.renderItem(item()));
                // A control stays the element it was first given while the
                // row keeps one: a new element for each change would replace
                // the mounted one, and a focused field and its typed text
                // with it. A control that follows its item reads live state
                // of its own. A row that gains or drops its control shows so.
                let kept: JSX.Element | undefined;
                const control = computed(() => {
                  const next = row().control;
                  kept =
                    next === undefined || next === null || next === false
                      ? undefined
                      : (kept ?? next);
                  return kept;
                });
                return (
                  <ListItem
                    title={row().title}
                    description={row().description}
                    icon={row().icon}
                    avatar={row().avatar}
                    value={row().value}
                    badge={row().badge}
                    control={control()}
                    disabled={row().disabled}
                    actions={row().actions}
                    status={row().status}
                    swipeActions={row().swipeActions}
                    menu={row().menu}
                    selected={
                      inColumn && selectedKey() === props.getKey(item())
                    }
                    onPress={() => select(props.getKey(item()))}
                  />
                );
              }}
            />
          )
        }
      >
        <EmptyState {...(props.empty as EmptyStateProps)} />
      </If>
    </>
  );

  const themeOf = DetailThemeContext();
  const ownTheme = ThemeScopeContext();
  const sections = SectionsContext();
  const alone = () => !wide() && sections() !== 'beside';
  // The selected item's page, built again only when the selection moves to
  // another item, not on every change the selection reads.
  const detail = (shown: () => T | null = selected) => (
    <Each
      of={shown() === null ? [] : [shown() as T]}
      key={(item) => props.getKey(item)}
    >
      {(item) => (
        <ThemeScopeContext.Provider
          value={() =>
            themeOf && alone() ? themeOf(props.getKey(item())) : ownTheme()
          }
        >
          <Page
            title={props.detailTitle(item())}
            actions={body?.itemActions?.(props.getKey(item()))}
            scroll={props.detailScroll ?? true}
          >
            {untracked(() => props.renderDetail(item))}
          </Page>
        </ThemeScopeContext.Provider>
      )}
    </Each>
  );

  const start = (shown: () => T | null = selected) => (
    <If when={shown() === null && props.start !== undefined}>
      <Page
        title={props.start?.title ?? ''}
        scroll={props.detailScroll ?? true}
      >
        {untracked(() => props.start?.render())}
      </Page>
    </If>
  );

  // Over a fold each side is a pane of its own, with no fold in it; side by
  // side without one, both follow the page's pane as before.
  const listPane = {
    width: () => folded()?.leading ?? pane.width(),
    fold: () => (folded() ? null : pane.fold()),
    corner: pane.corner,
    belowTop: pane.belowTop,
  };
  const detailPane = {
    width: () => folded()?.trailing ?? pane.width(),
    fold: () => (folded() ? null : pane.fold()),
    corner: () => null,
    belowTop: pane.belowTop,
  };

  /** One column: the list, under the item's page while one is open. */
  const listPage = () => (
    <Page
      title={props.title}
      description={props.description ?? body?.eyebrow?.()}
      actions={props.actions}
      onRefresh={body?.onRefresh}
    >
      {list(false)}
    </Page>
  );
  const itemPage = (shown?: () => T | null) => (
    <PageNavContext.Provider
      value={{
        canGoBack: () => true,
        back: leaveDetail,
        backLabel: () => origin()?.title ?? props.title,
      }}
    >
      <BackScopeContext.Provider value={backScope}>
        <BottomChromeContext.Provider value={() => (coversBar ? '' : chrome())}>
          <PhonePageContext.Provider
            value={{ ...how, iconActions: body?.itemActions !== undefined }}
          >
            {detail(shown)}
          </PhonePageContext.Provider>
          {start(shown)}
        </BottomChromeContext.Provider>
      </BackScopeContext.Provider>
    </PageNavContext.Provider>
  );

  // `If`, not a ternary: a ternary would rebuild the layout (and lose the
  // search text, focus and scroll) on every pane resize, `If` only when it
  // crosses between one column and two.
  return (
    <View class="flex-1 self-stretch">
      <If
        when={wide()}
        else={
          SWIPED_BACK ? (
            <SwipedBack
              open={covered}
              item={selected}
              still={() => cameFrom() !== null}
              leadsOut={leadsOut}
              behind={() => cameFrom()?.page}
              list={() => (
                <PageNavContext.Provider value={nav}>
                  {listPage()}
                </PageNavContext.Provider>
              )}
              page={itemPage}
              leave={leaveDetail}
            />
          ) : (
            <If when={covered()} else={listPage()}>
              {itemPage()}
            </If>
          )
        }
      >
        <ShellScopeContext.Provider value={column}>
          <View class={WIDE_FRAME}>
            {/* On a phone that folds, the list's ground ends on the fold. */}
            <If when={split() !== null}>
              <View
                class="absolute inset-y-0 left-0 border-r border-hairline"
                style={{
                  width: (split()?.leading ?? 0) + (split()?.gutter ?? 0) / 2,
                }}
              >
                <PhoneGround
                  offset={() => (strip?.on() ? windowOffset(0) : null)}
                />
              </View>
            </If>
            <View
              class={
                split()
                  ? ''
                  : `border-r border-hairline ${folded() ? '' : 'w-90'}`
              }
              style={folded() ? { width: folded()?.leading } : undefined}
            >
              <PaneContext.Provider value={listPane}>
                {/* Below the window controls, clear of what scrolls. */}
                <If
                  when={topShown()}
                  else={<View style={{ height: pane.corner()?.bottom ?? 0 }} />}
                >
                  {top?.content()}
                </If>
                <Scroll
                  class="flex-1"
                  // `top` covers the inset.
                  contentClass={
                    pane.corner() || topShown() ? '' : insets.topClass()
                  }
                  contentStyle={
                    pane.corner() || topShown() ? {} : insets.topStyle()
                  }
                  keyboardShouldPersistTaps="handled"
                >
                  <View class="gap-4 p-5">
                    <Row justify="between" align="start">
                      <SidebarToggleButton />
                      {nav?.canGoBack() ? (
                        <View class="-ml-2">
                          <IconButton
                            icon={
                              look === 'android' || look === 'windows'
                                ? IconArrowLeft
                                : IconChevronLeft
                            }
                            label={label('back')}
                            onPress={nav.back}
                          />
                        </View>
                      ) : null}
                      <View class={`flex-1 gap-1 ${split() ? '' : 'pt-1'}`}>
                        <If when={split() ? body?.eyebrow?.() : undefined}>
                          {(line) => (
                            <Text class="text-ios-footnote font-body text-muted-foreground">
                              {line()}
                            </Text>
                          )}
                        </If>
                        <HeadingText
                          level={1}
                          class={`${split() ? 'text-ios-large-title' : TITLE.section} text-foreground`}
                        >
                          {props.title}
                        </HeadingText>
                        {props.description ? (
                          <Text class={`${BODY.body} text-muted-foreground`}>
                            {props.description}
                          </Text>
                        ) : null}
                      </View>
                      {props.actions ?? null}
                    </Row>
                    <SurfaceContext.Provider
                      value={mobileLook ? 'background' : 'window'}
                    >
                      {list(true)}
                    </SurfaceContext.Provider>
                  </View>
                </Scroll>
              </PaneContext.Provider>
            </View>
            <View
              class="flex-1"
              style={folded() ? { marginLeft: folded()?.gutter } : undefined}
            >
              <PaneContext.Provider value={detailPane}>
                <GroundOffsetContext.Provider
                  value={() =>
                    (folded()?.leading ?? 360) + (folded()?.gutter ?? 0)
                  }
                >
                  <BesideListContext.Provider value>
                    <PageNavContext.Provider
                      value={{
                        ...nav,
                        canGoBack: () =>
                          origin() !== null || nav?.canGoBack() === true,
                        back: () =>
                          untracked(origin) ? leaveDetail() : nav?.back(),
                        backLabel: () => origin()?.title ?? nav?.backLabel?.(),
                      }}
                    >
                      <BackScopeContext.Provider value={wideScope}>
                        {detail()}
                      </BackScopeContext.Provider>
                    </PageNavContext.Provider>
                    <If
                      when={selected() === null && props.detailLoading === true}
                      else={
                        <If
                          when={
                            selected() === null && props.start === undefined
                          }
                          else={start()}
                        >
                          <View class="flex-1 items-center justify-center">
                            <EmptyState
                              title={label('nothingSelected')}
                              description={label('nothingSelectedDescription')}
                              compact
                            />
                          </View>
                        </If>
                      }
                    >
                      <View class="flex-1 items-center justify-center">
                        <Spinner size="lg" color="muted-foreground" />
                      </View>
                    </If>
                  </BesideListContext.Provider>
                </GroundOffsetContext.Provider>
              </PaneContext.Provider>
            </View>
          </View>
        </ShellScopeContext.Provider>
      </If>
    </View>
  );
}

export type FormPageProps = {
  title: string;
  description?: string;
  /** The form's id, which names its draft (see `Form`). */
  formId: string;
  /** Runs on submit with the fields' values, as `Form`'s `onSubmit`. */
  onSubmit: (values: FormValues) => unknown;
  /** Values the fields start with, by `name`. */
  initialValues?: FormValues;
  /** Extra checks on submit: an error message by field `name`, or nothing. */
  validate?: (values: FormValues) => Record<string, string> | undefined;
  /** The submit button's label: a verb for the result, "Add plant". */
  submitLabel: string;
  /** A way out without saving. */
  onCancel?: () => void;
  /** Named fields. Group long forms with `Section`s. */
  children?: JSX.Element;
};

/** A page that is one form: creating or editing one record. */
export function FormPage(props: FormPageProps): JSX.Element {
  return (
    <Page title={props.title} description={props.description} width="narrow">
      <Form
        id={props.formId}
        onSubmit={props.onSubmit}
        initialValues={props.initialValues}
        validate={props.validate}
      >
        <Card padding="lg" gap="lg">
          {props.children}
        </Card>
        <Row justify="end" gap="sm">
          {props.onCancel ? (
            <Button
              label={label('cancel')}
              kind="subtle"
              onPress={props.onCancel}
            />
          ) : null}
          <Button label={props.submitLabel} type="submit" />
        </Row>
      </Form>
    </Page>
  );
}

export type SettingsPageProps = {
  title: string;
  description?: string;
  /** `Section`s of `List`s whose rows carry `Switch`es, values and links. */
  children?: JSX.Element;
};

/** A page of preferences, grouped and narrow enough to scan. */
export function SettingsPage(props: SettingsPageProps): JSX.Element {
  return (
    <Page
      title={props.title}
      description={props.description}
      width="narrow"
      gap="2xl"
    >
      {props.children}
    </Page>
  );
}

export type DashboardPageProps = {
  title: string;
  description?: string;
  actions?: JSX.Element;
  /** Key figures in a row at the top: two to four read best. */
  stats?: readonly StatProps[];
  /** Cards below the figures, in columns. */
  children?: JSX.Element;
  /** Columns of the cards in a wide pane; default 2. */
  columns?: 1 | 2 | 3;
};

/** An overview: key figures, then cards of detail. */
export function DashboardPage(props: DashboardPageProps): JSX.Element {
  return (
    <Page
      title={props.title}
      description={props.description}
      actions={props.actions}
      width="wide"
    >
      {props.stats && props.stats.length > 0 ? (
        <Grid columns={4} compactColumns={2} gap="md">
          <Each of={props.stats}>{(stat) => <Stat {...stat()} />}</Each>
        </Grid>
      ) : null}
      <Grid columns={props.columns ?? 2}>{props.children}</Grid>
    </Page>
  );
}
