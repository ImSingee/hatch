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
  /** The image itself, small in place of the icon: its address, or a `data:`
   * URL of a picked one. Keep one string for as long as it shows. */
  src?: string;
  /** How much of it has been uploaded, from 0 to 1, while it uploads. A
   * message cannot be sent while an attachment uploads. */
  progress?: number;
  /** Why the upload failed. A message cannot be sent while an attachment
   * has failed: the user removes or retries it first. */
  error?: string;
};

/** Files pasted into a composer's field. */
export type PastedFiles = {
  /** Those that came with their bytes: a screenshot, an image copied from a
   * page or an app. */
  files: File[];
  /** `file:` URLs of those copied in a file manager, folders among them;
   * their bytes are read only where the host lets the App read files. */
  uris: string[];
  /** Those too large to read: name them to the user. */
  tooLarge: { name: string; type: string; size: number }[];
};

/** What the clipboard held: NSH's `PasteEvent`. */
type Pasted = PastedFiles & { text: string; html: string };

/** The address of an image, as a browser copies it beside the image. */
const IMAGE_ADDRESS = /^(?:https?|data|file):\S+$/i;

/** The HTML is one image and nothing to read. */
function onlyImage(html: string): boolean {
  const shown = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(head|style|script|title)\b[\s\S]*?<\/\1\s*>/gi, '');
  const words = shown.replace(/<[^>]*>/g, '').replace(/&nbsp;|\s/gi, '');
  return words === '' && shown.match(/<img\b/gi)?.length === 1;
}

/**
 * What a paste attaches, or `null` when it is text. A file manager's text is
 * the files' names, and a browser's that of an image its address. Text with a
 * picture of it, as an office suite copies cells, stays text, also when it is
 * an address: the HTML beside it tells the two apart, where there is any.
 */
export function pastedFiles(paste: Pasted): PastedFiles | null {
  const { files, uris, tooLarge } = paste;
  if (uris.length > 0) return { files, uris, tooLarge };
  const text = paste.text.trim();
  if (files.length + tooLarge.length === 0) return null;
  const image =
    text === '' ||
    (paste.html.trim() ? onlyImage(paste.html) : IMAGE_ADDRESS.test(text));
  return image ? { files, uris, tooLarge } : null;
}

/** A paste the field left to its composer: files are attached, text is
 * written. */
export function takePaste(
  paste: Pasted,
  io: {
    attach: (files: PastedFiles) => void;
    /** Does nothing while an input method composes. */
    insert: (text: string) => void;
    composing: () => boolean;
    /** Ends the composition, then makes the edit (`editAfterComposition`). */
    afterCommit: (edit: () => void) => void;
  },
) {
  const files = pastedFiles(paste);
  if (files) {
    io.attach(files);
    return;
  }
  if (!paste.text) return;
  const insert = () => io.insert(paste.text);
  if (io.composing()) io.afterCommit(insert);
  else insert();
}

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

/** An upload is all that holds the message back: a send says so rather than
 * do nothing. A failed attachment says why itself. */
export function uploadHoldsSend(state: SendState): boolean {
  return (
    state.attachments.some(attachmentUploading) &&
    canSend({
      ...state,
      attachments: state.attachments.map((attachment) =>
        attachmentUploading(attachment)
          ? { ...attachment, progress: undefined }
          : attachment,
      ),
    })
  );
}

/**
 * Whether a composition under way holds the send button back, for the
 * keyboard the App faces (`keyboardHost`: NSH's OS, the one the shell of
 * the web player names, or Android for a browser on an Android device).
 *
 * Android's keyboards compose the word being typed, in every script: the
 * underlined word is in the field as the user sees it, and stays composing
 * until a space or a punctuation mark. Waiting for its end would leave the
 * button dead after "ok", so on Android the button ends the composition,
 * keeping the text as shown, and sends (`sendAfterComposition`). A pinyin
 * keyboard that composes in the field (Gboard's inline composing) sends
 * its letters then, as Android commits them whenever the field loses its
 * focus; one that composes in its own strip leaves the field as it was.
 *
 * iOS and the desktops compose only for an input method's marked text
 * (pinyin, kana): ending it would keep the letters typed rather than the
 * characters meant, so the button waits until the user picks them. So does
 * a plain browser elsewhere (`"web"`). The web player names an Android
 * device from its browser (`host.params.deviceOS`), which keeps the web
 * look but faces Android's keyboards. A Return never sends while composing
 * anywhere (`compositionGate`).
 */
