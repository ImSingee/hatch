/**
 * The chat components' rules: when a composer sends, and when an ask
 * card's answers are complete.
 */
import { describe, expect, it } from 'vitest';
import {
  COMPOSITION_SETTLE_MS,
  askAnswers,
  askComplete,
  canSend,
  compositionGate,
  pickOption,
  pickOther,
  writeOther,
} from '../src/chat/rules.ts';
import type { AskQuestion, SendState } from '../src/chat/rules.ts';

const ready: SendState = {
  text: 'Plan the beds',
  attachments: [],
  composing: false,
  running: false,
  sendWhileRunning: false,
  sending: false,
  disabled: false,
};

describe('canSend', () => {
  it('sends text or attachments, never white space alone', () => {
    expect(canSend(ready)).toBe(true);
    expect(canSend({ ...ready, text: ' \n ' })).toBe(false);
    expect(
      canSend({
        ...ready,
        text: '',
        attachments: [{ id: 'a', name: 'a.png' }],
      }),
    ).toBe(true);
  });

  it('holds the message while composing, sending, disabled or running', () => {
    expect(canSend({ ...ready, composing: true })).toBe(false);
    expect(canSend({ ...ready, sending: true })).toBe(false);
    expect(canSend({ ...ready, disabled: true })).toBe(false);
    expect(canSend({ ...ready, running: true })).toBe(false);
    expect(canSend({ ...ready, running: true, sendWhileRunning: true })).toBe(
      true,
    );
  });

  it('holds the message while an attachment uploads or has failed', () => {
    const with_ = (attachment: SendState['attachments'][number]) =>
      canSend({ ...ready, attachments: [attachment] });
    expect(with_({ id: 'a', name: 'a', progress: 0.5 })).toBe(false);
    expect(with_({ id: 'a', name: 'a', error: 'Too large' })).toBe(false);
    expect(with_({ id: 'a', name: 'a', progress: 1 })).toBe(true);
  });
});

describe('compositionGate', () => {
  it('ignores the Return that ends a composition, then sends', () => {
    let now = 1000;
    const gate = compositionGate(() => now);
    expect(gate.returnSends()).toBe(true);
    gate.update(true);
    expect(gate.returnSends()).toBe(false);
    gate.update(false);
    expect(gate.returnSends()).toBe(false);
    now += COMPOSITION_SETTLE_MS;
    expect(gate.returnSends()).toBe(true);
  });
});

const single: AskQuestion = {
  id: 'start',
  prompt: 'When?',
  options: [
    { id: 'march', label: 'March' },
    { id: 'april', label: 'April' },
  ],
};
const multiple: AskQuestion = {
  id: 'beds',
  prompt: 'Which beds?',
  options: [
    { id: 'north', label: 'North' },
    { id: 'south', label: 'South' },
  ],
  allowMultiple: true,
};

describe('ask answers', () => {
  it('is complete once every question has an answer', () => {
    let draft = pickOption({}, single, 'march');
    expect(askComplete(draft, [single, multiple])).toBe(false);
    draft = pickOption(draft, multiple, 'south');
    draft = pickOption(draft, multiple, 'north');
    expect(askComplete(draft, [single, multiple])).toBe(true);
    expect(askAnswers(draft, [single, multiple])).toEqual([
      { questionId: 'start', selectedOptionIds: ['march'] },
      { questionId: 'beds', selectedOptionIds: ['north', 'south'] },
    ]);
  });

  it('needs text for an answer of the user’s own', () => {
    let draft = pickOther(pickOption({}, single, 'march'), single);
    expect(askComplete(draft, [single])).toBe(false);
    draft = writeOther(draft, single, '  After the frost ');
    expect(askAnswers(draft, [single])).toEqual([
      {
        questionId: 'start',
        selectedOptionIds: [],
        customText: 'After the frost',
      },
    ]);
  });

  it('keeps the picks of a multiple-answer question beside its own answer', () => {
    const draft = writeOther(
      pickOption({}, multiple, 'north'),
      multiple,
      'Pots',
    );
    expect(askAnswers(draft, [multiple])).toEqual([
      { questionId: 'beds', selectedOptionIds: ['north'], customText: 'Pots' },
    ]);
  });

  it('counts only picks among the question’s current options', () => {
    const draft = pickOption({}, single, 'march');
    const replaced = { ...single, options: [{ id: 'may', label: 'May' }] };
    expect(askComplete(draft, [replaced])).toBe(false);
  });

  it('ignores an answer of the user’s own the question no longer allows', () => {
    const draft = writeOther({}, single, 'After the frost');
    const closed = { ...single, allowOther: false };
    expect(askComplete(draft, [closed])).toBe(false);
    const picked = pickOption(draft, multiple, 'north');
    const closedMultiple = { ...multiple, allowOther: false };
    expect(
      askAnswers(writeOther(picked, multiple, 'Pots'), [closedMultiple]),
    ).toEqual([{ questionId: 'beds', selectedOptionIds: ['north'] }]);
  });

  it('keeps a single-choice answer to one, whatever draft the App gives', () => {
    const both = {
      start: { selected: ['april', 'march'], other: true, text: 'Later' },
    };
    expect(askAnswers(both, [single])).toEqual([
      { questionId: 'start', selectedOptionIds: [], customText: 'Later' },
    ]);
    const picks = {
      start: { selected: ['april', 'march'], other: false, text: '' },
    };
    expect(askAnswers(picks, [single])).toEqual([
      { questionId: 'start', selectedOptionIds: ['march'] },
    ]);
  });

  it('treats a question id the draft does not hold as unanswered', () => {
    const question = { ...single, id: 'constructor' };
    expect(askComplete({}, [question])).toBe(false);
  });

  it('drops a single question’s own answer when an option is picked', () => {
    const draft = pickOption(writeOther({}, single, 'Later'), single, 'april');
    expect(askAnswers(draft, [single])).toEqual([
      { questionId: 'start', selectedOptionIds: ['april'] },
    ]);
  });
});
