/** The Data Tables of an App: their rows, which can be added, changed and
 * deleted, and how the schema came to be. */
import { cleanup, effect, locale, signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Badge,
  Button,
  Card,
  DataTable,
  Each,
  EmptyState,
  Form,
  IconButton,
  IconChevronLeft,
  IconChevronRight,
  IconPlus,
  IconTable,
  If,
  Row,
  Section,
  Select,
  Skeleton,
  Stack,
  Text,
  TextArea,
  Toast,
} from '@hatch/ui';
import type { DataTableColumn } from '@hatch/ui';
import {
  cellText,
  dataTableRequests,
  parseRow,
  rowChange,
  rowText,
} from '../core/data-tables';
import type {
  DataField,
  DataPage,
  DataRow,
  DataTableName,
  RowProblem,
  SchemaChange,
} from '../core/data-tables';
import { UiError, mayBeDone } from '../core/errors';
import { errorText, exactTime, isCancelled } from './context';
import type { Ctx } from './ctx';
import { FormDialog } from './FormDialog';
import type { Hold } from './FormDialog';
import { createRead } from './read';
import { ReadBody } from './ReadPart';
import { ReadPage } from './ReadPage';

type Requests = ReturnType<typeof dataTableRequests>;

/** A page of a table: `before` are the pages the user came past. */
type Place = {
  table: string;
  cursor: string | null;
  before: readonly (string | null)[];
};

/** A row to change, or with no `id` one to add. */
type Opened = { table: string; id: string | null };

/** What the page's Refresh reads besides the tables: called while a part
 * shows, with how to read it again. */
type AlsoRead = (again: () => Promise<void>) => void;

export function DataTables(props: { ctx: Ctx; appId: string }) {
  const { ctx, appId } = props;
  const requests = dataTableRequests(ctx.instance, appId);
  const tables = createRead(ctx, requests.tables);
  const parts = new Set<() => Promise<void>>();
  const also: AlsoRead = (again) => {
    parts.add(again);
    cleanup(() => parts.delete(again));
  };
  const refresh = async () => {
    await Promise.all([
      tables.refresh(),
      ...[...parts].map((again) => again()),
    ]);
  };
  return (
    <ReadPage
      title={t('dataTables.title')}
      width="wide"
      read={{ ...tables, refresh }}
      failedTitle={t('dataTables.loadFailed')}
    >
      {(names) => (
        <If
          when={names().length > 0}
          else={
            <EmptyState
              icon={IconTable}
              title={t('dataTables.none')}
              description={t('dataTables.noneDescription')}
            />
          }
        >
          <Tables
            ctx={ctx}
            requests={requests}
            tables={names}
            also={also}
            onChanged={() => void tables.follow()}
          />
        </If>
      )}
    </ReadPage>
  );
}

