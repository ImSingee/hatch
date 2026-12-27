import { describe, expect, it } from 'vitest';
import { typingPlace } from '../src/input/typing-place.ts';

/** A field, and what a button in it did to it. */
function field() {
  const did: string[] = [];
  const typing = typingPlace();
  typing.bind({
    focus: () => did.push('focus'),
    setSelection: (start: number, end: number) =>
      did.push(`select ${start}-${end}`),
  });
  return { typing, did };
}

describe('the button that shows a hidden value', () => {
  it('gives the field its focus and caret back', () => {
    const { typing, did } = field();
    typing.focused();
    typing.selected({ start: 2, end: 2 });
    typing.hold();
    typing.blurred();
    typing.restore();
    expect(did).toEqual(['focus', 'select 2-2']);
  });

  it('leaves a field alone that had no focus', () => {
    const { typing, did } = field();
    typing.selected({ start: 2, end: 2 });
    typing.hold();
    typing.restore();
    expect(did).toEqual([]);
  });

  it('forgets a press that ended elsewhere', () => {
    const { typing, did } = field();
    typing.focused();
    typing.selected({ start: 2, end: 2 });
    typing.hold();
    typing.blurred();
    // Back in the field, then away; the keyboard presses the button.
    typing.focused();
    typing.blurred();
    typing.restore();
    expect(did).toEqual([]);
  });
});
