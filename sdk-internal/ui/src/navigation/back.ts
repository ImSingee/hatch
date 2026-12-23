/**
 * Going back without a page's own button. Android's system back, for a page
 * that closes without a `NavStack` (`ListDetailPage`'s item on a phone): NSH
 * asks `BackHandler`'s listeners before it pops a stack, so such a page
 * first makes sure that nothing inside it still goes back: a stack's pushed
 * page, or another such page. And a desktop shell's menu (`goBack`).
 */
import { cleanup, context, effect, platform, untracked } from 'nsh';
import { BackHandler } from 'nsh/mobile';
import { overlayShown } from '../core/overlay';

type BackScope = {
  /** Says that `goesBack` answers for something inside the page. */
  add(goesBack: () => boolean): () => void;
};

export const BackScopeContext = context<BackScope | null>(null);

/** Everything that goes back, a page before what is inside it. */
const claims = new Set<{ goesBack: () => boolean; back: () => void }>();

/** Tells the closable page around the caller, if any, and `goBack` when the
 * caller goes back by itself: `back` does it. Call it before what is inside
 * the caller is made. */
export function claimBack(goesBack: () => boolean, back: () => void): void {
  const scope = BackScopeContext();
  if (scope) effect(() => scope.add(goesBack));
  const claim = { goesBack, back };
  claims.add(claim);
  cleanup(() => void claims.delete(claim));
}

/**
 * Goes back as the back button of the page on screen does; whether there was
 * anything to go back to. Under a dialog or a sheet nothing moves.
 */
export function goBack(): boolean {
  if (overlayShown()) return false;
  const claim = [...claims].findLast((one) => untracked(one.goesBack));
  claim?.back();
  return claim !== undefined;
}

/** Closes a page on the system's back while `open`; returns the scope to
 * give what is inside it. */
export function closeOnBack(open: () => boolean, close: () => void): BackScope {
  const inside = new Set<() => boolean>();
  claimBack(open, close);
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