function Tables(props: {
  ctx: Ctx;
  requests: Requests;
  tables: () => DataTableName[];
  also: AlsoRead;
  onChanged: () => void;
}) {
  const { ctx, requests } = props;
  const first = (table: string): Place => ({ table, cursor: null, before: [] });
  const place = signal(first(untracked(props.tables)[0].name));
  // A deployment can take the table away that shows.
  effect(() => {
    const names = props.tables();
    if (names.some(({ name }) => name === untracked(place).table)) return;
    if (names[0]) place.set(first(names[0].name));
  });
  /** Ends the read of a place the user left, which the next one waits for. */
  const reading: { stop: AbortController | null } = { stop: null };
  const failedAt = signal<Place | null>(null);
  const read = createRead(ctx, async (stop) => {
    const at = untracked(place);
    const controller = new AbortController();
    const end = () => controller.abort();
    reading.stop = controller;
    stop.addEventListener('abort', end);
    try {
      const [fields, page] = await Promise.all([
        requests.fields(at.table, controller.signal),
        requests.page(at.table, at.cursor, controller.signal),
      ]);
      return { at, fields, page };
    } catch (error) {
      failedAt.set(at);
      throw error;
    } finally {
      stop.removeEventListener('abort', end);
    }
  });
  props.also(read.refresh);
  let last = untracked(place);
  effect(() => {
    const now = place();
    if (now === last) return;
    last = now;
    reading.stop?.abort();
    untracked(() => void read.follow());
  });
  /** An answer about another table or page is none for this one. */
  const shown = () => {
    const value = read.value();
    return value?.at === place() ? value : null;
  };
  const failed = () => (failedAt() === place() ? read.failed() : null);
  const opened = signal<Opened | null>(null);
  /** The user changed the text of the row that is open. */
  const written = signal(false);
  ctx.holdsUnsaved(() => opened() !== null && written());
  const open = (id: string | null) => {
    written.set(false);
    opened.set({ table: untracked(place).table, id });
  };
  const changed = () => {
    void read.follow();
    props.onChanged();
  };
  const back = () => {
    const { table, before } = untracked(place);
    place.set({
      table,
      cursor: before.at(-1) ?? null,
      before: before.slice(0, -1),
    });
  };
  // Its last rows were deleted.
  effect(() => {
    const now = shown();
    if (now && now.at.before.length > 0 && now.page.rows.length === 0)
      untracked(back);
  });
  const forward = (next: string) => {
    const { table, cursor, before } = untracked(place);
    place.set({ table, cursor: next, before: [...before, cursor] });
  };
  const rowCount = (rows: number) =>
    t('dataTables.rows', {
      rows: new Intl.NumberFormat(locale()).format(rows),
    });
  return (
    <Stack gap="xl" align="stretch">
      <Stack gap="md" align="stretch">
        <Select
          label={t('web.ops.dataTable.table')}
          options={props.tables().map(({ name, rows }) => ({
            value: name,
            label: name,
            ...(rows > 0 ? { description: rowCount(rows) } : {}),
          }))}
          value={place().table}
          onChange={(table) => {
            if (table && table !== untracked(place).table)
              place.set(first(table));
          }}
          searchable={props.tables().length > 8}
        />
        <ReadBody
          read={{ ...read, value: shown, failed }}
          failedTitle={t('dataTables.rowsFailed')}
        >
          {(value) => (
            <>
              <Rows
                table={value().at.table}
                fields={value().fields}
                page={value().page}
                onRow={open}
              />
              <Row gap="sm" justify="between">
                <Button
                  label={t('web.ops.dataTable.addRow')}
                  icon={IconPlus}
                  onPress={() => open(null)}
                />
                <Row gap="xs">
                  <IconButton
                    icon={IconChevronLeft}
                    label={t('dataTables.previous')}
                    disabled={value().at.before.length === 0}
                    onPress={back}
                  />
                  <IconButton
                    icon={IconChevronRight}
                    label={t('dataTables.next')}
                    disabled={value().page.next === null}
                    onPress={() => {
                      const { next } = untracked(value).page;
                      if (next) forward(next);
                    }}
                  />
                </Row>
              </Row>
            </>
          )}
        </ReadBody>
      </Stack>
      <History ctx={ctx} requests={requests} also={props.also} />
      <FormDialog
        of={opened()}
        size="lg"
        title={({ table, id }) =>
          id === null
            ? t('web.ops.dataTable.addRowTitle', { table })
            : t('web.ops.dataTable.editRowTitle', { table })
        }
        description={({ id }) => id ?? t('dataTables.addHint')}
        onClose={() => opened.set(null)}
      >
        {(row, hold) => (
          <RowEditor
            requests={requests}
            of={row}
            hold={hold}
            onWritten={written.set}
            onClose={() => opened.set(null)}
            onChanged={changed}
          />
        )}
      </FormDialog>
    </Stack>
  );
}

function Rows(props: {
  table: string;
  fields: DataField[];
  page: DataPage;
  onRow: (id: string) => void;
}) {
  const columns = (): DataTableColumn<DataRow>[] =>
    ['id', ...props.fields.map(({ name }) => name), 'updatedAt'].map((key) => ({
      key,
      title: key,
      width: 'md',
      format: cellText,
    }));
  return (
    <DataTable
      label={props.table}
      columns={columns()}
      rows={props.page.rows}
      visibleRows={15}
      empty={t('web.ops.dataTable.noRows')}
      onRowPress={(row) => props.onRow(String(row.id))}
    />
  );
}

/** Reads the row whole, once: what the user writes is compared with what they
 * saw, and a row read again would take their text away. The table's fields
 * come with it: a deployment may have changed them since the page read them. */
