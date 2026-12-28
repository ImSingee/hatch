import { signal, untracked } from 'nsh';
import { partPlace } from '../core/links';
import type { AppPartProps } from './AppPart';
import type { Screens } from './screens';

/** The page of a part of an App's details, in the screen that shows it. It
 * says the address here, not in the page: the page's file may still be on its
 * way, and the address would name another page meanwhile. */
export function PartRoute(
  props: Omit<AppPartProps, 'onSlug'> & { AppPart: Screens['AppPart'] },
) {
  const { target } = untracked(() => props);
  /** A link may name the App by its id, or by a slug it has left. */
  const slug = signal(target.slug);
  props.ctx.showsAt(() => partPlace(target.appId, slug(), target));
  return (
    <props.AppPart
      ctx={props.ctx}
      Markdown={props.Markdown}
      target={target}
      onChanged={props.onChanged}
      onPart={props.onPart}
      onApp={props.onApp}
      onSlug={slug.set}
    />
  );
}
