/**
 * The chat components on invented sample content: a list of conversations
 * (status dots, swipe actions on touch screens, a context menu, paging) and
 * a conversation that fills its pane, with a streaming reply, an ask card
 * and a composer with attachments and mentions.
 */
import {
  AskCard,
  ChatMessage,
  ChatThread,
  Composer,
  IconArchive,
  IconMessages,
  IconPencil,
  IconTrash,
  ListDetailPage,
  Toast,
  signal,
} from '@hatch/ui';
import type {
  AskAnswer,
  AskDraft,
  AskQuestion,
  Attachment,
  ComposerMention,
  MentionOption,
  Tone,
} from '@hatch/ui';

type Session = {
  id: string;
  title: string;
  preview: string;
  when: string;
  status?: { tone: Tone; label: string };
};

const TOPICS = [
  'Plan the spring planting',
  'Sort the seed catalogue',
  'Write the allotment newsletter',
  'Compare watering timers',
  'Draft the shed rota',
  'Price raised-bed kits',
  'List tomato varieties',
  'Tidy the harvest log',
];

/** One page of invented conversations. */
function page(from: number): Session[] {
  return Array.from({ length: 8 }, (_, offset) => {
    const index = from + offset;
    return {
      id: `c${index}`,
      title: TOPICS[index % TOPICS.length],
      preview:
        index === 0
          ? 'Working on the bed layout…'
          : 'The Agent finished the draft.',
      when: index === 0 ? 'Now' : `${index + 1} days ago`,
      status:
        index === 0
          ? { tone: 'accent', label: 'Running' }
          : index === 1
            ? { tone: 'danger', label: 'Unread' }
            : undefined,
    };
  });
}

const PAGES = 4;

/** A row of the conversation: a message, or the Agent's question. */
type Message = {
  id: string;
  kind: 'user' | 'agent' | 'ask';
  text?: string;
  meta?: string;
  streaming?: boolean;
  mentions?: readonly ComposerMention[];
};

/** What a message can mention after an `@`. */
const BEDS: MentionOption[] = [
  { id: 'north', name: 'North bed', detail: 'Beans, peas' },
  { id: 'south', name: 'South bed', detail: 'Onions, leeks' },
  { id: 'pots', name: 'Patio pots', detail: 'Herbs' },
];

const QUESTIONS: AskQuestion[] = [
  {
    id: 'beds',
    prompt: 'Which **beds** should the plan cover?',
    options: [
      { id: 'north', label: 'North bed' },
      { id: 'south', label: 'South bed' },
      { id: 'pots', label: 'Patio pots', description: 'Six large pots.' },
    ],
    allowMultiple: true,
  },
  {
    id: 'start',
    prompt: 'When do you want to start sowing?',
    options: [
      { id: 'march', label: 'Early March' },
      { id: 'april', label: 'Mid April' },
    ],
  },
];

const HISTORY: Message[] = [
  {
    id: 'm0',
    kind: 'user',
    text: [
      'Notes from the last season:',
      ...TOPICS.map((topic, index) => `${index + 1}. ${topic}`),
      'Keep what worked, and tell me what you would leave out.',
    ].join('\n'),
    meta: '09:10',
  },
  {
    id: 'm1',
    kind: 'user',
    text: 'Plan the spring planting for the allotment. Keep the beans away from the onions.',
    meta: '09:12',
  },
  {
    id: 'm2',
    kind: 'agent',
    text: 'Here is a first layout:\n\n| Bed | Crop | Sow |\n|---|---|---|\n| North | Runner beans | May |\n| South | Onion sets | March |\n\nThe beans sit **two beds** away from the onions.',
  },
  { id: 'm3', kind: 'ask' },
];

const REPLY =
  'Sowing starts in **mid April**: onions first, then the beans once the soil is warm. I will add a watering plan next.';

/** An invented Agent that streams `REPLY` into the conversation, a few
 * characters at a time, until it is stopped or done. */
function createAgent() {
  const messages = signal<Message[]>(HISTORY);
  const running = signal(false);
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    clearInterval(timer);
    timer = undefined;
    running.set(false);
    messages.set(
      messages().map((message) =>
        message.streaming ? { ...message, streaming: false } : message,
      ),
    );
  };
  const stream = () => {
    // One reply at a time: a new one ends the one still streaming.
    if (timer !== undefined) stop();
    running.set(true);
    const id = `m${messages().length + 1}`;
    let shown = 0;
    messages.set([
      ...messages(),
      { id, kind: 'agent', text: '', streaming: true },
    ]);
    timer = setInterval(() => {
      shown = Math.min(REPLY.length, shown + 6);
      messages.set(
        messages().map((message) =>
          message.id === id
            ? { ...message, text: REPLY.slice(0, shown) }
            : message,
        ),
      );
      if (shown >= REPLY.length) stop();
    }, 60);
  };
  return { messages, running, stop, stream };
}

