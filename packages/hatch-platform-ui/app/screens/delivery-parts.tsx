/** What the sections of the notification settings share: how a change is made,
 * and how a route's source and target are named and chosen. */
import { signal, untracked } from 'nsh';
import type { Signal } from 'nsh';
import { t } from 'nsh/i18n';
import { Select, Stack, Toast } from '@hatch/ui';
import type { SelectOption } from '@hatch/ui';
import { mayBeDone } from '../core/errors';
import { kindsFrom } from '../core/notification-settings';
import type {
  Delivery,
  DeliveryRequests,
  Destination,
  Kind,
  Match,
  Route,
} from '../core/notification-settings';
import { Choice } from './desk/Choice';
import { DeskModeContext } from './desk-mode';
import { errorText } from './context';
import type { Ctx } from './context';
import type { Read } from './read';
import type { RowWork } from './work';

export type DeliveryControl = {
  ctx: Ctx;
  requests: DeliveryRequests;
  work: RowWork;
  /** Changes what a row stands for. The page then shows what the instance
   * has, after a failure too. */
  change: (
    id: string,
    failedTitle: string,
    run: () => Promise<void>,
    done?: string,
  ) => Promise<void>;
  /** The same for a row's switch, which shows as set meanwhile. */
  turn: (
    list: Switched,
    id: string,
    on: boolean,
    run: () => Promise<void>,
  ) => Promise<void>;
  /** The same for a form, which shows the failure itself. */
  save: (run: () => Promise<void>, done: string) => Promise<void>;
  /** The same for something new. `lost`: what to say when no answer came, as
   * another try could make a second one. */
  add: (run: () => Promise<void>, lost: string, done?: string) => Promise<void>;
  /** A form of the page holds what would be lost. */
  unsaved: Signal<boolean>;
};

/** The lists whose rows have a switch. */
type Switched = 'destinations' | 'channels' | 'routes' | 'responseRoutes';

export type DeliverySection = {
  control: DeliveryControl;
  value: () => Delivery;
};

export function createDeliveryControl(
  ctx: Ctx,
  requests: DeliveryRequests,
  read: Read<Delivery>,
  work: RowWork,
): DeliveryControl {
  const unsaved = signal(false);
  ctx.holdsUnsaved(unsaved);
  /** Ends once the page shows what the instance has now; a failure is told
   * at once. */
  const followed = async (run: () => Promise<void>, done?: string) => {
    try {
      await run();
    } catch (error) {
      void read.follow();
      throw error;
    }
    if (done) Toast.success(done);
    await read.follow();
  };
  const show = (list: Switched, id: string, enabled: boolean) => {
    const now = untracked(read.value);
    if (now)
      read.put({
        ...now,
        [list]: now[list].map((one) =>
          one.id === id ? { ...one, enabled } : one,
        ),
      });
  };
  return {
    ctx,
    requests,
    work,
    unsaved,
    change: (id, failedTitle, run, done) =>
      work.run(id, failedTitle, () => followed(run, done)),
    turn: (list, id, on, run) =>
      work.run(id, t('delivery.changeFailed'), () =>
        followed(async () => {
          show(list, id, on);
          try {
            await run();
          } catch (error) {
            show(list, id, !on);
            throw error;
          }
        }),
      ),
    async save(run, done) {
      try {
        await followed(run, done);
      } catch (error) {
        throw new Error(errorText(error));
      }
    },
    async add(run, lost, done) {
      try {
        await run();
        if (done) Toast.success(done);
      } catch (error) {
        throw new Error(mayBeDone(error) ? lost : errorText(error));
      } finally {
        void read.follow();
      }
    },
  };
}

const typeGroup = (type: string): string => {
  switch (type) {
    case 'device':
      return t('delivery.devices');
    case 'webhook':
      return t('delivery.webhooks');
    case 'app':
      return t('delivery.apps');
    default:
      return t('delivery.others');
  }
};

/** Destinations to choose from, by type. The app made for one App takes part
 * in no group and no route. */
/** What a sort of destination is called. */
export function typeName(type: string): string {
  switch (type) {
    case 'device':
      return t('web.notifications.destinationType.device');
    case 'webhook':
      return t('web.notifications.destinationType.webhook');
    case 'app':
      return t('web.notifications.destinationType.app');
    default:
      return type;
  }
}

