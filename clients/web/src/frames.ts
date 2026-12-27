/** Calls `hear` with `doc` and with each document of its own origin inside
 * it, now and as they load: a web widget runs in a frame of its page. A frame
 * keeps its window through the documents it loads, so it is the document that
 * tells whether one was met. */
export function eachDocument(
  doc: Document,
  hear: (doc: Document) => void,
): void {
  const met = new WeakSet<Document>();
  const meet = (one: Document) => {
    if (met.has(one)) return;
    met.add(one);
    hear(one);
    // `load` does not bubble, but it is captured.
    one.addEventListener('load', ({ target }) => into(target), true);
    for (const frame of one.querySelectorAll('iframe')) into(frame);
  };
  const into = (target: EventTarget | null) => {
    const { contentDocument } = target as Partial<HTMLIFrameElement>;
    if (contentDocument) meet(contentDocument);
  };
  meet(doc);
}
