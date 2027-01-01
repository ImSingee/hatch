/**
 * What the instance says only once (a secret, a token): it stands in a dialog
 * over every page until the user is done with it, also when they left the
 * page that asked for it. A browser asks before it goes with it.
 */
import { cleanup, computed, effect, signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Button,
  Card,
  Dialog,
  Each,
  IconButton,
  IconCheck,
  IconCopy,
  If,
  Row,
  Stack,
  Text,
  Toast,
} from '@hatch/ui';
import { mayBeDone } from '../core/errors';
import type { Ctx } from './context';
import { DeskModeContext } from './desk-mode';

/** The texts are asked for as they show: the language may change. */
export type Once = {
  title: () => string;
  description: () => string;
  value: string;
  copy: () => string;
  copied: () => string;
  copyFailed: () => string;
  /** How to use it, under it. */
  more?: () => { label: string; text: string; code?: boolean }[];
  /** The same as a desk shows it. */
  desk?: { title: () => string; body: (ctx: Ctx) => JSX.Element };
};

/** The first one shows; the others wait for its Done. */
const waiting = signal<readonly (Once & { id: number })[]>([]);
let ids = 0;
const shown = () => waiting()[0] ?? null;
const done = () => waiting.set(untracked(waiting).slice(1));
/** Answers on their way. */
const asked = signal(0);

/** Shows what `ask` answers. A failure is the caller's. */
export async function showOnce(ask: () => Promise<Once>): Promise<void> {
  asked.set(untracked(asked) + 1);
  try {
    const one = await ask();
    ids += 1;
    waiting.set([...untracked(waiting), { ...one, id: ids }]);
  } finally {
    asked.set(untracked(asked) - 1);
  }
}

/** `run`, which replaces a secret: when no answer came it may have done so,
 * and that is said in place of a failure. Any other failure is the caller's. */
export async function unsure(
  run: Promise<void>,
  description: () => string,
): Promise<void> {
  try {
    await run;
  } catch (error) {
    if (!mayBeDone(error)) throw error;
    Toast.show({
      title: t('once.unsureTitle'),
      description: description(),
      tone: 'warning',
      duration: 12,
    });
  }
}

/** Copies the text that shows. Whether it was copied is said beside it (a
 * phone draws a toast under a dialog), until another text shows there. */
function copying(copy: Ctx['host']['copy'], text: () => string) {
  const copied = signal<boolean | null>(null);
  const shows = computed(text);
  effect(() => {
    shows();
    copied.set(null);
  });
  const press = () => {
    const value = untracked(shows);
    const say = (done: boolean) => {
      if (untracked(shows) === value) copied.set(done);
    };
    void copy?.(value).then(
      () => say(true),
      () => say(false),
    );
  };
  return { copied, press };
}

/** Mounted once, over the pages. */
export function ShownOnce(props: { ctx: Ctx }) {
  const { copy } = props.ctx.host;
  const { copied, press } = copying(copy, () => shown()?.value ?? '');
  const windows = DeskModeContext();
  const desk = () => (windows() ? shown()?.desk : undefined);
  const parts = () => {
    const one = shown();
    const look = desk();
    return one && look ? [{ id: one.id, look }] : [];
  };
  props.ctx.holdsUnsaved(() => asked() > 0 || shown() !== null);
  cleanup(() => waiting.set([]));
  return (
    <Dialog
      open={shown() !== null}
      onOpenChange={(open) => {
        if (!open) done();
      }}
      locked
      title={(desk() ?? shown())?.title() ?? ''}
      description={desk() ? undefined : shown()?.description()}
      actions={
        <>
          {copy && !desk() ? (
            <Button
              icon={copied() ? IconCheck : IconCopy}
              label={(copied() ? shown()?.copied() : shown()?.copy()) ?? ''}
              onPress={press}
            />
          ) : null}
          <Button kind="primary" label={t('once.done')} onPress={done} />
        </>
      }
    >
      <If
        when={desk()}
        else={
          <Stack gap="md" align="stretch">
            <Text mono selectable>
              {shown()?.value ?? ''}
            </Text>
            <If when={copied() === false}>
              <Text size="sm" tone="danger">
                {shown()?.copyFailed() ?? ''}
              </Text>
            </If>
            <Each of={shown()?.more?.() ?? []} key="index">
              {(part) => <UsePart part={part} copy={copy} />}
            </Each>
          </Stack>
        }
      >
        {/* Each has a body of its own, also when the next one follows. */}
        <Each of={parts()} key={({ id }) => id}>
          {(part) => untracked(part).look.body(props.ctx)}
        </Each>
      </If>
    </Dialog>
  );
}

/** One part of how to use it: a sentence, or something to copy. */
export function UsePart(props: {
  part: () => { label: string; text: string; code?: boolean };
  copy: Ctx['host']['copy'];
}) {
  const { part, copy } = props;
  const { copied, press } = copying(copy, () => part().text);
  return (
    <Stack gap="xs" align="stretch">
      <Row gap="sm" justify="between" align="center">
        <Text size="sm" tone="muted">
          {part().label}
        </Text>
        {part().code && copy ? (
          <IconButton
            icon={copied() ? IconCheck : IconCopy}
            label={
              copied()
                ? t('once.copiedPart', { name: part().label })
                : t('once.copyPart', { name: part().label })
            }
            onPress={press}
          />
        ) : null}
      </Row>
      <If when={part().code} else={<Text size="sm">{part().text}</Text>}>
        <Card padding="sm">
          <Text size="sm" mono selectable>
            {part().text}
          </Text>
        </Card>
      </If>
      <If when={copied() === false}>
        <Text size="sm" tone="danger">
          {t('once.copyFailed')}
        </Text>
      </If>
    </Stack>
  );
}
