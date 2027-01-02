/**
 * The Desk's type on a phone, for the class strings the iOS and Android looks
 * share with Apps: each system text style and weight by the step of the Desk
 * that reads the same. Nunito is lighter than SF Pro and Roboto at the same
 * number, so every weight goes one step up. Pure rules, with no `nsh` import.
 */

/** iOS's and Material's text styles, as the Desk's sizes. One that is not
 * here keeps its size. */
const SIZE: Record<string, string> = {
  'text-ios-title-1': 'text-title',
  'text-m3-headline-lg': 'text-ios-large-title',
  'text-m3-headline-md': 'text-title',
  'text-m3-headline-sm': 'text-ios-title-2',
  'text-m3-title-lg': 'text-ios-title-2',
  'text-m3-title-md': 'text-ios-body',
  'text-m3-title-sm': 'text-ios-footnote',
  'text-m3-body-lg': 'text-body-lg',
  'text-m3-body-md': 'text-ios-footnote',
  'text-m3-body-sm': 'text-ios-caption',
  'text-m3-label-lg': 'text-ios-subhead',
  'text-m3-label-md': 'text-ios-caption',
  'text-m3-label-sm': 'text-ios-caption-2',
};

const WEIGHT: Record<string, string> = {
  'font-regular': 'font-body',
  'font-medium': 'font-strong',
  'font-semibold': 'font-label',
  'font-bold': 'font-heading',
};

/** Material's titles are regular or medium: on the Desk a title is heavy. */
const TITLES = [
  'text-m3-headline-lg',
  'text-m3-headline-md',
  'text-m3-headline-sm',
  'text-m3-title-lg',
];

/** The smallest text, which the Desk sets a weight up. */
const SMALL = ['text-ios-caption', 'text-ios-caption-2', 'text-m3-body-sm'];

/** `classes` in the Desk's type. */
export function deskType(classes: string): string {
  const names = classes.split(' ');
  const has = (list: readonly string[]) =>
    names.some((name) => list.includes(name));
  const title = has(TITLES);
  const small = has(SMALL);
  const material = names.some((name) => name.includes('-m3-'));
  return names
    .map((name) => {
      // Running text is a point smaller than a row's or a card's title.
      if (name === 'text-ios-body' && names.includes('font-regular'))
        return 'text-body-lg';
      if (name in WEIGHT) {
        if (title) return 'font-heading';
        if (name === 'font-regular' && small) return 'font-strong';
        // Material's emphasis is its medium weight.
        if (name === 'font-medium' && material) return 'font-label';
        return WEIGHT[name];
      }
      return SIZE[name] ?? name;
    })
    .join(' ');
}

/** The same for a value that holds class strings at any depth. */
export function deskTyped<T>(value: T): T {
  if (typeof value === 'string') return deskType(value) as T;
  if (
    typeof value !== 'object' ||
    value === null ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, deskTyped(entry)]),
  ) as T;
}
