/** The notification settings' routes: which notifications go where, and where
 * the answers to their questions go. */
import { signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Button,
  IconArrowRight,
  IconMessage,
  IconPlus,
  IconTrash,
  List,
  ListItem,
  Menu,
  RadioGroup,
  Row,
  Section,
  Select,
  Switch,
  TextArea,
  TextField,
} from '@hatch/ui';
import type { IconData, MenuEntry, SelectOption } from '@hatch/ui';
import type {
  Match,
  ResponseRoute,
  Route,
} from '../core/notification-settings';
import { MAX_NAME } from './delivery-destinations';
import {
  MatchFields,
  destinationOptions,
  matchName,
  targetName,
} from './delivery-parts';
import type { DeliveryControl, DeliverySection } from './delivery-parts';
import { EditForm, EditWindow } from './EditWindow';
import type { Edit } from './EditWindow';

const MAX_INSTRUCTIONS = 2000;
const ANYTHING: Match = { sourceType: 'any', sourceId: null, kind: null };

/** One route of either sort, with its switch and Delete. */
function RouteRow(props: {
  control: DeliveryControl;
  route: () => { id: string; name: string | null; enabled: boolean };
  icon: IconData;
  /** "Garden · Any kind" */
  from: string;
  /** "My phones": it wraps under the title, which a phone would cut. */
  to: string;
  /** What else it does. */
  more?: string | null;
  /** What is wrong with it. */
  stale?: string;
  list: 'routes' | 'responseRoutes';
  enable: (on: boolean) => Promise<void>;
  remove: () => Promise<void>;
  removeTitle: string;
  removeText: string;
}) {
  const { control, route } = props;
  const line = () => `${props.from} → ${props.to}`;
  const name = () => route().name ?? line();
  const remove = async () => {
    const sure = await AlertDialog.confirm({
      title: props.removeTitle,
      description: props.removeText,
      confirmLabel: t('delivery.deleteRoute'),
      destructive: true,
    });
    if (sure)
      await control.change(
        route().id,
        t('delivery.deleteFailed'),
        props.remove,
        t('delivery.deleted'),
      );
  };
  const menu = (): MenuEntry[] => [
    {
      icon: IconTrash,
      label: t('delivery.deleteRoute'),
      destructive: true,
      onSelect: () => void remove(),
    },
  ];
  return (
    <ListItem
      icon={props.icon}
      title={route().name ?? props.from}
      description={[route().name ? line() : `→ ${props.to}`, props.more]
        .filter((part) => part)
        .join('\n')}
      wrap
      badge={props.stale ? { label: props.stale, tone: 'warning' } : undefined}
      disabled={control.work.busy(route().id)}
      menu={menu()}
      control={
        <Row gap="xs" align="center">
          <Switch
            label={t('delivery.use', { name: name() })}
            labelHidden
            checked={route().enabled}
            disabled={control.work.busy(route().id)}
            onChange={(on) =>
              void control.turn(props.list, route().id, on, () =>
                props.enable(on),
              )
            }
          />
          <Menu label={t('delivery.menu', { name: name() })} items={menu()} />
        </Row>
      }
    />
  );
}

export function Routes(props: DeliverySection) {
  const { control, value } = props;
  const { routes } = control.requests;
  const adding = signal<{ new: true } | null>(null);
  return (
    <Section
      title={t('delivery.routes')}
      description={t('delivery.routesText')}
      actions={
        <Button
          size="sm"
          icon={IconPlus}
          label={t('delivery.newRoute')}
          onPress={() => adding.set({ new: true })}
        />
      }
    >
      <List
        items={value().routes}
        getKey={({ id }) => id}
        empty={t('delivery.noRoutes')}
        renderItem={(route) => {
          const target = () => targetName(value(), route().target);
          return (
            <RouteRow
              control={control}
              route={route}
              icon={IconArrowRight}
              from={matchName(value(), route())}
              to={target()}
              list="routes"
              enable={(on) => routes.enable(route().id, on)}
              remove={() => routes.remove(route().id)}
              removeTitle={t('delivery.deleteRouteTitle')}
              removeText={t('delivery.deleteRouteText', { target: target() })}
            />
          );
        }}
      />
      <EditWindow
        of={adding}
        unsaved={control.unsaved}
        title={() => t('delivery.newRoute')}
      >
        {(_, edit) => <RouteForm control={control} value={value} edit={edit} />}
      </EditWindow>
    </Section>
  );
}

