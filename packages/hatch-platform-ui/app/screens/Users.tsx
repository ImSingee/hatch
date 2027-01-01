/** Settings, Users: who has an account on the instance, and whether others can
 * make one. */
import { cleanup, effect, signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  IconTrash,
  List,
  ListItem,
  Section,
  Switch,
  Toast,
} from '@hatch/ui';
import { peopleRequests } from '../core/people';
import type { Person } from '../core/people';
import { dateText } from './context';
import type { Ctx } from './context';
import { DeskModeContext } from './desk-mode';
import { UsersCard } from './desk/StatusPages';
import { createIcons } from './icons';
import { OnDesk } from './OnDesk';
import { createRead } from './read';
import { ReadPage } from './ReadPage';
import { createRowWork } from './work';

const personLine = (person: Person) =>
  [
    person.name === person.email ? null : person.email,
    person.verified && t('users.verified'),
    person.joinedAt && t('users.joined', { date: dateText(person.joinedAt) }),
  ]
    .filter(Boolean)
    .join(' · ');

export function Users(props: { ctx: Ctx }) {
  const requests = peopleRequests(props.ctx.instance);
  const read = createRead(props.ctx, requests.read);
  const desk = DeskModeContext();
  const work = createRowWork();
  /** What the switch was put to, until the instance has it. */
  const opening = signal<boolean | null>(null);
  const pictures = createIcons({
    appIcon: (path) => props.ctx.instance.userPicture(path),
  });
  cleanup(pictures.dispose);
  effect(() => {
    const people = read.value()?.people ?? [];
    untracked(() =>
      pictures.read(people.map(({ picture }) => ({ iconPath: picture }))),
    );
  });
  const setOpen = async (open: boolean) => {
    opening.set(open);
    await work.run('', t('users.signUpFailed'), async () => {
      try {
        await requests.setOpen(open);
        const now = untracked(read.value);
        if (now) read.put({ ...now, open });
        if (desk())
          Toast.success(
            open
              ? t('web.settings.users.signupEnabled')
              : t('web.settings.users.signupDisabled'),
          );
      } finally {
        // One whose answer was lost may have opened it.
        await read.follow();
      }
    });
    opening.set(null);
  };
  const remove = async (person: Person) => {
    if (
      !(await AlertDialog.confirm({
        title: t('users.removeTitle', { name: person.name }),
        description: t('users.removeDescription'),
        confirmLabel: t('users.remove'),
        destructive: true,
      }))
    )
      return;
    await work.run(person.id, t('users.removeFailed'), async () => {
      // One that failed may have been removed elsewhere.
      await requests.remove(person.id).finally(read.follow);
      Toast.success(t('users.removed'));
    });
  };
  return (
    <ReadPage
      title={t('users.title')}
      description={t('users.description')}
      read={read}
      failedTitle={t('users.loadFailed')}
    >
      {(value) => (
        <OnDesk
          desk={() => (
            <UsersCard
              people={value}
              picture={(person) =>
                pictures.icons()[person.picture ?? ''] ?? null
              }
              open={opening() ?? value().open}
              busy={work.busy}
              onOpen={(open) => void setOpen(open)}
              onRemove={(person) => void remove(person)}
            />
          )}
          else={() => (
            <>
              <List>
                <ListItem
                  title={t('users.signUp')}
                  description={t('users.signUpDescription')}
                  wrap
                  control={
                    <Switch
                      label={t('users.signUp')}
                      labelHidden
                      checked={opening() ?? value().open}
                      disabled={work.busy('')}
                      onChange={(open) => void setOpen(open)}
                    />
                  }
                />
              </List>
              <Section title={t('users.accounts')}>
                <List
                  items={value().people}
                  getKey={(person) => person.id}
                  renderItem={(person) => (
                    <ListItem
                      avatar={{
                        name: person().name,
                        src:
                          pictures.icons()[person().picture ?? ''] ?? undefined,
                      }}
                      title={person().name}
                      description={personLine(person())}
                      wrap
                      badge={
                        person().id === value().ownId
                          ? { label: t('users.you') }
                          : undefined
                      }
                      disabled={work.busy(person().id)}
                      actions={
                        person().id === value().ownId
                          ? []
                          : [
                              {
                                icon: IconTrash,
                                label: t('users.removeOne', {
                                  email: person().email,
                                }),
                                onPress: () => void remove(person()),
                              },
                            ]
                      }
                    />
                  )}
                />
              </Section>
            </>
          )}
        />
      )}
    </ReadPage>
  );
}
