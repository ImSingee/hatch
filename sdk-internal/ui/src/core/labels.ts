/**
 * The few words the library shows on its own (a page's Back, a sheet's
 * Cancel, a dialog's Close), in English unless the App gives its own
 * (`setLabels`). Components read them while they render, so a label that
 * reads the App's translations follows a language switch.
 */
import { signal } from 'nsh';

/** The library's own words, by key, for `setLabels`: give any of them in
 * the App's language; those left out stay in English (the word each one
 * describes: Back, Cancel, Close, …). An App that means to give every one
 * can check its object with `satisfies Required<LibraryLabels>`. */
export type LibraryLabels = {
  /** A pushed page's back button, where it shows no page title. */
  back?: string;
  /** Leaves a sheet or a confirmation without acting. */
  cancel?: string;
  /** Closes a desktop dialog or sheet. */
  close?: string;
  /** A sheet's grabber, for screen readers. */
  resize?: string;
  /** The search field of a long `Select` list, and the start of a
   * `ListDetailPage` search field's default name ("Search <title>"). */
  search?: string;
  /** Empties a `Select` or `DatePicker` that may be left empty ("Clear
   * <field>"). */
  clear?: string;
  /** Acknowledges an `AlertDialog.alert`. */
  ok?: string;
  /** Leaves a form and drops what was typed. */
  discard?: string;
  /** A placeholder while content loads, for screen readers. */
  loading?: string;
  /** The `AppShell`'s list of sections, for screen readers. */
  sections?: string;
  /** Shows the `AppShell`'s sidebar. */
  showSidebar?: string;
  /** Hides the `AppShell`'s sidebar. */
  hideSidebar?: string;
  /** Turns a `DatePicker`'s calendar to the month before. */
  previousMonth?: string;
  /** Turns a `DatePicker`'s calendar to the month after. */
  nextMonth?: string;
  /** A `DatePicker`'s time field (`withTime`). */
  time?: string;
  /** That time field's name for screen readers, with `{field}` where the
   * picker's own label goes ("{field} time"). Left out while `time` is
   * given, it is the picker's label and that word. */
  fieldTime?: string;
  /** Shows what a hidden `TextField` holds (`revealable`), with `{field}`
   * where the field's own label goes ("Show {field}"). */
  showValue?: string;
  /** Hides it again. */
  hideValue?: string;
  /** A `Select` with nothing chosen and no `placeholder`. */
  choose?: string;
  /** A `DatePicker` with no date and no `placeholder`. */
  pickDate?: string;
  /** A `List` or `DataTable` with no rows and no `empty`. */
  empty?: string;
  /** A `Form` field marked `required` that was left empty. */
  required?: string;
  /** A `Form` whose `onSubmit` failed without a message of its own. */
  submitFailed?: string;
  /** A `Form` that brought back what was typed before the App closed. */
  restored?: string;
  /** The detail pane of a `ListDetailPage` before anything is picked. */
  nothingSelected?: string;
  /** What that pane says under it. */
  nothingSelectedDescription?: string;
};

export const DEFAULT_LABELS: Required<LibraryLabels> = {
  back: 'Back',
  cancel: 'Cancel',
  close: 'Close',
  resize: 'Resize',
  search: 'Search',
  clear: 'Clear',
  ok: 'OK',
  discard: 'Discard',
  loading: 'Loading',
  sections: 'Sections',
  showSidebar: 'Show sidebar',
  hideSidebar: 'Hide sidebar',
  previousMonth: 'Previous month',
  nextMonth: 'Next month',
  time: 'Time',
  fieldTime: '{field} time',
  showValue: 'Show {field}',
  hideValue: 'Hide {field}',
  choose: 'Choose',
  pickDate: 'Pick a date',
  empty: 'Nothing here yet.',
  required: 'Fill in this field.',
  submitFailed: 'Could not submit. Try again.',
  restored: 'Restored your unsent changes.',
  nothingSelected: 'Nothing selected',
  nothingSelectedDescription: 'Choose an item to see it here.',
};

const given = signal<() => LibraryLabels>(() => ({}));

/**
 * Gives the library's own words in the App's language: `labels` is read
 * each time one shows, so pass a function that reads the App's
 * translations (`() => ({ cancel: t('common.cancel') })`). Labels it leaves
 * out stay in English.
 */
export function setLabels(labels: () => LibraryLabels): void {
  given.set(labels);
}

/** The label the library shows for `key`, as the App gave it. */
export function label(key: keyof LibraryLabels): string {
  return given()()[key] ?? DEFAULT_LABELS[key];
}

/** The label for `key` with the name of the field it is about. */
export function fieldLabel(
  key: 'showValue' | 'hideValue',
  field: string,
): string {
  // A function, so a `$` in the label stays as written.
  return label(key).replace('{field}', () => field);
}

/** A `DatePicker` time field's name for screen readers, for the picker
 * labelled `field`: the App's `fieldTime`, else its `time` after the
 * picker's label, else English. */
export function fieldTimeLabel(field: string): string {
  const labels = given()();
  const template =
    labels.fieldTime ??
    (labels.time === undefined
      ? DEFAULT_LABELS.fieldTime
      : `{field} ${labels.time}`);
  // A function, so a `$` in the label stays as written.
  return template.replace('{field}', () => field);
}
