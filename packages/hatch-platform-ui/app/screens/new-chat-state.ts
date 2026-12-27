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
  let alive = true;
  cleanup(() => {
    alive = false;
  });
  const files = createUploads(ctx, draft, () => made);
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

  /** The chat is another page's now, or gone: the next send makes one. */
  function forget(id: string) {
    if (made !== id || untracked(sending)) return;
    made = null;
    draft.sent = null;
    files.holdAgain();
  }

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

    /** Puts `words` in the message, for the user to change and send. */
    write: (words: string) => {
      seeds += 1;
      seeding.set(false);
      write(words);
    },

    /** Puts what an address asks for in the message. An App the instance
     * does not list is left out. */
    async seed({ prompt = '', appId }: NewChatSeed): Promise<void> {
      const mine = ++seeds;
      seeding.set(appId !== undefined);
      if (appId === undefined) return write(prompt);
      await ctx.mentionApps.load();
      if (mine !== seeds) return;
      const app = untracked(ctx.mentionApps.apps)?.find(
        (entry) => entry.id === appId && entry.status !== 'archived',
      );
      batch(() => {
        seeding.set(false);
        if (app)
          write(`@${app.name} ${prompt}`, [
            { id: app.id, name: app.name, start: 0 },
          ]);
        else write(prompt);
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
        if (error instanceof UiError && error.code === 'not_found') {
          made = null;
          draft.sent = null;
          files.holdAgain();
        }
        return false;
      } finally {
        sending.set(false);
      }
    },
  };
}

export type NewChatState = ReturnType<typeof createNewChat>;
