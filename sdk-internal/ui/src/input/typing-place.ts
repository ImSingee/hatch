/** What of an input's `ref` this uses. */
type Typed = {
  focus: () => void;
  setSelection: (start: number, end: number) => void;
};

/** Where the user types in a field, for a button in it to give back: a press
 * on the button takes the keyboard from the field. */
export function typingPlace() {
  let input: Typed | undefined;
  let focus = false;
  let selection: { start: number; end: number } | undefined;
  let held: { start: number; end: number } | 'end' | undefined;
  return {
    bind(ref: Typed) {
      input = ref;
    },
    focused() {
      focus = true;
      // A press that ended elsewhere is no press on the button.
      held = undefined;
    },
    blurred() {
      focus = false;
    },
    selected({ start, end }: { start: number; end: number }) {
      selection = { start, end };
    },
    /** As a finger or the pointer goes down on the button. */
    hold() {
      held = focus ? (selection ?? 'end') : undefined;
    },
    restore() {
      const place = held;
      if (!place) return;
      input?.focus();
      if (place !== 'end') input?.setSelection(place.start, place.end);
    },
  };
}
