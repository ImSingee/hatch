/** A list the instance answers in pages. */
import { signal, untracked } from 'nsh';
import { Button, If, Row } from '@hatch/ui';
import type { Page } from '../core/app-parts';
import type { Ctx } from './ctx';
import { createRead } from './read';
import type { Read } from './read';

/** `first`: the first page, with what only that one has. */
type Shown<T, P> = { first: P; items: T[]; next: string | null };

export type Pages<T, P> = {
  read: Read<Shown<T, P>>;
  /** Shows one page more; a failure is the read's. */
  more: () => Promise<void>;
  loading: () => boolean;
};

/** Reading again reads as many pages as show, so that a change on any of them
 * is seen. */
export function createPages<T, P extends object = object>(
  ctx: Ctx,
  page: (cursor: string | null, signal: AbortSignal) => Promise<Page<T> & P>,
): Pages<T, Page<T> & P> {
  let wanted = 1;
  const loading = signal(false);
  const read = createRead(ctx, async (stop) => {
    const first = await page(null, stop);
    let { items, next } = first;
    for (let count = 1; count < wanted && next !== null; count++) {
      const older = await page(next, stop);
      items = [...items, ...older.items];
      next = older.next;
    }
    return { first, items, next };
  });
  return {
    read,
    loading,
    async more() {
      if (untracked(loading)) return;
      loading.set(true);
      wanted++;
      await read.follow();
      loading.set(false);
    },
  };
}

export function MoreButton(props: {
  pages: Pick<Pages<unknown, unknown>, 'more' | 'loading'> & {
    read: { value: () => { next: string | null } | null };
  };
  label: string;
}) {
  const { pages } = props;
  return (
    <If when={pages.read.value()?.next != null}>
      <Row>
        <Button
          label={props.label}
          disabled={pages.loading()}
          onPress={() => void pages.more()}
        />
      </Row>
    </If>
  );
}
