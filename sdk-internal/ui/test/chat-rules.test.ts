/**
 * The chat components' rules: when a composer sends, and when an ask
 * card's answers are complete.
 */
import { describe, expect, it } from 'vitest';
import {
  keyboardPlatform,
  lookOf,
  resolvePlatform,
} from '../src/core/platform.ts';
import {
  COMMIT_WAIT_MS,
  COMPOSITION_SETTLE_MS,
  askAnswers,
  askComplete,
  canSend,
  compositionGate,
  compositionHoldsSend,
  pickOption,
  pastedFiles,
  pickOther,
  editAfterComposition,
  sendAfterComposition,
  takePaste,
  uploadHoldsSend,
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

  it('tells an upload that holds the message from anything else that does', () => {
    const uploading = { id: 'a', name: 'a', progress: 0 };
    const with_ = (state: Partial<SendState>) =>
      uploadHoldsSend({ ...ready, attachments: [uploading], ...state });
    expect(with_({})).toBe(true);
    // A photo alone is a message too.
    expect(with_({ text: '' })).toBe(true);
    expect(with_({ attachments: [{ ...uploading, progress: 1 }] })).toBe(false);
    expect(with_({ composing: true })).toBe(false);
    expect(with_({ sending: true })).toBe(false);
    expect(with_({ disabled: true })).toBe(false);
    // The failed one says why itself.
    expect(
      with_({ attachments: [uploading, { id: 'b', name: 'b', error: 'No' }] }),
    ).toBe(false);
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

describe('the send button while composing', () => {
  const holds = (os: string, params: Record<string, unknown>) =>
    compositionHoldsSend(
      true,
      keyboardPlatform(resolvePlatform(os, params), params),
    );

  it('waits on iOS, the desktops, the Mobile app on iOS and other browsers', () => {
    expect(holds('ios', {})).toBe(true);
    // The Mobile app's WebView opens the web player with ?platform=ios.
    expect(holds('web', { platform: 'ios' })).toBe(true);
    expect(holds('web', {})).toBe(true);
    expect(holds('macos', {})).toBe(true);
    // Only a web App learns the device from the web player.
    expect(holds('ios', { deviceOS: 'android' })).toBe(true);
    expect(holds('web', { platform: 'ios', deviceOS: 'android' })).toBe(true);
    expect(holds('web', { deviceOS: 'ANDROID' })).toBe(true);
  });

  it('ends the composition on Android: native, in the Mobile app, or in its browser', () => {
    expect(holds('android', {})).toBe(false);
    expect(holds('web', { platform: 'android' })).toBe(false);
    // A browser on an Android device, which the web player names.
    expect(holds('web', { deviceOS: 'android' })).toBe(false);
    expect(compositionHoldsSend(false, 'ios')).toBe(false);
  });

  it('keeps the web look in a browser on an Android device', () => {
    const params = { deviceOS: 'android' };
    expect(lookOf(resolvePlatform('web', params))).toBe('web');
  });
});

describe('editAfterComposition', () => {
  function harness() {
    const log: string[] = [];
    let pending: { ms: number; run: () => void } | null = null;
    const flow = editAfterComposition({
      commit: () => log.push('commit'),
      after: (ms, run) => {
        const timer = { ms, run };
        pending = timer;
        return () => {
          if (pending === timer) pending = null;
        };
      },
    });
    return {
      log,
      flow,
      /** What waits, in milliseconds. */
      wait: () => pending?.ms ?? null,
      elapse() {
        const timer = pending;
        pending = null;
        timer?.run();
      },
    };
  }

  it('edits once the letters are in the text, whichever is told first', () => {
    // macOS tells the end first, then the text.
    const mac = harness();
    mac.flow.start(() => mac.log.push('edit'));
    mac.flow.ended();
    expect(mac.wait()).toBeGreaterThan(0);
    mac.flow.changed();
    expect(mac.wait()).toBe(0);
    expect(mac.log).toEqual(['commit']);
    mac.elapse();
    // The edit's own change starts nothing.
    mac.flow.changed();
    expect(mac.wait()).toBeNull();
    expect(mac.log).toEqual(['commit', 'edit']);

    const other = harness();
    other.flow.start(() => other.log.push('edit'));
    other.flow.changed();
    expect(other.wait()).toBeNull();
    other.flow.ended();
    expect(other.wait()).toBe(0);
    other.elapse();
    expect(other.log).toEqual(['commit', 'edit']);
  });

  it('edits when no text follows, as on Android', () => {
    const { log, flow, elapse } = harness();
    flow.start(() => log.push('edit'));
    flow.ended();
    elapse();
    expect(log).toEqual(['commit', 'edit']);
  });

  it('makes every edit asked for while it waits, in turn', () => {
    const { log, flow, elapse } = harness();
    flow.start(() => log.push('first'));
    flow.start(() => log.push('second'));
    flow.changed();
    flow.ended();
    elapse();
    expect(log).toEqual(['commit', 'commit', 'first', 'second']);
  });

  it('does nothing for a composition of its own, or once cancelled', () => {
    const { log, flow, wait } = harness();
    flow.changed();
    flow.ended();
    expect(wait()).toBeNull();
    flow.start(() => log.push('edit'));
    flow.ended();
    flow.cancel();
    expect(wait()).toBeNull();
    expect(log).toEqual(['commit']);
  });
});

describe('sendAfterComposition', () => {
  function harness(keyboard = false, refocus = true) {
    const log: string[] = [];
    let pending: { at: number; run: () => void } | null = null;
    let now = 0;
    const flow = sendAfterComposition({
      blur: () => log.push('blur'),
      focus: () => log.push('focus'),
      send: () => log.push('send'),
      keyboardShown: () => keyboard,
      after: (ms, run) => {
        const timer = { at: now + ms, run };
        pending = timer;
        return () => {
          if (pending === timer) pending = null;
        };
      },
      refocus,
    });
    const advance = (ms: number) => {
      now += ms;
      const timer = pending;
      if (timer && timer.at <= now) {
        pending = null;
        timer.run();
      }
    };
    return { log, flow, advance };
  }

  it('sends once the composition ends and gives the focus back', () => {
    const { log, flow, advance } = harness();
    flow.start();
    expect(log).toEqual(['blur']);
    flow.compositionEnded();
    expect(log).toEqual(['blur', 'send', 'focus']);
    advance(COMMIT_WAIT_MS);
    expect(log).toEqual(['blur', 'send', 'focus']);
  });

  it('sends what the field holds when no end comes', () => {
    const { log, flow, advance } = harness();
    flow.start();
    advance(COMMIT_WAIT_MS - 1);
    expect(log).toEqual(['blur']);
    advance(1);
    expect(log).toEqual(['blur', 'send', 'focus']);
    // An end that comes later sends nothing more.
    flow.compositionEnded();
    expect(log).toEqual(['blur', 'send', 'focus']);
  });

  it('leaves the focus with a field the user moved to', () => {
    const { log, flow, advance } = harness(true);
    flow.start();
    advance(COMMIT_WAIT_MS);
    expect(log).toEqual(['blur', 'send']);
  });

  it('leaves the focus off the field on the web runtime', () => {
    // A browser's tap ends after the press: a field focused before then
    // gets the keyboard's composition back, ready to be sent twice.
    const ended = harness(false, false);
    ended.flow.start();
    ended.flow.compositionEnded();
    expect(ended.log).toEqual(['blur', 'send']);
    const timedOut = harness(false, false);
    timedOut.flow.start();
    timedOut.advance(COMMIT_WAIT_MS);
    expect(timedOut.log).toEqual(['blur', 'send']);
  });

  it('never sends once the composer is gone', () => {
    const { log, flow, advance } = harness();
    flow.start();
    flow.cancel();
    advance(COMMIT_WAIT_MS);
    flow.compositionEnded();
    expect(log).toEqual(['blur']);
  });

  it('starts once while it waits, and not at all for a plain end', () => {
    const { log, flow } = harness();
    flow.compositionEnded();
    expect(log).toEqual([]);
    flow.start();
    flow.start();
    expect(log).toEqual(['blur']);
  });
});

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

describe('pastedFiles', () => {
  const picture = new File(['pixels'], 'image.png', { type: 'image/png' });

  it('attaches files, and leaves what is text to the field', () => {
    const none = { text: '', html: '', files: [], uris: [], tooLarge: [] };
    // As browsers and office suites write them.
    const image =
      '<html><head><style>b{}</style></head><!--StartFragment--><meta charset="utf-8"><img src="https://a.example/b.png" alt="Beds"/><!--EndFragment--></html>';
    const cell = (text: string) =>
      `<html><head><title>Beds</title></head><table><tr><td>${text}</td></tr></table></html>`;
    const large = { name: 'image.tiff', type: 'image/tiff', size: 9e9 };
    const cases = [
      [{ ...none, text: 'Plan the beds' }, false],
      [none, false],
      // A screenshot.
      [{ ...none, files: [picture] }, true],
      [{ ...none, tooLarge: [large] }, true],
      // An image copied in a browser, with its address.
      [{ ...none, text: 'https://a.example/b.png', files: [picture] }, true],
      // Cells of a sheet, with a picture of them.
      [{ ...none, text: 'Bed\tSeeds', files: [picture] }, false],
      // One cell, whose text could be an address.
      ...['https://a.example/b.png', 'note:later'].flatMap(
        (text) =>
          [
            [{ ...none, text, html: cell(text), files: [picture] }, false],
          ] as const,
      ),
      [{ ...none, text: 'note:later', files: [picture] }, false],
      // An image, however its text names it.
      [{ ...none, text: 'Beds', html: image, files: [picture] }, true],
      // A page's words with an image among them.
      [
        { ...none, text: 'Beds', html: `${image}Beds`, files: [picture] },
        false,
      ],
      // Files copied in a file manager, with their names.
      [{ ...none, text: 'my plan.pdf', uris: ['file:///my%20plan.pdf'] }, true],
    ] as const;
    for (const [{ text, html, ...rest }, attaches] of cases) {
      const files = {
        files: [...rest.files],
        uris: [...rest.uris],
        tooLarge: [...rest.tooLarge],
      };
      expect(pastedFiles({ text, html, ...files })).toEqual(
        attaches ? files : null,
      );
    }
  });
});

describe('takePaste', () => {
  it('writes text once an input method is done composing, and files at once', () => {
    let field = 'Plan ';
    let composing = true;
    const attached: string[] = [];
    let wait: (() => void) | null = null;
    const flow = editAfterComposition({
      commit: () => {
        composing = false;
        flow.ended();
        field += 'zhong';
        flow.changed();
      },
      after: (_ms, run) => {
        wait = run;
        return () => (wait = null);
      },
    });
    const paste = (more: object) =>
      takePaste(
        { text: '', html: '', files: [], uris: [], tooLarge: [], ...more },
        {
          attach: ({ uris }) => attached.push(...uris),
          // As the platforms' `insertText`.
          insert: (text) => {
            if (!composing) field += text;
          },
          composing: () => composing,
          afterCommit: flow.start,
        },
      );
    paste({ text: 'plan.pdf', uris: ['file:///plan.pdf'] });
    expect(attached).toEqual(['file:///plan.pdf']);
    expect(composing).toBe(true);
    paste({ text: ' the beds' });
    (wait as (() => void) | null)?.();
    expect(field).toBe('Plan zhong the beds');
    paste({ text: '.' });
    expect(field).toBe('Plan zhong the beds.');
  });
});
