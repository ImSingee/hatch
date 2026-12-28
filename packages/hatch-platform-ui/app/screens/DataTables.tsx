/** The Data Tables of an App: their rows, which can be added, changed and
 * deleted, and how the schema came to be. */
import { effect, locale, signal, untracked } from 'nsh';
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
import { UiError } from '../core/errors';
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
type Opened = { table: string; fields: DataField[]; id: string | null };

export function DataTables(props: { ctx: Ctx; appId: string; slug: string }) {
  const { ctx, appId } = untracked(() => ({ ...props }));
  const requests = dataTableRequests(ctx.instance, appId);
  ctx.showsAt(() => ({
    path: `/app/${encodeURIComponent(props.slug)}/manage#data-tables`,
    of: `data-tables:${appId}`,
  }));
  const tables = createRead(ctx, requests.tables);
  return (
    <ReadPage
      title={t('dataTables.title')}
      width="wide"
      read={tables}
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
  const open = (id: string | null) => {
    const now = untracked(shown);
    if (now) opened.set({ table: now.at.table, fields: now.fields, id });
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
          label={t('dataTables.table')}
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
                  label={t('dataTables.addRow')}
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
      <History ctx={ctx} requests={requests} />
      <FormDialog
        of={opened()}
        size="lg"
        title={({ table, id }) =>
          id === null
            ? t('dataTables.addTitle', { table })
            : t('dataTables.editTitle', { table })
        }
        description={({ id }) => id ?? t('dataTables.addHint')}
        onClose={() => opened.set(null)}
      >
        {(row, hold) => (
          <RowEditor
            requests={requests}
            of={row}
            hold={hold}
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
      empty={t('dataTables.noRows')}
      onRowPress={(row) => props.onRow(String(row.id))}
    />
  );
}

/** Reads the row whole, once: what the user writes is compared with what they
 * saw, and a row read again would take their text away. */
function RowEditor(props: {
  requests: Requests;
  of: Opened;
  hold: Hold;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { requests, of } = props;
  const state = signal<{ row: DataRow | null } | { error: unknown } | null>(
    null,
  );
  const load = async (id: string) => {
    state.set(null);
    try {
      state.set({ row: await requests.row(of.table, id) });
    } catch (error) {
      if (!isCancelled(error)) state.set({ error });
    }
  };
  if (of.id !== null) void load(of.id);
  else state.set({ row: null });
  return (
    <Each of={[state()]}>
      {(now) =>
        untracked(() => {
          const current = now();
          if (!current) return <Skeleton lines={5} />;
          if ('error' in current)
            return (
              <EmptyState
                title={t('dataTables.rowFailed')}
                description={errorText(current.error)}
                action={{
                  label: t('app.retry'),
                  onPress: () => void load(of.id as string),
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
          return <RowForm {...props} row={current.row} />;
        })
      }
    </Each>
  );
}

/** Why the table did not take a change. */
function failureText(error: unknown): string {
  if (error instanceof UiError) {
    if (error.code === 'not_found') return t('dataTables.rowGone');
    if (error.code === 'conflict') return t('dataTables.conflict');
    if (error.status === 400) return t('dataTables.refused');
    if (error.status === 413) return t('dataTables.tooLong');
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
  hold: Hold;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { requests, of, row } = props;
  const text = signal(rowText(row));
  const parse = () => parseRow(untracked(text), of.fields, row === null);
  const working = signal(false);
  const work = async (change: () => Promise<void>) => {
    props.hold(true);
    working.set(true);
    try {
      await change();
    } catch (error) {
      if (isCancelled(error)) throw error;
      throw new Error(failureText(error));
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
      return work(async () => {
        await requests.insert(of.table, parsed.row);
        Toast.success(t('dataTables.added'));
      });
    const { id } = of;
    const change = rowChange(row, parsed.row);
    if (!change) return props.onClose();
    return work(async () => {
      if (!(await requests.patch(of.table, id, change)))
        throw new UiError('not_found', 'The row is gone.');
      Toast.success(t('dataTables.saved'));
    });
  };
  const remove = async (id: string) => {
    if (
      !(await AlertDialog.confirm({
        title: t('dataTables.deleteTitle'),
        description: t('dataTables.deleteDescription', { id, table: of.table }),
        confirmLabel: t('dataTables.delete'),
        destructive: true,
      }))
    )
      return;
    try {
      await work(async () => {
        await requests.removeRow(of.table, id);
        Toast.success(t('dataTables.deleted'));
      });
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(
          t('dataTables.deleteFailed'),
          error instanceof Error ? error.message : undefined,
        );
    }
  };
  const kinds = of.fields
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
      validate={(): Record<string, string> => {
        const parsed = parse();
        return 'problem' in parsed ? { row: problemText(parsed.problem) } : {};
      }}
      onSubmit={save}
    >
      <TextArea
        name="row"
        kind="code"
        label={t('dataTables.row')}
        description={t('dataTables.rowHint')}
        rows={8}
        maxRows={20}
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- a dialog's first field
        autoFocus={of.id === null}
        value={text()}
        onChange={(now) => {
          text.set(now);
          props.hold(true);
        }}
      />
      <Text size="sm" tone="muted">
        {kinds}
      </Text>
      <Row gap="sm" justify={of.id === null ? 'end' : 'between'} wrap>
        {of.id === null ? null : (
          <Button
            label={t('dataTables.delete')}
            kind="danger-tint"
            disabled={working()}
            onPress={() => void remove(of.id as string)}
          />
        )}
        <Row gap="sm">
          <Button
            label={t('dataTables.cancel')}
            disabled={working()}
            onPress={props.onClose}
          />
          <Button
            type="submit"
            kind="primary"
            label={of.id === null ? t('dataTables.add') : t('dataTables.save')}
          />
        </Row>
      </Row>
    </Form>
  );
}

/** Read only when asked for: each change comes with its SQL. */
function History(props: { ctx: Ctx; requests: Requests }) {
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

function Changes(props: { ctx: Ctx; requests: Requests }) {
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
    const { items, next } = await requests.changes(null, stop);
    take(items);
    if (untracked(older) === undefined) older.set(next);
    return true;
  });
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
