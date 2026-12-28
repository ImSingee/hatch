/** A list the instance answers in pages. */
import { cleanup, signal, untracked } from 'nsh';
import { Button, If, Row, Text } from '@hatch/ui';
import { isCancelled } from '../core/errors';
import type { Page } from '../core/app-parts';
import { errorText } from './context';
import type { Ctx } from './ctx';
import { createRead } from './read';
import type { Read } from './read';

/** How many rows one press adds at least, where there are as many: the
 * instance ends a page of large values after a few. */
const MORE = 20;

/** `first`: the first page, with what only that one has. */
type Shown<T, P> = { first: P; items: T[]; next: string | null };

export type Pages<T, P> = {
  read: Read<Shown<T, P>>;
  /** Shows more rows, without reading those that show again. */
  more: () => Promise<void>;
  loading: () => boolean;
  /** Why the last press added none. */
  failed: () => unknown;
};

/** Reading again reads as many rows as show, so that a change on any of them
 * is seen. `every`: also by itself, after so many milliseconds. */
export function createPages<T, P extends object = object>(
  ctx: Ctx,
  page: (cursor: string | null, signal: AbortSignal) => Promise<Page<T> & P>,
  { every }: { every?: number } = {},
): Pages<T, Page<T> & P> {
  type Rows = Shown<T, Page<T> & P>;
  const controller = new AbortController();
  cleanup(() => controller.abort());
  const loading = signal(false);
  const failed = signal<unknown>(null);
  /** How many rows showed at most: a page has fewer when its values grow. */
  let wanted = 0;
  let reading = 0;
  const upTo = async (
    count: number,
    { first, items, next }: Rows,
    stop: AbortSignal,
  ): Promise<Rows> => {
    while (next !== null && items.length < count) {
      const older: Page<T> = await page(next, stop);
      items = [...items, ...older.items];
      next = older.next;
    }
    return { first, items, next };
  };
  const read = createRead<Rows>(
    ctx,
    async (stop) => {
      reading++;
      try {
        const first = await page(null, stop);
        const { items, next } = first;
        const rows = await upTo(wanted, { first, items, next }, stop);
        wanted = Math.max(wanted, rows.items.length);
        return rows;
      } finally {
        reading--;
      }
    },
    every === undefined ? {} : { every: () => every },
  );
  return {
    read,
    loading,
    failed,
    async more() {
      const from = untracked(read.value);
      if (!from || untracked(loading)) return;
      loading.set(true);
      failed.set(null);
      try {
        const rows = await upTo(
          from.items.length + MORE,
          from,
          controller.signal,
        );
        wanted = Math.max(wanted, rows.items.length);
        // What was read again meanwhile, or is being read, is newer.
        if (reading > 0 || untracked(read.value) !== from) await read.follow();
        else read.put(rows);
      } catch (error) {
        if (!isCancelled(error)) failed.set(error);
      } finally {
        loading.set(false);
      }
    },
  };
}

export function MoreButton(props: {
  pages: Pick<Pages<unknown, unknown>, 'more' | 'loading' | 'failed'> & {
    read: { value: () => { next: string | null } | null };
  };
  label: string;
}) {
  const { pages } = props;
  return (
    <If when={pages.read.value()?.next != null}>
      <Row gap="sm" wrap>
        <Button
          label={props.label}
          disabled={pages.loading()}
          onPress={() => void pages.more()}
        />
        <If when={pages.failed() !== null}>
          <Text size="sm" tone="danger">
            {errorText(pages.failed())}
          </Text>
        </If>
      </Row>
    </If>
  );
}