function RouteForm(props: DeliverySection & { edit: Edit }) {
  const { control, value } = props;
  const match = signal<Match>(ANYTHING);
  const targets = (): SelectOption[] => [
    ...value().groups.map(({ id, name }) => ({
      value: `group:${id}`,
      label: name,
      group: t('delivery.groups'),
    })),
    ...destinationOptions(value().destinations).map((one) => ({
      ...one,
      value: `destination:${one.value}`,
    })),
  ];
  return (
    <EditForm
      id="notification-route"
      edit={props.edit}
      state={match}
      submitLabel={t('delivery.createRoute')}
      onSave={(values) => {
        const [type, id] = String(values.target).split(':');
        const target: Route['target'] = {
          type: type === 'group' ? 'group' : 'destination',
          id: id ?? '',
        };
        return control.add(
          () =>
            control.requests.routes.add(
              untracked(match),
              target,
              String(values.name ?? ''),
            ),
          t('delivery.addUnsure'),
          t('delivery.saved'),
        );
      }}
    >
      <MatchFields
        label={t('delivery.when')}
        value={value}
        match={match()}
        onChange={match.set}
      />
      <Select
        name="target"
        label={t('delivery.deliverTo')}
        required
        searchable
        placeholder={
          targets().length > 0
            ? t('delivery.chooseTarget')
            : t('delivery.noTargets')
        }
        options={targets()}
      />
      <TextField
        name="name"
        label={t('delivery.name')}
        description={t('delivery.routeNameText')}
        maxLength={MAX_NAME}
      />
    </EditForm>
  );
}

export function ResponseRoutes(props: DeliverySection) {
  const { control, value } = props;
  const { responseRoutes } = control.requests;
  const adding = signal<{ new: true } | null>(null);
  const destination = ({ target }: ResponseRoute) =>
    'destinationId' in target
      ? value().destinations.find(({ id }) => id === target.destinationId)
      : null;
  const targetOf = (route: ResponseRoute) =>
    'destinationId' in route.target
      ? (destination(route)?.name ?? t('delivery.removedDestination'))
      : route.target.chatId
        ? t('delivery.agentOneChat')
        : t('delivery.agentChats');
  return (
    <Section
      title={t('delivery.responseRoutes')}
      description={t('delivery.responseRoutesText')}
      actions={
        <Button
          size="sm"
          icon={IconPlus}
          label={t('delivery.newResponseRoute')}
          onPress={() => adding.set({ new: true })}
        />
      }
    >
      <List
        items={value().responseRoutes}
        getKey={({ id }) => id}
        empty={t('delivery.noResponseRoutes')}
        renderItem={(route) => {
          const instructions = () => {
            const { target } = route();
            return 'instructions' in target ? target.instructions : null;
          };
          return (
            <RouteRow
              control={control}
              route={route}
              icon={IconMessage}
              from={matchName(value(), route())}
              to={targetOf(route())}
              more={instructions()}
              stale={
                destination(route())?.answers === false
                  ? t('delivery.takesNoAnswers')
                  : undefined
              }
              list="responseRoutes"
              enable={(on) => responseRoutes.enable(route().id, on)}
              remove={() => responseRoutes.remove(route().id)}
              removeTitle={t('delivery.deleteResponseRouteTitle')}
              removeText={t('delivery.deleteResponseRouteText', {
                target: targetOf(route()),
              })}
            />
          );
        }}
      />
      <EditWindow
        of={adding}
        unsaved={control.unsaved}
        title={() => t('delivery.newResponseRoute')}
      >
        {(_, edit) => (
          <ResponseRouteForm control={control} value={value} edit={edit} />
        )}
      </EditWindow>
    </Section>
  );
}

function ResponseRouteForm(props: DeliverySection & { edit: Edit }) {
  const { control, value } = props;
  const targets = () =>
    destinationOptions(value().destinations.filter(({ answers }) => answers));
  const match = signal<Match>(ANYTHING);
  const to = signal(untracked(targets).length > 0 ? 'destination' : 'agent');
  return (
    <EditForm
      id="notification-response-route"
      edit={props.edit}
      state={() => [match(), to()]}
      submitLabel={t('delivery.createResponseRoute')}
      onSave={(values) =>
        control.add(
          () =>
            control.requests.responseRoutes.add(
              untracked(match),
              untracked(to) === 'agent'
                ? { instructions: String(values.instructions ?? '') }
                : { destinationId: String(values.destination) },
              String(values.name ?? ''),
            ),
          t('delivery.addUnsure'),
          t('delivery.saved'),
        )
      }
    >
      <MatchFields
        label={t('delivery.whenAnswered')}
        value={value}
        match={match()}
        onChange={match.set}
      />
      <RadioGroup
        label={t('delivery.sendAnswerTo')}
        options={[
          { value: 'destination', label: t('delivery.toDestination') },
          { value: 'agent', label: t('delivery.toAgent') },
        ]}
        value={to()}
        onChange={to.set}
      />
      {to() === 'agent' ? (
        <TextArea
          name="instructions"
          label={t('delivery.instructions')}
          description={t('delivery.instructionsText')}
          placeholder={t('delivery.instructionsPlaceholder')}
          maxLength={MAX_INSTRUCTIONS}
        />
      ) : (
        <Select
          name="destination"
          label={t('delivery.destination')}
          description={t('delivery.answerTargetText')}
          required
          placeholder={
            targets().length > 0
              ? t('delivery.chooseDestination')
              : t('delivery.noAnswerTargets')
          }
          options={targets()}
        />
      )}
      <TextField
        name="name"
        label={t('delivery.name')}
        description={t('delivery.routeNameText')}
        maxLength={MAX_NAME}
      />
    </EditForm>
  );
}
