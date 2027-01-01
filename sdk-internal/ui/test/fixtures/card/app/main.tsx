import { Page, Stack, mount, signal } from '@hatch/ui';
import * as Card from '@hatch/ui/card';
import type { ContentNode, ReplyAnswers, ReplyForm } from '@hatch/ui/card';
import { View, host } from 'nsh';
import cases from './cases.json';
import document from './document.json';

type StoredCase = {
  id: string;
  markup: string;
  content: ContentNode;
  reply: ReplyForm | null;
};

/** What the App's `onSubmit` received, shown for the test to read. */
const submitted = signal<string>('none');

/** The same card as the `deploy` example, written in TSX. */
function DeployCard() {
  return (
    <Card.Card icon="app" status="已上线" tone="success">
      <Card.Title>v12 已部署到生产</Card.Title>
      <Card.Text>
        这次部署包含 2 个改动，数据迁移已完成，旧版本的实例已经停掉。
      </Card.Text>
      <Card.Fields>
        <Card.Field label="版本">v12</Card.Field>
        <Card.Field label="耗时">48 秒</Card.Field>
        <Card.Field label="实例">2 个运行中</Card.Field>
      </Card.Fields>
    </Card.Card>
  );
}

/** A card answered in the App: a choice, a text answer, a row of buttons. */
function FormCard(props: { fail?: boolean; repeatable?: boolean }) {
  return (
    <Card.Card
      status="Waiting"
      flag="Urgent"
      repeatable={props.repeatable}
      onSubmit={(answers: ReplyAnswers) => {
        if (props.fail)
          return Promise.reject(new Error('The valve did not answer.'));
        submitted.set(JSON.stringify(answers));
      }}
    >
      <Card.Title>Water the beds</Card.Title>
      <Card.Choice id="slot" label="When" required>
        <Card.Option id="dawn" thenStatus="At dawn" thenTone="success">
          Dawn
        </Card.Option>
        <Card.Option id="dusk">Dusk</Card.Option>
      </Card.Choice>
      <Card.Input id="note" label="Note" />
      <Card.Buttons id="go">
        <Card.Button id="now" primary>
          Water now
        </Card.Button>
        <Card.Button id="later">Later</Card.Button>
      </Card.Buttons>
    </Card.Card>
  );
}

/** A note the App takes away after it was typed in. */
function RemovableCard() {
  const asking = signal(true);
  return (
    <Card.Card
      onSubmit={(answers: ReplyAnswers) => {
        submitted.set(JSON.stringify(answers));
      }}
    >
      <Card.Input id="note" label="Note" />
      {asking() ? null : <Card.Text>No note needed</Card.Text>}
      <Card.Button onPress={() => asking.set(false)}>Skip the note</Card.Button>
      {asking() ? <Card.Input id="extra" label="Extra" /> : null}
      <Card.Submit>Send</Card.Submit>
    </Card.Card>
  );
}

/** A card whose App takes its time: the submit stays pending. */
function PendingCard() {
  return (
    <Card.Card onSubmit={() => new Promise<void>(() => {})}>
      <Card.Buttons id="first">
        <Card.Button id="a">Option A</Card.Button>
        <Card.Button id="b">Option B</Card.Button>
      </Card.Buttons>
      <Card.Input id="note" label="Note" />
      <Card.Submit>Send</Card.Submit>
    </Card.Card>
  );
}

/** Columns of any block, and a link button whose address changes. */
function LayoutCard() {
  const page = signal('one');
  return (
    <Card.Card onLinkPress={(href) => submitted.set(`link ${href}`)}>
      <Card.Grid columns={2}>
        <Card.Column>
          <Card.Text>Cell one</Card.Text>
        </Card.Column>
        <Card.Text>Cell two</Card.Text>
        <Card.Caption>Cell three</Card.Caption>
      </Card.Grid>
      <Card.Button onPress={() => page.set('two')}>Next page</Card.Button>
      <Card.Button href={`hatch://app/notes#/${page()}`}>Open page</Card.Button>
    </Card.Card>
  );
}

/** Rows inside rows, and a log line longer than the card. */
function RowsCard() {
  return (
    <Card.Card>
      <Card.Row justify="between">
        <Card.Row>
          <Card.Text>Left side</Card.Text>
        </Card.Row>
        <Card.Badge>Right side</Card.Badge>
      </Card.Row>
      <Card.Code>{`short line\n${'a long log line that is wider than any phone '.repeat(3)}`}</Card.Code>
    </Card.Card>
  );
}

/** The App swaps the questions while a submit is pending. */
function SwapCard() {
  const second = signal(false);
  return (
    <Card.Card
      onSubmit={() => {
        second.set(true);
        return Promise.resolve();
      }}
    >
      {second() ? (
        <Card.Input id="second" label="Second question" />
      ) : (
        <Card.Input id="first" label="First question" />
      )}
      <Card.Submit>Send</Card.Submit>
    </Card.Card>
  );
}

/** A note taken away and brought back, started from `draft` if given. */
function ComebackCard(props: { draft?: ReplyAnswers }) {
  const shown = signal(true);
  return (
    <Card.Card
      draft={props.draft}
      onSubmit={(answers: ReplyAnswers) =>
        submitted.set(JSON.stringify(answers))
      }
    >
      {shown() ? <Card.Input id="note" label="Note" /> : null}
      <Card.Button onPress={() => shown.set(!shown())}>
        Toggle the note
      </Card.Button>
      <Card.Submit>Send</Card.Submit>
    </Card.Card>
  );
}

/** A hand-written reply form: a required note, then a row of buttons that
 * submits it. */
