import { Text, View, signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { Each, If } from '../core/control';
import { byLook, deskPhone } from '../core/env';
import { Glyph } from '../icons/Icon';
import { IconHelpCircle } from '../icons/icons.gen';
import { Button } from '../input/Button';
import { Checkbox, OutlinedOptions, RadioRows } from '../input/Choice';
import { TextField } from '../input/TextField';
import { Card } from '../layout/Card';
import { ChatMarkdown, markdownText } from './Markdown';
import {
  askAnswers,
  askComplete,
  draftOf,
  pickOption,
  pickOther,
  writeOther,
} from './rules';
import type { AskAnswer, AskDraft, AskQuestion } from './rules';

export type { AskAnswer, AskDraft, AskQuestion };
export type { AskOption } from './rules';

/** The ask card's built-in words, for an App in another language. */
export type AskCardLabels = {
  /** Default "Send answers". */
  submit?: string;
  /** Default "Skip". */
  skip?: string;
  /** The option for an answer of the user's own; default "Other". */
  other?: string;
  /** The field of the user's own answer; default "Your answer". */
  otherAnswer?: string;
};

export type AskCardProps = {
  /** A line above the questions: "The Agent has a question". */
  title?: string;
  /** The questions, each with its options; all show at once. */
  questions: readonly AskQuestion[];
  /** The answers given: the card shows them and takes no more. */
  answers?: readonly AskAnswer[];
  /** What the user has picked and written so far. Keep it in the App's
   * data, with `onDraftChange`, where the card can be made again: a
   * `ChatThread` remakes a row that scrolled far away. Without it the card
   * keeps the draft itself while it shows. */
  draft?: AskDraft;
  /** The user picked an option or wrote: the whole new draft. */
  onDraftChange?: (draft: AskDraft) => void;
  /** The user answered every question. */
  onSubmit: (answers: AskAnswer[]) => void;
  /** Adds a skip button: the user declines to answer. */
  onSkip?: () => void;
  /** The answers are being sent: the submit button is busy. */
  submitting?: boolean;
  disabled?: boolean;
  /** The built-in button and field names, in the App's language. */
  labels?: AskCardLabels;
};

/** The value the radio group gives the user's own answer. */
const OTHER = '\u0000other';

const PROMPT = byLook({
  web: 'text-body font-label text-foreground',
  ios: 'text-ios-body font-semibold text-foreground',
  android: 'text-m3-title-sm font-medium text-foreground',
  macos: 'text-mac-body font-semibold text-foreground',
  windows: 'text-win-body font-semibold text-foreground',
});

const ANSWER = byLook({
  web: 'text-body text-muted-foreground',
  ios: 'text-ios-body font-regular text-muted-foreground',
  android: 'text-m3-body-lg font-regular text-muted-foreground',
  macos: 'text-mac-body font-regular text-muted-foreground',
  windows: 'text-win-body font-regular text-muted-foreground',
});

/**
 * Questions an Agent asks in a conversation: each with options to pick,
 * one or several, and an answer of the user's own. The answers go once
 * every question has one; then the card shows them.
 */
export function AskCard(props: AskCardProps): JSX.Element {
  const own = signal<AskDraft>({});
  const draft = () => props.draft ?? own();
  const setDraft = (next: AskDraft) => {
    own.set(next);
    props.onDraftChange?.(next);
  };
  const complete = () => askComplete(draft(), props.questions);
  const submit = () => {
    if (!untracked(complete) || props.submitting) return;
    props.onSubmit(askAnswers(untracked(draft), props.questions));
  };
  return (
    <Card title={props.title} padding="md" gap="lg">
      <If
        when={props.answers}
        else={
          <>
            <Each of={props.questions} key={(question) => question.id}>
              {(question) => (
                <OutlinedOptions.Provider value={deskPhone}>
                  <QuestionField
                    question={question()}
                    draft={draft()}
                    onChange={setDraft}
                    disabled={
                      props.disabled === true || props.submitting === true
                    }
                    labels={props.labels}
                  />
                </OutlinedOptions.Provider>
              )}
            </Each>
            <View
              class={
                deskPhone
                  ? 'gap-2 self-stretch'
                  : 'flex-row flex-wrap justify-end gap-2'
              }
            >
              <If when={props.onSkip !== undefined}>
                <Button
                  label={props.labels?.skip ?? 'Skip'}
                  kind="subtle"
                  fullWidth={deskPhone}
                  disabled={props.disabled || props.submitting}
                  onPress={() => props.onSkip?.()}
                />
              </If>
              <Button
                label={props.labels?.submit ?? 'Send answers'}
                kind="primary"
                fullWidth={deskPhone}
                loading={props.submitting}
                disabled={props.disabled === true || !complete()}
                onPress={submit}
              />
            </View>
          </>
        }
      >
        {(answers) => (
          <Each of={props.questions} key={(question) => question.id}>
            {(question) => (
              <AnsweredQuestion
                question={question()}
                answer={answers().find(
                  (answer) => answer.questionId === question().id,
                )}
              />
            )}
          </Each>
        )}
      </If>
    </Card>
  );
}

function Prompt(props: { markdown: string }): JSX.Element {
  return (
    <View class="flex-row items-start gap-2">
      <Glyph icon={IconHelpCircle} size="md" color="primary-strong" />
      <ChatMarkdown class="flex-1" markdown={props.markdown} root={PROMPT} />
    </View>
  );
}

function QuestionField(props: {
  question: AskQuestion;
  draft: AskDraft;
  onChange: (draft: AskDraft) => void;
  disabled: boolean;
  labels?: AskCardLabels;
}): JSX.Element {
  const current = () => draftOf(props.draft, props.question.id);
  const allowOther = () => props.question.allowOther !== false;
  const otherLabel = () => props.labels?.other ?? 'Other';
  // The radios' group is named by the question, read without its markup.
  const promptText = () =>
    markdownText(props.question.prompt) ?? props.question.prompt;
  return (
    <View class="self-stretch gap-3">
      <Prompt markdown={props.question.prompt} />
      <If
        when={props.question.allowMultiple === true}
        else={
          <RadioRows
            label={promptText()}
            options={[
              ...props.question.options.map((option) => ({
                value: option.id,
                label: option.label,
                description: option.description,
              })),
              ...(allowOther() ? [{ value: OTHER, label: otherLabel() }] : []),
            ]}
            // As `askAnswers` reads a single answer: the user's own when
            // picked, else the first pick among the options.
            value={
              allowOther() && current().other
                ? OTHER
                : (props.question.options.find((option) =>
                    current().selected.includes(option.id),
                  )?.id ?? null)
            }
            onChange={(value) =>
              props.onChange(
                value === OTHER
                  ? pickOther(props.draft, props.question)
                  : pickOption(props.draft, props.question, value),
              )
            }
            disabled={props.disabled}
          />
        }
      >
        <View class="self-stretch gap-2">
          <Each of={props.question.options} key={(option) => option.id}>
            {(option) => (
              <Checkbox
                label={option().label}
                description={option().description}
                checked={current().selected.includes(option().id)}
                onChange={() =>
                  props.onChange(
                    pickOption(props.draft, props.question, option().id),
                  )
                }
                disabled={props.disabled}
              />
            )}
          </Each>
          <If when={allowOther()}>
            <Checkbox
              label={otherLabel()}
              checked={current().other}
              onChange={() =>
                props.onChange(pickOther(props.draft, props.question))
              }
              disabled={props.disabled}
            />
          </If>
        </View>
      </If>
      <If when={allowOther() && current().other}>
        <TextField
          label={props.labels?.otherAnswer ?? 'Your answer'}
          value={current().text}
          onChange={(text) =>
            props.onChange(writeOther(props.draft, props.question, text))
          }
          disabled={props.disabled}
        />
      </If>
    </View>
  );
}

function AnsweredQuestion(props: {
  question: AskQuestion;
  answer?: AskAnswer;
}): JSX.Element {
  const text = () => {
    const answer = props.answer;
    if (!answer) return '';
    const picked = props.question.options
      .filter((option) => answer.selectedOptionIds.includes(option.id))
      .map((option) => option.label);
    return [...picked, ...(answer.customText ? [answer.customText] : [])].join(
      ', ',
    );
  };
  return (
    <View class="self-stretch gap-1.5">
      <Prompt markdown={props.question.prompt} />
      <Text class={`${ANSWER} pl-6`}>{text()}</Text>
    </View>
  );
}
