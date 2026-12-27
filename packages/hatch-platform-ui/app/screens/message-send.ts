/**
 * Sends the message of a draft: the same one once, however often it is sent,
 * and with a model the instance still offers.
 */
import { untracked } from 'nsh';
import type { ComposerMention } from '@hatch/ui';
import { UiError } from '../core/errors';
import type { NewMessage } from '../core/instance';
import type { AppMention } from '../core/mentions';
import type { ModelSelection } from '../core/types';
import { randomId } from './context';
import type { Ctx } from './ctx';
import { ready } from './uploads-state';
import type { DraftFiles, Uploads } from './uploads-state';

/** The draft last sent and its id: every send of an unchanged draft carries
 * the same id, so the instance takes it once; a changed draft is a new
 * message with a new id. `model` is null once the instance stopped offering
 * it: the next send looks up the current one, under the same id. `mentions`
 * name the Apps as they were at the first send: an App renamed since does
 * not make it another message. */
export type SentDraft = {
  key: string;
  mentions: AppMention[];
  clientMessageId: string;
  model: ModelSelection | null;
};

export function createSender(
  ctx: Pick<Ctx, 'mentionApps'>,
  draft: DraftFiles & { sent: SentDraft | null },
  files: Pick<Uploads, 'attachmentIdsFor'>,
  options: {
    /** Whether the chat is still open: a send whose outcome is unknown is
     * not repeated once it is not. */
    alive: () => boolean;
    /** The model of a new message. */
    model: () => Promise<ModelSelection>;
    /** The instance no longer offers the model, or its level. */
    modelRefused: (model: ModelSelection) => void;
    levelRefused: (model: ModelSelection) => void;
  },
) {
  return {
    /** Sends the draft with `start` and takes its files out of it. `going`:
     * the files it was sent with, when it waited before it came here. */
    async deliver<R>(
      message: string,
      mentioned: readonly ComposerMention[],
      start: (message: NewMessage) => Promise<R>,
      going?: ReadonlySet<string>,
    ): Promise<R> {
      const included = untracked(draft.uploads).filter(
        (upload) => ready(upload) && (going?.has(upload.id) ?? true),
      );
      const key = JSON.stringify([
        message,
        mentioned.map(({ id, start: at }) => [id, at]),
        included.map((upload) => upload.id),
      ]);
      // An unchanged draft goes again with its own model, so it is the same
      // message.
      if (draft.sent?.key !== key)
        draft.sent = {
          key,
          mentions: ctx.mentionApps.withSlugs(mentioned),
          clientMessageId: randomId(),
          model: null,
        };
      const sent = draft.sent;
      if (!sent.model) sent.model = await options.model();
      const { clientMessageId, model } = sent;
      const stored = included.filter((upload) => upload.storedId !== null);
      const next: NewMessage = {
        ...model,
        text: message,
        mentions: sent.mentions,
        attachmentIds: await files.attachmentIdsFor(stored, clientMessageId),
        images: included.flatMap((upload) =>
          upload.inline ? [upload.inline] : [],
        ),
        clientMessageId,
      };
      // A model or level the instance no longer offers: the next send takes
      // another. It keeps the id and the files, since an earlier copy of
      // this send may still be on its way in; the instance leaves the
      // model and its level out of what makes two sends the same message, so
      // it takes the message once either way.
      const attempt = () =>
        start(next).catch((error: unknown) => {
          if (
            error instanceof UiError &&
            (error.code === 'model_unavailable' ||
              error.code === 'level_unavailable') &&
            draft.sent === sent
          ) {
            if (error.code === 'model_unavailable') options.modelRefused(model);
            else options.levelRefused(model);
            sent.model = null;
          }
          throw error;
        });
      let result: R;
      try {
        result = await attempt();
      } catch (error) {
        if (
          !(error instanceof UiError && error.code === 'ambiguous_run') ||
          !options.alive()
        )
          throw error;
        // The files may belong to a message under this id now: until that
        // is settled, a changed draft uploads them again.
        for (const upload of stored)
          draft.sentWith.set(upload.id, clientMessageId);
        // The same message under the same id: the instance answers with
        // the first send's outcome if it arrived, so this never sends it
        // twice, and tells whether it did.
        result = await attempt();
      }
      if (draft.sent === sent) draft.sent = null;
      // Only what went with the message: a file picked while it was being
      // sent stays for the next one.
      const gone = new Set(included.map((upload) => upload.id));
      for (const id of gone) {
        draft.sources.delete(id);
        draft.sentWith.delete(id);
      }
      draft.uploads.set(
        untracked(draft.uploads).filter((upload) => !gone.has(upload.id)),
      );
      return result;
    },
  };
}