export function RowEditor(props: {
  requests: Requests;
  of: Opened;
  hold: Hold;
  /** Deleting it is offered elsewhere. */
  plain?: boolean;
  onWritten: (written: boolean) => void;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { requests, of } = props;
  const state = signal<
    { row: DataRow | null; fields: DataField[] } | { error: unknown } | null
  >(null);
  const load = async () => {
    state.set(null);
    try {
      const [fields, row] = await Promise.all([
        requests.fields(of.table),
        of.id === null ? null : requests.row(of.table, of.id),
      ]);
      state.set({ row, fields });
    } catch (error) {
      if (!isCancelled(error)) state.set({ error });
    }
  };
  void load();
  return (
    <Each of={[state()]}>
      {(now) =>
        untracked(() => {
          const current = now();
          if (!current) return <Skeleton lines={5} />;
          if ('error' in current && isTooLarge(current.error))
            return (
              <EmptyState
                title={t('dataTables.rowTooLong')}
                description={t('dataTables.rowTooLongDescription')}
              />
            );
          if ('error' in current)
            return (
              <EmptyState
                title={
                  of.id === null
                    ? t('dataTables.loadFailed')
                    : t('dataTables.rowFailed')
                }
                description={errorText(current.error)}
                action={{
                  label: t('app.retry'),
                  onPress: () => void load(),
                }}
              />
            );
          if (of.id !== null && !current.row)
            return (
              <EmptyState
                title={t('dataTables.rowGone')}
                action={{
                  label: t('dataTables.close'),
                  onPress: () => {
                    props.onChanged();
                    props.onClose();
                  },
                }}
              />
            );
          return (
            <RowForm {...props} row={current.row} fields={current.fields} />
          );
        })
      }
    </Each>
  );
}

/** SQL can make a row longer than the instance answers with. */
const isTooLarge = (error: unknown) =>
  error instanceof UiError && error.code === 'too_large';

/** The row a change was for is not there. */
class RowGoneError extends Error {}

/** Why the table did not take a change. */
export function rowFailureText(
  error: unknown,
  what: 'insert' | 'patch' | 'delete',
) {
  if (error instanceof RowGoneError) return t('dataTables.rowGone');
  if (what === 'insert' && mayBeDone(error)) return t('dataTables.unsure');
  if (error instanceof UiError)
    switch (error.code) {
      case 'not_found':
        return t('dataTables.unavailable');
      case 'conflict':
        return what === 'delete'
          ? t('dataTables.inUse')
          : t('dataTables.conflict');
      case 'invalid':
        return t('dataTables.refused');
      case 'too_large':
        return t('dataTables.tooLong');
    }
  return errorText(error);
}

function problemText(problem: RowProblem): string {
  switch (problem.kind) {
    case 'json':
      return t('dataTables.notJson');
    case 'object':
      return t('dataTables.notObject');
    case 'unknown':
      return t('dataTables.unknownField', { field: problem.field });
    case 'system':
      return t('dataTables.systemField', { field: problem.field });
    case 'missing':
      return t('dataTables.missingField', { field: problem.field });
    case 'type':
      return t('dataTables.wrongType', {
        field: problem.field,
        type: problem.type,
      });
    case 'choice':
      return t('dataTables.wrongChoice', {
        field: problem.field,
        choices: problem.choices.join(', '),
      });
  }
}

function RowForm(props: {
  requests: Requests;
  of: Opened;
  /** `null`: a new one. */
  row: DataRow | null;
  fields: DataField[];
  hold: Hold;
  /** Deleting it is offered elsewhere. */
  plain?: boolean;
  onWritten: (written: boolean) => void;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { requests, of, row, fields } = props;
  const before = rowText(row);
  const text = signal(before);
  const parse = () => parseRow(untracked(text), fields, row === null);
  const working = signal(false);
  const work = async (
    what: 'insert' | 'patch' | 'delete',
    change: () => Promise<void>,
  ) => {
    props.hold(true);
    working.set(true);
    try {
      await change();
    } catch (error) {
      if (isCancelled(error)) throw error;
      throw new Error(rowFailureText(error, what));
    } finally {
      working.set(false);
      // Also after a failure: the row may be another one by now.
      props.onChanged();
    }
    props.onClose();
  };
  const save = async () => {
    const parsed = parse();
    if ('problem' in parsed) return;
    if (!row || of.id === null)
      return work('insert', async () => {
        await requests.insert(of.table, parsed.row);
        Toast.success(t('web.ops.dataTable.rowAdded'));
      });
    const { id } = of;
    const change = rowChange(row, parsed.row, fields);
    if (!change) return props.onClose();
    return work('patch', async () => {
      if (!(await requests.patch(of.table, id, change)))
        throw new RowGoneError();
      Toast.success(t('web.ops.dataTable.rowUpdated'));
    });
  };
  const remove = async (id: string) => {
    if (
      !(await AlertDialog.confirm({
        title: t('web.ops.dataTable.deleteRowTitle'),
        description: t('dataTables.deleteDescription', { id, table: of.table }),
        confirmLabel: t('web.common.delete'),
        destructive: true,
      }))
    )
      return;
    try {
      await work('delete', async () => {
        await requests.removeRow(of.table, id);
        Toast.success(t('web.ops.dataTable.rowDeleted'));
      });
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(
          t('web.ops.dataTable.deleteFailed'),
          error instanceof Error ? error.message : undefined,
        );
    }
  };
  const kinds = fields
    .map(({ name, kind, optional }) =>
      optional
        ? t('dataTables.optionalField', { name, kind })
        : t('dataTables.field', { name, kind }),
    )
    .join(' · ');
  return (
    <Form
      id="data-table-row"
      saveDraft={false}
      // The window closes with the answer, and what is typed until then with it.
      disabled={working()}
      validate={(): Record<string, string> => {
        const parsed = parse();
        return 'problem' in parsed ? { row: problemText(parsed.problem) } : {};
      }}
      onSubmit={save}
    >
      <TextArea
        name="row"
        kind="code"
        label={t('web.ops.dataTable.rowValue')}
        description={t('web.ops.dataTable.rowValueDescription')}
        rows={8}
        maxRows={20}
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- a dialog's first field
        autoFocus={of.id === null}
        value={text()}
        onChange={(now) => {
          text.set(now);
          props.onWritten(now !== before);
          props.hold(true);
        }}
      />
      <Text size="sm" tone="muted">
        {kinds}
      </Text>
      <Row
        gap="sm"
        justify={of.id === null || props.plain ? 'end' : 'between'}
        wrap
      >
        {of.id === null || props.plain ? null : (
          <Button
            label={t('web.common.delete')}
            kind="danger-tint"
            disabled={working()}
            onPress={() => void remove(of.id as string)}
          />
        )}
        <Row gap="sm">
          <Button
            label={t('web.common.cancel')}
            disabled={working()}
            onPress={props.onClose}
          />
          <Button
            type="submit"
            kind="primary"
            label={of.id === null ? t('web.common.add') : t('web.common.save')}
          />
        </Row>
      </Row>
    </Form>
  );
}

/** Read only when asked for: each change comes with its SQL. */
function History(props: { ctx: Ctx; requests: Requests; also: AlsoRead }) {
  const asked = signal(false);
  return (
    <Section
      title={t('dataTables.history')}
      description={t('dataTables.historyDescription')}
    >
      <If
        when={asked()}
        else={
          <Row>
            <Button
              label={t('dataTables.showHistory')}
              onPress={() => asked.set(true)}
            />
          </Row>
        }
      >
        <Changes {...props} />
      </If>
    </Section>
  );
}

function Changes(props: { ctx: Ctx; requests: Requests; also: AlsoRead }) {
  const { ctx, requests } = props;
  /** Every change read so far; one never changes, so they only add up. */
  const known = signal<ReadonlyMap<number, SchemaChange>>(new Map());
  /** Where the oldest page read ends; `undefined` before the first. */
  const older = signal<string | null | undefined>(undefined);
  const take = (items: SchemaChange[]) =>
    known.set(
      new Map([
        ...untracked(known),
        ...items.map((one) => [one.id, one] as const),
      ]),
    );
  const read = createRead(ctx, async (stop) => {
    const before = untracked(known);
    const again = untracked(older) !== undefined;
    let page = await requests.changes(null, stop);
    const items = [...page.items];
    // More may be new than one page has: on to those known already.
    while (again && page.next && !page.items.some(({ id }) => before.has(id))) {
      page = await requests.changes(page.next, stop);
      items.push(...page.items);
    }
    take(items);
    if (!again) older.set(page.next);
    return true;
  });
  props.also(read.refresh);
  const loading = signal(false);
  const more = async (cursor: string) => {
    if (untracked(loading)) return;
    loading.set(true);
    try {
      const { items, next } = await requests.changes(cursor);
      take(items);
      older.set(next);
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(t('dataTables.historyFailed'), errorText(error));
    } finally {
      loading.set(false);
    }
  };
  return (
    <ReadBody read={read} failedTitle={t('dataTables.historyFailed')}>
      {() => (
        <>
          <Each
            of={[...known().values()].sort((a, b) => b.id - a.id)}
            key={(change) => change.id}
          >
            {(change) => (
              <Card padding="md">
                <Stack gap="sm" align="stretch">
                  <Row gap="sm" wrap>
                    <Text weight="strong">
                      {t('dataTables.change', { id: String(change().id) })}
                    </Text>
                    <Text size="sm" tone="muted">
                      {change().appliedAt && exactTime(change().appliedAt)}
                    </Text>
                    <If when={change().destructive}>
                      <Badge
                        label={t('dataTables.destructive')}
                        tone="warning"
                      />
                    </If>
                  </Row>
                  <Text mono size="sm" selectable>
                    {change().sql || t('dataTables.unchanged')}
                  </Text>
                </Stack>
              </Card>
            )}
          </Each>
          <If when={older()}>
            {(cursor) => (
              <Row>
                <Button
                  label={t('dataTables.showOlder')}
                  disabled={loading()}
                  onPress={() => void more(cursor())}
                />
              </Row>
            )}
          </If>
        </>
      )}
    </ReadBody>
  );
}
