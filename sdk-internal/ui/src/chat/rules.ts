/**
 * The rules of the chat components, apart from what draws them: when a
 * composer may send, and when an ask card's answers are complete. Pure, so
 * the tests can drive them without a screen.
 */

/** How long after an input method's composition ends a Return still
 * belongs to it, in milliseconds. The Return that picks a candidate ends
 * the composition first, then reaches the input as a submit. */
export const COMPOSITION_SETTLE_MS = 150;

/** An attachment of a message being written. */
export type Attachment = {
  /** The App's id of the attachment: `onRemoveAttachment` gets it. */
  id: string;
  /** The file's name. */
  name: string;
  /** A short line under the name: its size or type ("2.4 MB", "PNG"). */
  detail?: string;
  /** An image shows its own icon. Default `file`. */
  kind?: 'file' | 'image';
  /** How much of it has been uploaded, from 0 to 1, while it uploads. A
   * message cannot be sent while an attachment uploads. */
  progress?: number;
  /** Why the upload failed. A message cannot be sent while an attachment
   * has failed: the user removes or retries it first. */
  error?: string;
};

/** The attachment is still uploading. */
export function attachmentUploading(attachment: Attachment): boolean {
  return (
    attachment.error === undefined &&
    attachment.progress !== undefined &&
    attachment.progress < 1
  );
}

/** The attachment holds the message back: still uploading, or failed. */
export function attachmentBlocks(attachment: Attachment): boolean {
  return attachment.error !== undefined || attachmentUploading(attachment);
}

/** What decides whether a composer can send now. */
export type SendState = {
  /** The text written. */
  text: string;
  attachments: readonly Attachment[];
  /** A composition holds the message back (`compositionHoldsSend`): the
   * text may hold pinyin or kana that has not become characters yet. */
  composing: boolean;
  /** The Agent is answering. */
  running: boolean;
  /** A message can be sent while the Agent answers (it waits its turn). */
  sendWhileRunning: boolean;
  /** The App took the last message and has not answered yet. */
  sending: boolean;
  disabled: boolean;
};

/** There is something to send: text other than white space, or an
 * attachment. */
export function hasContent(state: Pick<SendState, 'text' | 'attachments'>) {
  return state.text.trim().length > 0 || state.attachments.length > 0;
}

/** The composer can send now: it has something to send, nothing holds it
 * back, and no composition holds it (see `compositionHoldsSend`). */
export function canSend(state: SendState): boolean {
  return (
    !state.disabled &&
    !state.sending &&
    !state.composing &&
    (!state.running || state.sendWhileRunning) &&
    !state.attachments.some(attachmentBlocks) &&
    hasContent(state)
  );
}

/**
 * Whether a composition under way holds the send button back.
 *
 * Android's keyboards compose the word being typed, in every script: the
 * underlined word is in the field as the user sees it, and stays composing
 * until a space or a punctuation mark. Waiting for its end would leave the
 * button dead after "ok", so on touch screens other than iOS the button
 * ends the composition, keeping the text as shown, and sends. A pinyin
 * keyboard that composes in the field (Gboard's inline composing) sends
 * its letters then, as Android commits them whenever the field loses its
 * focus; one that composes in its own strip leaves the field as it was.
 *
 * iOS and the desktops compose only for an input method's marked text
 * (pinyin, kana): ending it would keep the letters typed rather than the
 * characters meant, so the button waits until the user picks them. A
 * Return never sends while composing anywhere (`compositionGate`).
 */
export function compositionHoldsSend(
  composing: boolean,
  device: { touch: boolean; os: string },
): boolean {
  return composing && !(device.touch && device.os !== 'ios');
}

/**
 * Follows an input's composition, to tell a Return that sends from one
 * that only picks a candidate. Desktops report the composition's end and
 * then the Return as a submit; iOS and Android hold pinyin in the value
 * while composing.
 */
export type CompositionGate = {
  /** The input reported a composition change. */
  update(composing: boolean): void;
  composing(): boolean;
  /** A Return reached the input as a submit: it sends unless it belongs
   * to a composition, under way or just ended. */
  returnSends(): boolean;
};

export function compositionGate(
  now: () => number = () => Date.now(),
): CompositionGate {
  let composing = false;
  let endedAt = Number.NEGATIVE_INFINITY;
  return {
    update(next) {
      if (composing && !next) endedAt = now();
      composing = next;
    },
    composing: () => composing,
    returnSends: () => !composing && now() - endedAt >= COMPOSITION_SETTLE_MS,
  };
}

/** A question an Agent asks, with options to pick and room for an answer
 * of the user's own. */
