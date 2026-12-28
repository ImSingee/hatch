/** Markdown an App's author wrote. A file of its own: it brings the part of
 * NSH's engine that draws Markdown, which most parts of an App do without
 * (`docs/web-ui.md`). */
import { t } from 'nsh/i18n';
import { Toast } from '@hatch/ui';
import { MarkdownDocument } from '@hatch/ui/surfaces';
import { markdownLink } from '../core/links';
import { errorText, isCancelled } from './context';
import type { Ctx } from './context';

export function AppMarkdown(props: { ctx: Ctx; text: string }) {
  const { ctx } = props;
  const open = (address: string) => {
    const link = markdownLink(address, ctx.instance.origin);
    if (!link) Toast.error(t('appDocs.linkFailed'), t('appDocs.linkBlocked'));
    else if ('path' in link) ctx.openHere(link.path);
    else
      ctx.openUrl(link.url).catch((error: unknown) => {
        if (!isCancelled(error))
          Toast.error(t('appDocs.linkFailed'), errorText(error));
      });
  };
  return <MarkdownDocument onLinkPress={open}>{props.text}</MarkdownDocument>;
}
