/** What an App keeps, as sections of its page: the rows of its Data Tables
 * and its keys. */
import { View, effect, signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Badge,
  Each,
  IconButton,
  IconChevronLeft,
  IconChevronRight,
  IconKey,
  IconPencil,
  IconPlus,
  IconTable,
  IconTrash,
  If,
  Select,
  Skeleton,
  Toast,
  IconChevronDown,
  IconChevronUp,
} from '@hatch/ui';
import { appPartRequests } from '../../../core/app-parts';
import { cellText, dataTableRequests } from '../../../core/data-tables';
import type { DataRow, SchemaChange } from '../../../core/data-tables';
import { KeyEditor, keyFailureText } from '../../app-keys';
import { errorText, isCancelled } from '../../context';
import { RowEditor, rowFailureText } from '../../DataTables';
import { FormDialog } from '../../FormDialog';
import { MoreButton, createPages } from '../../pages';
import { createRead } from '../../read';
import { SmallButton } from '../kit';
import { Code, PartHeading, Table, When, Words } from '../parts';
import type { SectionProps } from './shared';

/** A read that failed, with a way to try it again. */
export function Failure(props: {
  error: unknown;
  asked: boolean;
  retry: () => void;
  text?: string;
}) {
  return (
    <View class="flex-row items-center justify-between gap-3">
      <Words size="xs" tone="danger" alert>
        {props.text ?? errorText(props.error)}
      </Words>
      <SmallButton
        label={t('web.common.retry')}
        name={t('web.common.retry')}
        disabled={props.asked}
        onPress={props.retry}
      />
    </View>
  );
}

/** The catalogs' text about one thing, without what marks its parts. */
const plain = (text: string) => text.replaceAll(/<\/?\w+>/g, '');

/** A page of a table: `before` are the pages the user came past. */
type Place = {
  table: string;
  cursor: string | null;
  before: readonly (string | null)[];
};