function Conversation(props: { conversation: () => Session }) {
  const { messages, running, stop, stream } = createAgent();
  const answers = signal<AskAnswer[] | undefined>(undefined);
  // Kept here, not in the card: the thread remakes a row that scrolled far
  // away.
  const draft = signal<AskDraft>({});
  /** The long messages that are open. */
  const open = signal<ReadonlySet<string>>(new Set());
  const toggle = (id: string) => {
    const next = new Set(open());
    if (!next.delete(id)) next.add(id);
    open.set(next);
  };
  // Each new file gets the next number, whatever was removed before it.
  const added = signal(0);
  const attachments = signal<Attachment[]>([
    { id: 'a1', name: 'allotment-map.png', detail: '1.2 MB', kind: 'image' },
    { id: 'a2', name: 'seed-list.pdf', progress: 0.4 },
  ]);
  return (
    <>
      <ChatThread
        label={`Conversation: ${props.conversation().title}`}
        items={messages()}
        getKey={(message) => message.id}
        renderItem={(message) => {
          // A message keeps its kind; its text grows as a reply streams,
          // so the props read `message()`.
          const kind = message().kind;
          if (kind === 'ask') {
            return (
              <AskCard
                title="The Agent has a question"
                questions={QUESTIONS}
                answers={answers()}
                draft={draft()}
                onDraftChange={(next) => draft.set(next)}
                onSubmit={(given) => {
                  answers.set(given);
                  stream();
                }}
                onSkip={() => Toast.show({ title: 'Skipped' })}
              />
            );
          }
          return (
            <ChatMessage
              role={kind === 'user' ? 'user' : 'agent'}
              text={message().text ?? ''}
              mentions={message().mentions}
              meta={message().meta}
              fold={{
                open: open().has(message().id),
                onToggle: () => toggle(message().id),
                labels: { open: 'Show all', close: 'Show less' },
              }}
              streaming={message().streaming}
            />
          );
        }}
      />
      <Composer
        label="Message"
        placeholder="Ask the Agent"
        running={running()}
        onStop={stop}
        attachments={attachments()}
        onRemoveAttachment={(id) =>
          attachments.set(attachments().filter((item) => item.id !== id))
        }
        onAttach={() => {
          added.set(added() + 1);
          attachments.set([
            ...attachments(),
            { id: `new-${added()}`, name: 'notes.txt', detail: '4 KB' },
          ]);
        }}
        mentions={{ options: BEDS }}
        onSend={(text, mentions) => {
          messages.set([
            ...messages(),
            {
              id: `m${messages().length + 1}`,
              kind: 'user',
              text: text || 'Attachments',
              mentions,
            },
          ]);
          attachments.set([]);
          stream();
        }}
      />
    </>
  );
}

export function Chat() {
  const loaded = signal(1);
  const loading = signal(false);
  const archived = signal<string[]>([]);
  const items = () =>
    Array.from({ length: loaded() }, (_, index) => page(index * 8))
      .flat()
      .filter((item) => !archived().includes(item.id));
  const more = () => {
    if (loaded() >= PAGES) return;
    loading.set(true);
    setTimeout(() => {
      loaded.set(loaded() + 1);
      loading.set(false);
    }, 300);
  };
  const remove = (item: Session, verb: string) => () => {
    archived.set([...archived(), item.id]);
    Toast.show({ title: `${verb} “${item.title}”` });
  };
  return (
    <ListDetailPage
      title="Conversations"
      items={items()}
      getKey={(item) => item.id}
      onEndReached={more}
      loadingMore={loading()}
      renderItem={(item) => ({
        title: item.title,
        description: item.preview,
        value: item.when,
        status: item.status,
        swipeActions: [
          {
            label: 'Archive',
            icon: IconArchive,
            onPress: remove(item, 'Archived'),
          },
          {
            label: 'Delete',
            icon: IconTrash,
            destructive: true,
            onPress: remove(item, 'Deleted'),
          },
        ],
        menu: [
          {
            label: 'Rename',
            icon: IconPencil,
            onSelect: () => Toast.show({ title: 'Rename' }),
          },
          {
            label: 'Archive',
            icon: IconArchive,
            onSelect: remove(item, 'Archived'),
          },
          'separator',
          {
            label: 'Delete',
            icon: IconTrash,
            destructive: true,
            onSelect: remove(item, 'Deleted'),
          },
        ],
      })}
      empty={{
        icon: IconMessages,
        title: 'No conversations',
        description: 'There are no conversations to show.',
      }}
      detailTitle={(item) => item.title}
      detailScroll={false}
      renderDetail={(item) => <Conversation conversation={item} />}
    />
  );
}