const NOTE_FORM: ReplyForm = {
  fields: [
    {
      id: 'note',
      type: 'text',
      label: 'Why',
      required: true,
      multiline: false,
      maxLength: 200,
    },
    {
      id: 'go',
      type: 'buttons',
      label: '',
      required: true,
      options: [
        { id: 'approve', label: 'Approve', primary: true },
        { id: 'deny', label: 'Deny', destructive: true },
      ],
    },
  ],
  submitLabel: 'Submit',
};

/** A reply form the App replaces with one asking the same question in
 * other words. */
function ReplacedReplyCard() {
  const form = signal(NOTE_FORM);
  return (
    <>
      <Card.ReplyCard
        form={form()}
        onSubmit={(given: ReplyAnswers) => {
          submitted.set(JSON.stringify(given));
        }}
      />
      <Card.Button
        onPress={() =>
          form.set({
            ...NOTE_FORM,
            fields: NOTE_FORM.fields.map((field) =>
              field.id === 'note' ? { ...field, label: 'Reason' } : field,
            ),
          })
        }
      >
        Reword the form
      </Card.Button>
    </>
  );
}

/** A tree with a component this build does not know, as a newer platform
 * may store one. */
const NEWER: ContentNode = {
  type: 'Card',
  props: { status: 'New', tone: 'info' },
  children: [
    {
      type: 'Sparkline3D',
      children: [{ type: 'Text', children: ['Inside a newer component'] }],
    },
  ],
};

/** Markdown that NSH's reader fails on. */
const UNREADABLE = '- > <!-- old\n1. Update now';

function App() {
  const params = host.available() ? host.params : {};
  const id = typeof params.example === 'string' ? params.example : '';
  const example = (cases as { id: string; markup: string }[]).find(
    (entry) => entry.id === id,
  );
  const stored = (cases as StoredCase[]).find(
    (entry) => `stored-${entry.id}` === id || `live-${entry.id}` === id,
  );
  const answers =
    typeof params.answers === 'string'
      ? (JSON.parse(params.answers) as ReplyAnswers)
      : undefined;
  const labels = {
    chooseAnswer: '请选择一个答案。',
    enterAnswer: '请输入回答。',
  };
  return (
    <Page title="Card">
      <Stack>
        <View testID="card">
          {id === 'tsx-deploy' ? <DeployCard /> : null}
          {id === 'form' ? <FormCard /> : null}
          {id === 'form-failing' ? <FormCard fail /> : null}
          {id === 'form-repeatable' ? <FormCard repeatable /> : null}
          {id === 'form-removable' ? <RemovableCard /> : null}
          {id === 'form-pending' ? <PendingCard /> : null}
          {id === 'layout' ? <LayoutCard /> : null}
          {id === 'rows' ? <RowsCard /> : null}
          {id === 'swap' ? <SwapCard /> : null}
          {id === 'comeback' ? <ComebackCard /> : null}
          {id === 'comeback-draft' ? (
            <ComebackCard draft={{ note: 'old draft' }} />
          ) : null}
          {id === 'reply-reworded' ? <ReplacedReplyCard /> : null}
          {id === 'tsx-label' ? (
            <Card.Card labels={{ submit: '发送' }} onSubmit={() => {}}>
              <Card.Input id="name" label="Name" />
            </Card.Card>
          ) : null}
          {id === 'markup-label' ? (
            <Card.CardMarkup
              source='<Card><Input id="name" label="Name" /></Card>'
              submitLabel="Save"
              onSubmit={() => {}}
            />
          ) : null}
          {stored ? (
            <Card.ContentTree
              tree={stored.content}
              form={stored.reply}
              answers={answers}
              labels={labels}
              head={
                typeof params.head === 'string'
                  ? { status: { label: params.head, tone: 'info' }, flag: null }
                  : undefined
              }
              onSubmit={
                id.startsWith('live-')
                  ? (given: ReplyAnswers) => {
                      submitted.set(JSON.stringify(given));
                    }
                  : undefined
              }
              onLinkPress={(href) => submitted.set(`link ${href}`)}
            />
          ) : null}
          {id === 'document' ? (
            <Card.ContentTree
              tree={document.content as ContentNode}
              onLinkPress={(href) => submitted.set(`link ${href}`)}
            />
          ) : null}
          {id === 'unreadable' ? (
            <>
              <Card.Card>
                <Card.Title>Written in TSX</Card.Title>
                <Card.Markdown>{UNREADABLE}</Card.Markdown>
              </Card.Card>
              <Card.CardMarkup
                source={`<Card><Title>Written as markup</Title><Markdown><![CDATA[${UNREADABLE}]]></Markdown></Card>`}
              />
            </>
          ) : null}
          {id === 'newer' ? <Card.ContentTree tree={NEWER} /> : null}
          {id === 'reply' ? (
            <Card.ReplyCard
              form={NOTE_FORM}
              labels={labels}
              answers={answers}
              draft={
                typeof params.draft === 'string'
                  ? (JSON.parse(params.draft) as ReplyAnswers)
                  : undefined
              }
              onChange={(given) =>
                submitted.set(`draft ${JSON.stringify(given)}`)
              }
              onSubmit={(given: ReplyAnswers) => {
                submitted.set(JSON.stringify(given));
              }}
            />
          ) : null}
          {example ? (
            <Card.CardMarkup
              source={example.markup}
              answers={
                typeof params.answers === 'string'
                  ? (JSON.parse(params.answers) as ReplyAnswers)
                  : undefined
              }
              onLinkPress={(href) => submitted.set(`link ${href}`)}
            />
          ) : null}
        </View>
        <Card.Text>{`submitted: ${submitted()}`}</Card.Text>
      </Stack>
    </Page>
  );
}

mount(App);