export function DataTablesSection(props: SectionProps) {
  const { ctx, app } = props;
  const requests = dataTableRequests(ctx.instance, untracked(app).id);
  const tables = createRead(ctx, requests.tables);
  const changes = createRead(ctx, async (stop) => {
    const all: SchemaChange[] = [];
    let cursor: string | null = null;
    do {
      const page = await requests.changes(cursor, stop);
      all.push(...page.items);
      cursor = page.next;
    } while (cursor !== null);
    return all;
  });
  const place = signal<Place | null>(null);
  effect(() => {
    const names = tables.value();
    if (!names) return;
    const now = untracked(place);
    if (now && names.some(({ name }) => name === now.table)) return;
    place.set(
      names[0] ? { table: names[0].name, cursor: null, before: [] } : null,
    );
  });
  const rows = createRead(ctx, async (stop) => {
    const at = untracked(place);
    if (!at) return null;
    const [fields, page] = await Promise.all([
      requests.fields(at.table, stop),
      requests.page(at.table, at.cursor, stop),
    ]);
    return { at, fields, page };
  });
  effect(() => {
    if (place()) void untracked(rows.follow);
  });
  /** An answer about another place is none for this one. */
  const shown = () => {
    const value = rows.value();
    return value !== null && value.at === place() ? value : null;
  };
  const follow = () => {
    void tables.follow();
    void rows.follow();
  };
  props.managed.also(() => {
    follow();
    void changes.follow();
  });
  const unfolded = signal(false);
  const opened = signal<{ table: string; id: string | null } | null>(null);
  const written = signal(false);
  ctx.holdsUnsaved(() => opened() !== null && written());
  const open = (id: string | null) => {
    const at = untracked(place);
    if (!at) return;
    written.set(false);
    opened.set({ table: at.table, id });
  };
  const remove = async (id: string) => {
    const at = untracked(place);
    if (
      !at ||
      !(await AlertDialog.confirm({
        title: t('web.ops.dataTable.deleteRowTitle'),
        description: plain(
          t('web.ops.dataTable.deleteRowBody', { id, table: at.table }),
        ),
        confirmLabel: t('web.common.delete'),
        destructive: true,
      }))
    )
      return;
    try {
      await requests.removeRow(at.table, id);
      Toast.success(t('web.ops.dataTable.rowDeleted'));
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(
          t('web.ops.dataTable.deleteFailed'),
          rowFailureText(error, 'delete'),
        );
    } finally {
      follow();
    }
  };
  const columns = () => [
    ...[
      'id',
      ...(shown()?.fields ?? []).map(({ name }) => name),
      'updatedAt',
    ].map((key) => ({
      key,
      title: key,
      width: key === 'id' || key === 'updatedAt' ? 200 : undefined,
    })),
    { key: '', width: 64, end: true },
  ];
  return (
    <>
      <PartHeading
        icon={IconTable}
        title={t('web.ops.dataTable.title')}
        meta={
          <If when={app().dataTables.schema}>
            {(hash) => (
              <Words size="xs" tone="muted" mono>
                {hash().slice(0, 10)}
              </Words>
            )}
          </If>
        }
        action={
          <SmallButton
            icon={IconPlus}
            label={t('web.ops.dataTable.addRow')}
            name={t('web.ops.dataTable.addRow')}
            disabled={place() === null}
            onPress={() => open(null)}
          />
        }
      />
      <If when={tables.failed()}>
        {(error) => (
          <Failure
            error={error()}
            asked={tables.asked()}
            retry={() => void tables.refresh()}
          />
        )}
      </If>
      <If
        when={tables.value()}
        else={
          <If when={!tables.failed()}>
            <Skeleton lines={3} />
          </If>
        }
      >
        {(names) => (
          <If
            when={names().length > 0}
            else={
              <Words size="xs" tone="muted">
                {t('web.ops.dataTable.noSchema')}
              </Words>
            }
          >
            <View class="flex-row flex-wrap items-end gap-3">
              <View style={{ width: 260 }}>
                <Select
                  label={t('web.ops.dataTable.table')}
                  options={names().map(({ name, rows: many }) => ({
                    value: name,
                    label: `${name} (~${many})`,
                  }))}
                  value={place()?.table ?? null}
                  onChange={(table) => {
                    if (table && table !== untracked(place)?.table)
                      place.set({ table, cursor: null, before: [] });
                  }}
                />
              </View>
              <If when={changes.value()}>
                {(all) => (
                  <SmallButton
                    trailing={unfolded() ? IconChevronUp : IconChevronDown}
                    label={
                      all().length === 1
                        ? t('web.ops.dataTable.migrations.one', { count: 1 })
                        : t('web.ops.dataTable.migrations.other', {
                            count: all().length,
                          })
                    }
                    name={
                      all().length === 1
                        ? t('web.ops.dataTable.migrations.one', { count: 1 })
                        : t('web.ops.dataTable.migrations.other', {
                            count: all().length,
                          })
                    }
                    onPress={() => unfolded.set(!untracked(unfolded))}
                  />
                )}
              </If>
            </View>
            <If when={unfolded()}>
              <View class="gap-3">
                <Each of={changes.value() ?? []} key={(change) => change.id}>
                  {(change) => (
                    <View class="gap-1">
                      <View class="flex-row items-center gap-2.5">
                        <Words size="xs" strong>
                          {`#${change().id}`}
                        </Words>
                        <If when={change().destructive}>
                          <Badge
                            tone="warning"
                            label={t('web.ops.dataTable.destructive')}
                          />
                        </If>
                        <When at={change().appliedAt} />
                      </View>
                      <Code
                        text={
                          change().sql || t('web.ops.dataTable.schemaUnchanged')
                        }
                      />
                    </View>
                  )}
                </Each>
              </View>
            </If>
            <If when={rows.failed()}>
              {(error) => (
                <Failure
                  error={error()}
                  asked={rows.asked()}
                  retry={() => void rows.refresh()}
                />
              )}
            </If>
            <If
              when={shown()}
              else={
                <If when={!rows.failed()}>
                  <Skeleton lines={3} />
                </If>
              }
            >
              {(value) => (
                <>
                  <If
                    when={value().page.rows.length > 0}
                    else={
                      <Words size="xs" tone="muted">
                        {t('web.ops.dataTable.noRows')}
                      </Words>
                    }
                  >
                    {/* Made anew with the columns of the table that shows: a
                        deployment may change them. */}
                    <Each
                      of={[
                        {
                          table: value().at.table,
                          fields: value().fields.map(({ name }) => name),
                        },
                      ]}
                      key={(one) => JSON.stringify(one)}
                    >
                      {(one) => (
                        <Table<DataRow>
                          label={one().table}
                          headed
                          minWidth={Math.max(
                            700,
                            untracked(columns).length * 120,
                          )}
                          rows={value().page.rows}
                          rowKey={(row) => String(row.id)}
                          columns={untracked(columns)}
                          cell={(row, column) =>
                            column === '' ? (
                              <View class="flex-row gap-0.5">
                                <IconButton
                                  size="sm"
                                  icon={IconPencil}
                                  label={t('web.ops.dataTable.editRowLabel', {
                                    id: String(row().id),
                                  })}
                                  onPress={() =>
                                    open(String(untracked(row).id))
                                  }
                                />
                                <IconButton
                                  size="sm"
                                  icon={IconTrash}
                                  label={t('web.ops.dataTable.deleteRowLabel', {
                                    id: String(row().id),
                                  })}
                                  onPress={() =>
                                    void remove(String(untracked(row).id))
                                  }
                                />
                              </View>
                            ) : (
                              <Words size="xs" mono cut>
                                {cellText(row()[column])}
                              </Words>
                            )
                          }
                        />
                      )}
                    </Each>
                  </If>
                  <View class="flex-row justify-end">
                    <IconButton
                      size="sm"
                      kind="default"
                      icon={IconChevronLeft}
                      label={t('web.ops.dataTable.previousPage')}
                      disabled={value().at.before.length === 0}
                      onPress={() => {
                        const { table, before } = untracked(value).at;
                        place.set({
                          table,
                          cursor: before.at(-1) ?? null,
                          before: before.slice(0, -1),
                        });
                      }}
                    />
                    <IconButton
                      size="sm"
                      kind="default"
                      icon={IconChevronRight}
                      label={t('web.ops.dataTable.nextPage')}
                      disabled={value().page.next === null}
                      onPress={() => {
                        const { at, page } = untracked(value);
                        place.set({
                          table: at.table,
                          cursor: page.next,
                          before: [...at.before, at.cursor],
                        });
                      }}
                    />
                  </View>
                </>
              )}
            </If>
          </If>
        )}
      </If>
      <FormDialog
        of={opened()}
        size="lg"
        title={({ table, id }) =>
          id === null
            ? t('web.ops.dataTable.addRowTitle', { table })
            : t('web.ops.dataTable.editRowTitle', { table })
        }
        onClose={() => opened.set(null)}
      >
        {(row, hold) => (
          <RowEditor
            requests={requests}
            of={row}
            hold={hold}
            plain
            onWritten={written.set}
            onClose={() => opened.set(null)}
            onChanged={follow}
          />
        )}
      </FormDialog>
    </>
  );
}