export const destinationOptions = (
  destinations: readonly Destination[],
  /** With its type in the name, without headings. */
  typed = false,
): SelectOption[] =>
  ['device', 'webhook', 'app', null].flatMap((type) =>
    destinations
      .filter((one) =>
        type === null
          ? !['device', 'webhook', 'app'].includes(one.type)
          : one.type === type,
      )
      .map((one) => {
        const app = one.device?.onlyApp;
        return {
          value: one.id,
          label: app
            ? t('delivery.onlyAppOption', { name: one.name, app })
            : typed
              ? t('web.notifications.routes.targetOption', {
                  name: one.name,
                  type: typeName(one.type),
                })
              : one.name,
          disabled: Boolean(app),
          group: typed ? undefined : typeGroup(one.type),
        };
      }),
  );

export function targetName(
  { groups, destinations }: Delivery,
  target: Route['target'],
): string {
  return target.type === 'group'
    ? (groups.find(({ id }) => id === target.id)?.name ??
        t('delivery.removedGroup'))
    : (destinations.find(({ id }) => id === target.id)?.name ??
        t('delivery.removedDestination'));
}

const kindLabel = ({ kind, name }: Kind) =>
  name === kind ? kind : `${name} · ${kind}`;

/** Which notifications a route is about: "Garden · Watering due". */
export function matchName({ sources }: Delivery, match: Match): string {
  const { sourceType, sourceId, kind } = match;
  const source = () => {
    switch (sourceType) {
      case 'any':
        return t('delivery.anySource');
      case 'app':
        return sourceId === null
          ? t('delivery.anyApp')
          : (sources.apps.find(({ id }) => id === sourceId)?.name ??
              t('delivery.unavailableApp'));
      case 'channel':
        return sourceId === null
          ? t('delivery.anyChannel')
          : (sources.channels.find(({ id }) => id === sourceId)?.name ??
              t('delivery.removedChannel'));
    }
  };
  const named = kindsFrom(sources, match).find((one) => one.kind === kind);
  return `${source()} · ${kind === null ? t('delivery.anyKind') : named ? kindLabel(named) : kind}`;
}

/** Chooses any of them. No id and no kind can be this. */
const ANY = '*';

export function MatchFields(props: {
  /** "When a notification comes from" */
  label: string;
  value: () => Delivery;
  match: Match;
  onChange: (match: Match) => void;
}) {
  const sources = () => props.value().sources;
  const kinds = () => kindsFrom(sources(), props.match);
  const change = (part: Partial<Match>) => {
    const next = { ...props.match, ...part };
    const known = kindsFrom(sources(), next).some(
      ({ kind }) => kind === next.kind,
    );
    props.onChange(known ? next : { ...next, kind: null });
  };
  const windows = DeskModeContext();
  return (
    <Stack gap={windows() ? 'md' : 'lg'} align="stretch">
      <Choice
        label={props.label}
        options={[
          { value: 'any', label: t('delivery.anywhere') },
          { value: 'app', label: t('delivery.anApp') },
          { value: 'channel', label: t('delivery.aChannel') },
        ]}
        value={props.match.sourceType}
        onChange={(sourceType) => change({ sourceType, sourceId: null })}
      />
      {props.match.sourceType === 'any' ? null : (
        <Select
          label={
            props.match.sourceType === 'app'
              ? t('delivery.app')
              : t('delivery.channel')
          }
          searchable
          options={[
            {
              value: ANY,
              label:
                props.match.sourceType === 'app'
                  ? t('delivery.anyApp')
                  : t('delivery.anyChannel'),
            },
            ...(props.match.sourceType === 'app'
              ? sources().apps
              : sources().channels
            ).map(({ id, name }) => ({ value: id, label: name })),
          ]}
          value={props.match.sourceId ?? ANY}
          onChange={(value) =>
            change({ sourceId: value === ANY ? null : value })
          }
        />
      )}
      <Select
        label={t('delivery.kind')}
        searchable
        options={[
          { value: ANY, label: t('delivery.anyKindOption') },
          ...kinds().map((kind) => ({
            value: kind.kind,
            label: kindLabel(kind),
          })),
        ]}
        value={props.match.kind ?? ANY}
        onChange={(value) => change({ kind: value === ANY ? null : value })}
      />
    </Stack>
  );
}