export type AskQuestion = {
  /** The App's id of the question: the answers name it. */
  id: string;
  /** The question, as Markdown. */
  prompt: string;
  options: readonly AskOption[];
  /** Several options can be picked. Default one. */
  allowMultiple?: boolean;
  /** An answer of the user's own can be written instead of, or with, the
   * options. Default `true`. */
  allowOther?: boolean;
};

export type AskOption = {
  id: string;
  label: string;
  /** A line under the label. */
  description?: string;
};

/** The answer to one question. */
export type AskAnswer = {
  questionId: string;
  /** The options picked, in the order the question lists them. */
  selectedOptionIds: string[];
  /** The user's own answer, when they wrote one. */
  customText?: string;
};

/** What the user has picked and written so far, by question id. */
export type AskDraft = Record<
  string,
  { selected: readonly string[]; other: boolean; text: string }
>;

/** A question's draft, or the empty one. */
export function draftOf(draft: AskDraft, questionId: string) {
  // Only the draft's own entries: an id such as "constructor" must not
  // read the object's prototype.
  return Object.prototype.hasOwnProperty.call(draft, questionId)
    ? draft[questionId]
    : { selected: [], other: false, text: '' };
}

/** Picks an option: a single-answer question drops its other pick and its
 * own answer; a multiple-answer one toggles the option. */
export function pickOption(
  draft: AskDraft,
  question: AskQuestion,
  optionId: string,
): AskDraft {
  const current = draftOf(draft, question.id);
  const next = question.allowMultiple
    ? {
        ...current,
        selected: current.selected.includes(optionId)
          ? current.selected.filter((id) => id !== optionId)
          : [...current.selected, optionId],
      }
    : { ...current, selected: [optionId], other: false };
  return { ...draft, [question.id]: next };
}

/** Picks (or, on a multiple-answer question, toggles) the user's own
 * answer. */
export function pickOther(draft: AskDraft, question: AskQuestion): AskDraft {
  const current = draftOf(draft, question.id);
  const next = question.allowMultiple
    ? { ...current, other: !current.other }
    : { ...current, selected: [], other: true };
  return { ...draft, [question.id]: next };
}

/** Writes the user's own answer, which picks it. */
export function writeOther(
  draft: AskDraft,
  question: AskQuestion,
  text: string,
): AskDraft {
  const current = draftOf(draft, question.id);
  const picked = question.allowMultiple
    ? current
    : { ...current, selected: [] };
  return { ...draft, [question.id]: { ...picked, other: true, text } };
}

/** The user's own answer is picked and the question still allows one. A
 * draft the App restores, or a question that stops allowing an answer of
 * the user's own, can hold one the card no longer shows. */
function otherPicked(
  current: AskDraft[string],
  question: AskQuestion,
): boolean {
  return current.other && question.allowOther !== false;
}

/**
 * The answer a question's draft gives: the picks among the question's
 * current options, in their order, and the user's own answer while it is
 * picked and allowed (`undefined` when it is picked but empty). A
 * single-choice question gives one of them, as the card shows it: the
 * user's own answer when picked, else the first pick. A draft the App
 * restores or builds can hold more than the card lets the user pick.
 */
function answerOf(
  current: AskDraft[string],
  question: AskQuestion,
): { picks: string[]; other: boolean; text: string } {
  const picks = question.options
    .map((option) => option.id)
    .filter((id) => current.selected.includes(id));
  const other = otherPicked(current, question);
  const text = current.text.trim();
  if (question.allowMultiple) return { picks, other, text };
  return other
    ? { picks: [], other, text }
    : { picks: picks.slice(0, 1), other, text };
}

/** The question is answered: an option is picked, or the user's own
 * answer is picked and written. */
export function questionAnswered(
  draft: AskDraft,
  question: AskQuestion,
): boolean {
  const answer = answerOf(draftOf(draft, question.id), question);
  if (answer.other && answer.text.length === 0) return false;
  return answer.picks.length > 0 || answer.other;
}

/** Every question is answered. */
export function askComplete(
  draft: AskDraft,
  questions: readonly AskQuestion[],
): boolean {
  return questions.every((question) => questionAnswered(draft, question));
}

/** The answers of a complete draft, one per question in order. */
export function askAnswers(
  draft: AskDraft,
  questions: readonly AskQuestion[],
): AskAnswer[] {
  return questions.map((question) => {
    const answer = answerOf(draftOf(draft, question.id), question);
    return answer.other && answer.text.length > 0
      ? {
          questionId: question.id,
          selectedOptionIds: answer.picks,
          customText: answer.text,
        }
      : { questionId: question.id, selectedOptionIds: answer.picks };
  });
}
