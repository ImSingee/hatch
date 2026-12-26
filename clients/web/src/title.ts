/** The browser tab's title: the App's that shows, else the screen's. */

export type PageTitle = {
  /** What the platform UI names its screen. */
  screen(title: string): void;
  /** The title of the App on screen, `null` while none is. */
  app(title: string | null): void;
};

export function createTitle(doc: Document = document): PageTitle {
  let screen = '';
  let app: string | null = null;
  const write = () => {
    doc.title = app || screen || 'Hatch';
  };
  return {
    screen(title) {
      screen = title;
      write();
    },
    app(title) {
      if (title === app) return;
      app = title;
      write();
    },
  };
}