export function compositionHoldsSend(
  composing: boolean,
  host: string,
): boolean {
  return composing && host !== 'android';
}

/** How long the send button waits for a composition it ended to report
 * its end, in milliseconds, before it sends what the field holds. */
export const COMMIT_WAIT_MS = 1000;

/** What `sendAfterComposition` works with: the field, the send, and a
 * timer (injected, so a test runs it on its own clock). */
export type CommitIo = {
  /** Takes the focus off the field, which ends its composition. */
  blur: () => void;
  /** Gives the field the focus back. */
  focus: () => void;
  /** Sends what the field holds, if it can be sent. */
  send: () => void;
  /**
   * The software keyboard shows: some field has the focus. The keyboard's
   * height is the only sign of a focused field NSH gives (0.7.0 has no
   * query for the focused input; `onFocusIn` sees only its own subtree).
   */
  keyboardShown: () => boolean;
  /** Runs `run` after `ms` milliseconds; returns what cancels it. */
  after: (ms: number, run: () => void) => () => void;
  /**
   * The field may get the focus back once the send is made, so the
   * keyboard stays. Not on NSH's web runtime (`sendAfterComposition`).
   */
  refocus: boolean;
};

/**
 * A send the button asked for while the keyboard composed (Android): the
 * field loses its focus, which ends the composition keeping the text as
 * shown, and the send waits for the end, then gives the focus back so the
 * keyboard stays. When no end comes within `COMMIT_WAIT_MS`, it sends what
 * the field holds (Android's composed word is in it already), and gives
 * the focus back only if no field took it meanwhile (the keyboard is
 * down): a field the user moved to keeps it.
 *
 * On NSH's web runtime (a browser on an Android device, or the Mobile
 * app's WebView) the focus stays off the field (`refocus` is false), and
 * the keyboard goes down until the user taps the field. The press reaches
 * the App before the browser has finished the tap that made it, and a
 * field focused before the tap ends gets the keyboard's composition back:
 * Gboard writes the pinyin it composed into the emptied field, ready to be
 * sent twice. The App cannot see the tap end, which can come hundreds of
 * milliseconds after the press on a busy phone, so no wait is safe.
 */
export function sendAfterComposition(io: CommitIo) {
  let cancel: (() => void) | null = null;
  return {
    /** The button was pressed while composing. */
    start() {
      if (cancel) return;
      cancel = io.after(COMMIT_WAIT_MS, () => {
        cancel = null;
        io.send();
        if (io.refocus && !io.keyboardShown()) io.focus();
      });
      io.blur();
    },
    /** The field's composition ended. */
    compositionEnded() {
      if (!cancel) return;
      cancel();
      cancel = null;
      // The committed text reached the field before the end.
      io.send();
      if (io.refocus) io.focus();
    },
    /** The composer goes away: a send still waiting never happens. */
    cancel() {
      cancel?.();
      cancel = null;
    },
  };
}

/** How long an edit waits for the text of a composition it ended, in
 * milliseconds, once the composition is over. */
export const COMMITTED_TEXT_MS = 100;

/**
 * An edit of the text made while an input method composes: it ends the
 * composition and runs once the composed letters are in the text. The hosts
 * differ in when that is: macOS reports the composition's end and then the
 * text, others the text first, and Android's text has the letters all along
 * and reports nothing new, so the wait has an end. Edits made while one waits
 * run after it.
 */
export function editAfterComposition(io: {
  /** Ends the composition, keeping what it composed. */
  commit: () => void;
  /** Runs `run` after `ms` milliseconds; returns what cancels it. */
  after: (ms: number, run: () => void) => () => void;
}) {
  let edits: (() => void)[] = [];
  let changed = false;
  let ended = false;
  let cancel: (() => void) | null = null;
  // Never from within the input's own report: the edit changes the input.
  const run = (ms: number) => {
    cancel?.();
    cancel = io.after(ms, () => {
      cancel = null;
      const next = edits;
      edits = [];
      for (const edit of next) edit();
    });
  };
  return {
    start(next: () => void) {
      edits.push(next);
      changed = false;
      ended = false;
      io.commit();
    },
    /** The text changed. */
    changed() {
      changed = true;
      if (edits.length > 0 && ended) run(0);
    },
    /** The composition ended. */
    ended() {
      ended = true;
      if (edits.length > 0) run(changed ? 0 : COMMITTED_TEXT_MS);
    },
    /** The composer goes away: an edit still waiting never happens. */
    cancel() {
      cancel?.();
      cancel = null;
      edits = [];
    },
  };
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