export function KeysSection(props: SectionProps) {
  const { ctx, app } = props;
  const requests = appPartRequests(ctx.instance, untracked(app).id);
  const keys = createPages(ctx, requests.keys);
  const follow = () => void keys.read.follow();
  props.managed.also(follow);
  const opened = signal<{ key: string | null } | null>(null);
  const written = signal(false);
  ctx.holdsUnsaved(() => opened() !== null && written());
  const open = (key: string | null) => {
    written.set(false);
    opened.set({ key });
  };
  const remove = async (key: string) => {
    if (
      !(await AlertDialog.confirm({
        title: t('web.ops.kv.deleteTitle'),
        description: plain(t('web.ops.kv.deleteBody', { key })),
        confirmLabel: t('web.common.delete'),
        destructive: true,
      }))
    )
      return;
    try {
      await requests.removeKey(key);
      Toast.success(t('web.ops.kv.deleted'));
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(t('appKeys.deleteFailed'), keyFailureText(error));
    } finally {
      follow();
    }
  };
  return (
    <>
      <PartHeading
        icon={IconKey}
        title={t('web.ops.kv.title')}
        meta={
          <If when={app().parts.keys}>
            {(many) => (
              <Words size="xs" tone="muted">
                {`${many()}`}
              </Words>
            )}
          </If>
        }
        action={
          <SmallButton
            icon={IconPlus}
            label={t('web.ops.kv.addKey')}
            name={t('web.ops.kv.addKey')}
            onPress={() => open(null)}
          />
        }
      />
      <Words size="xs" tone="muted">
        {t('web.ops.kv.description')}
      </Words>
      <If when={keys.read.failed()}>
        {(error) => (
          <Failure
            error={error()}
            asked={keys.read.asked()}
            retry={() => void keys.read.refresh()}
          />
        )}
      </If>
      <If
        when={keys.read.value()}
        else={
          <If when={!keys.read.failed()}>
            <Skeleton lines={2} />
          </If>
        }
      >
        {(shown) => (
          <If
            when={shown().items.length > 0}
            else={
              <Words size="xs" tone="muted">
                {t('web.ops.kv.empty')}
              </Words>
            }
          >
            <Table
              label={t('web.ops.kv.title')}
              headed
              minWidth={600}
              rows={shown().items}
              rowKey={(entry) => entry.key}
              columns={[
                { key: 'key', title: t('web.ops.kv.key'), width: 220 },
                { key: 'value', title: t('web.ops.kv.value') },
                {
                  key: 'updated',
                  title: t('web.ops.kv.updatedColumn'),
                  width: 100,
                },
                { key: 'do', width: 64, end: true },
              ]}
              cell={(entry, column) =>
                column === 'key' ? (
                  <View class="min-w-0 flex-row items-center gap-1.5 self-stretch">
                    <Words mono cut>
                      {entry().key}
                    </Words>
                    <If when={entry().secret}>
                      <Badge
                        tone="warning"
                        label={t('web.ops.kv.secretBadge')}
                      />
                    </If>
                  </View>
                ) : column === 'value' ? (
                  <Words
                    mono={!entry().secret}
                    tone={entry().secret ? 'muted' : 'default'}
                    cut
                  >
                    {entry().value === null
                      ? '••••••••'
                      : (entry().value ?? '').slice(0, 400)}
                  </Words>
                ) : column === 'updated' ? (
                  <When at={entry().updatedAt} />
                ) : (
                  <View class="flex-row gap-0.5">
                    <IconButton
                      size="sm"
                      icon={IconPencil}
                      label={t('web.ops.kv.editLabel', { key: entry().key })}
                      onPress={() => open(untracked(entry).key)}
                    />
                    <IconButton
                      size="sm"
                      icon={IconTrash}
                      label={t('web.ops.kv.deleteLabel', { key: entry().key })}
                      onPress={() => void remove(untracked(entry).key)}
                    />
                  </View>
                )
              }
            />
            <MoreButton pages={keys} label={t('appKeys.more')} />
          </If>
        )}
      </If>
      <FormDialog
        of={opened()}
        title={({ key }) =>
          key === null
            ? t('web.ops.kv.addTitle')
            : t('web.ops.kv.editTitle', { key })
        }
        onClose={() => opened.set(null)}
      >
        {(of, hold) => (
          <KeyEditor
            requests={requests}
            of={of}
            hold={hold}
            plain
            onWritten={written.set}
            onClose={() => {
              // Not another one, opened since.
              if (untracked(opened) === of) opened.set(null);
            }}
            onChanged={follow}
          />
        )}
      </FormDialog>
    </>
  );
}
