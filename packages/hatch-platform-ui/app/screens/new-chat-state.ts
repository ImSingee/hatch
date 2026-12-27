/**
 * The message a new chat starts with. The chat is made when it is sent, not
 * before, so that leaving the page leaves no empty chat behind.
 */
import { batch, cleanup, signal, untracked } from 'nsh';
import type { ComposerMention } from '@hatch/ui';
import { t } from 'nsh/i18n';
import { UiError } from '../core/errors';
import type { ModelSelection } from '../core/types';
import { createDraft, createProblem } from './chat-state';
import type { Ctx } from './context';
import { createSender } from './message-send';
import { createUploads } from './uploads-state';

/** What an address asks the message to start with. */
export type NewChatSeed = { prompt?: string; appId?: string };

export function createNewChat(
  ctx: Ctx,
  options: {
    onSending: () => void;
    /** The chat has its first message. */
    onStarted: (id: string, model: ModelSelection) => Promise<void>;
  },
) {
  const draft = createDraft();
  const { text, mentions, uploads } = draft;
  /** The chat an earlier attempt made: the next one sends to it. */
  let made: string | null = null;
  /** The user took it while the message was on its way: should that fail,
   * the message starts another. */
  let taken = false;
  let alive = true;
  cleanup(() => {
    alive = false;
  });
  const files = createUploads(ctx, draft, () => made, true);
  const sender = createSender(ctx, draft, files, {
    alive: () => alive,
    model: nextModel,
    // The catalog read again no longer offers what was refused.
    modelRefused: () => void ctx.models.load().catch(() => undefined),
    levelRefused: () => void ctx.models.load().catch(() => undefined),
  });
  const { problem, report } = createProblem();
  const sending = signal(false);
  /** The App an address names is looked up: what is typed meanwhile would
   * be replaced. */
  const seeding = signal(false);
  let seeds = 0;
  /** What an address put in the message. */
  let given = '';

  async function nextModel(): Promise<ModelSelection> {
    const model = await ctx.models.forNewChat();
    if (!model) throw new UiError('no_model', 'The instance has no model.');
    return model;
  }

  function write(words: string, mentioned: ComposerMention[] = []) {
    batch(() => {
      text.set(words);
      mentions.set(mentioned);
    });
  }

  function give(words: string, mentioned?: ComposerMention[]) {
    given = words;
    write(words, mentioned);
  }

  /** The next send makes a chat. */
  function startOver() {
    made = null;
    draft.sent = null;
    files.holdAgain();
  }

  /** The chat is another page's now, or gone. */
  function forget(id: string) {
    if (made !== id) return;
    if (untracked(sending)) taken = true;
    else startOver();
  }

  /** Whether the message holds nothing the user wrote. */
  const unwritten = () => text().trim() === '' || text() === given;

  return {
    text,
    mentions,
    uploads,
    problem,
    report,
    sending,
    seeding,
    model: ctx.models.ofNewChat,
    pick(model: ModelSelection) {
      ctx.models.remember(model);
      // As in a chat: a message that did not go, goes with the new pick.
      if (draft.sent) draft.sent.model = model;
    },
    attachPicked: files.attachPicked,
    attachHanded: files.attachHanded,
    removeUpload: files.removeUpload,
    forget,
    /** Whether `id` is the chat made for the message, which it has not yet. */
    waitsIn: (id: string) => made === id,
    /** Whether it holds what the user wrote or picked. */
    unsent: () => !unwritten() || uploads().length > 0,

    /** Puts `words` in the message, for the user to change and send. */
    write: (words: string) => {
      seeds += 1;
      seeding.set(false);
      write(words);
    },

    /** Puts what an address asks for in the message. An App the instance
     * does not list is left out. What the user wrote stays, and so does a
     * message on its way, which comes back when it fails. */
    async seed({ prompt = '', appId }: NewChatSeed): Promise<void> {
      if (untracked(sending) || !untracked(unwritten)) return;
      const mine = ++seeds;
      seeding.set(appId !== undefined);
      if (appId === undefined) return give(prompt);
      await ctx.mentionApps.load();
      if (mine !== seeds) return;
      const app = untracked(ctx.mentionApps.apps)?.find(
        (entry) => entry.id === appId && entry.status !== 'archived',
      );
      batch(() => {
        seeding.set(false);
        if (app)
          give(`@${app.name} ${prompt}`, [
            { id: app.id, name: app.name, start: 0 },
          ]);
        else give(prompt);
      });
    },

    /** Makes the chat and sends its first message. `false` keeps the
     * draft; the next attempt sends it to the same chat, once. */
    async send(
      message: string,
      mentioned: readonly ComposerMention[] = [],
    ): Promise<boolean> {
      if (untracked(sending)) return false;
      sending.set(true);
      options.onSending();
      problem.set(null);
      taken = false;
      // One picked while the chat is made is the next message's.
      const going = new Set(untracked(uploads).map((upload) => upload.id));
      try {
        const model = await nextModel();
        const id = (made ??= await ctx.instance.createSession(model));
        if (!(await files.storeHeld(going))) return false;
        await sender.deliver(
          message,
          mentioned,
          (next) => ctx.instance.createRun(id, next),
          going,
        );
        made = null;
        // What was typed or picked meanwhile is the next chat's.
        files.holdAgain();
        if (untracked(text).trim() === message.trim()) write('');
        await options.onStarted(id, model);
        return true;
      } catch (error) {
        report(() => t('agent.createFailed'), error);
        // The chat was deleted meanwhile: the next attempt makes another.
        if (error instanceof UiError && error.code === 'not_found') startOver();
        return false;
      } finally {
        if (taken && made !== null) startOver();
        sending.set(false);
      }
    },
  };
}

export type NewChatState = ReturnType<typeof createNewChat>;
