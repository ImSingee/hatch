/** Markdown an App's author wrote. */
import { t } from 'nsh/i18n';
import { Toast } from '@hatch/ui';
import { MarkdownDocument } from '@hatch/ui/surfaces';
import { isWebLink } from '../core/announcements';
import { errorText, isCancelled } from './context';
import type { Ctx } from './context';

/** Its links open web pages, and nothing else. */
export function AppMarkdown(props: { ctx: Ctx; text: string }) {
  const { ctx } = props;
  const open = (url: string) => {
    if (!isWebLink(url)) return;
    ctx.openUrl(url).catch((error: unknown) => {
      if (!isCancelled(error))
        Toast.error(t('appDocs.linkFailed'), errorText(error));
    });
  };
  return <MarkdownDocument onLinkPress={open}>{props.text}</MarkdownDocument>;
}
