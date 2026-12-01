import { describe, expect, it } from 'vitest';
import { appBarClearance } from './app-bar';

describe('clearance of the App screen bar', () => {
  it('clears the transparent iOS bar on the App screen', () => {
    // An iPhone's status bar and navigation bar.
    expect(appBarClearance({ overlaid: true, height: 106 })).toBe(106);
    // An iPhone Duo moves the bar's items to its vertical bar: only the
    // status bar is left above the App.
    expect(appBarClearance({ overlaid: true, height: 54 })).toBe(54);
  });

  it('adds nothing where content already starts below the bar', () => {
    // Library and other screens with an opaque bar, which lays their
    // content out below it, such as a dashboard's failed view.
    expect(appBarClearance({ overlaid: false, height: 106 })).toBe(0);
    // Android's App screen hides its toolbar and draws a row instead.
    expect(appBarClearance({ overlaid: false, height: 0 })).toBe(0);
    // An App beside the screen in front sits outside any navigator.
    expect(appBarClearance({ overlaid: false, height: undefined })).toBe(0);
  });
});
