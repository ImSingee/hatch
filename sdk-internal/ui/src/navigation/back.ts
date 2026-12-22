/**
 * Android's system back for a page that closes without a `NavStack`
 * (`ListDetailPage`'s item on a phone). NSH asks `BackHandler`'s listeners
 * before it pops a stack, so such a page first makes sure that nothing
 * inside it still goes back: a stack's pushed page, or another such page.
 */
import { context, effect, platform } from 'nsh';
import { BackHandler } from 'nsh/mobile';

type BackScope = {
  /** Says that `goesBack` answers for something inside the page. */
  add(goesBack: () => boolean): () => void;
};

export const BackScopeContext = context<BackScope | null>(null);

/** Tells the closable page around the caller, if any, when the caller goes
 * back by itself. */
export function claimBack(goesBack: () => boolean): void {
  const scope = BackScopeContext();
  if (scope) effect(() => scope.add(goesBack));
}

/** Closes a page on the system's back while `open`; returns the scope to
 * give what is inside it. */
export function closeOnBack(open: () => boolean, close: () => void): BackScope {
  const inside = new Set<() => boolean>();
  claimBack(open);
  effect(() => {
    if (platform.os !== 'android' || !open()) return;
    return BackHandler.on('press', () => {
      for (const goesBack of inside) if (goesBack()) return false;
      close();
      return true;
    });
  });
  return {
    add(goesBack) {
      inside.add(goesBack);
      return () => void inside.delete(goesBack);
    },
  };
}
