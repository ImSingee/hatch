/** What the parts of the AI providers page share: words, and a dialog with a
 * form of its own for each opening. */
import { effect, locale, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import { Dialog, Each, signal } from '@hatch/ui';
import { UiError } from '../core/errors';
import { catalogProviderOf } from '../core/providers';
import type { ApiType, ProviderPreset } from '../core/providers';
import { errorText } from './context';
import type { Read } from './read';

/** The providers the catalog knows. */
export type Presets = Read<ProviderPreset[]>;

/** Whose entry of the catalog it is: several have the same model, with other
 * limits. */
export function catalogProviderName(presets: Presets, ref: string): string {
  const id = catalogProviderOf(ref);
  return presets.value()?.find((one) => one.id === id)?.name ?? id;
}

const API_TYPE_NAME: Record<ApiType, string> = {
  'anthropic-messages': 'Anthropic Messages',
  'openai-responses': 'OpenAI Responses',
  'openai-completions': 'OpenAI Chat Completions',
};

export const apiTypeName = (apiType: ApiType): string => API_TYPE_NAME[apiType];

/** What Hatch adds to the base URL. */
export function baseUrlHint(apiType: ApiType): string {
  switch (apiType) {
    case 'anthropic-messages':
      return t('providers.form.hintAnthropic');
    case 'openai-responses':
      return t('providers.form.hintResponses');
    case 'openai-completions':
      return t('providers.form.hintCompletions');
  }
}

export const numberText = (value: number): string =>
  new Intl.NumberFormat(locale()).format(value);

/** Tokens the way models are described: 1M, 1.5M, 200K, 8,192. */
export function tokensText(tokens: number): string {
  if (tokens >= 1_000_000)
    return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (tokens >= 10_000) return `${Math.round(tokens / 1000)}K`;
  return numberText(tokens);
}

/** Why something failed, with the provider's own words where it gave any. */
export function providerErrorText(error: unknown): string {
  const refusal = error instanceof UiError ? error.refusal : null;
  if (!refusal) return errorText(error);
  const { details, status } = refusal;
  return `${errorText(error)} ${
    details
      ? t('providers.refusedDetails', { status, details })
      : t('providers.refused', { status })
  }`;
}

/** The form a `FormDialog` shows says when a press beside the window would
 * lose something. */
export type Hold = (held: boolean) => void;

/**
 * A dialog about one thing. `of: null`: closed; what it was about stays while
 * the window leaves, and each opening makes its content anew.
 */
export function FormDialog<T extends object>(props: {
  of: T | null;
  title: (of: T) => string;
  description?: (of: T) => string;
  size?: 'sm' | 'md' | 'lg';
  onClose: () => void;
  children: (of: T, hold: Hold) => JSX.Element;
}) {
  const shown = signal<T | null>(null);
  const held = signal(false);
  effect(() => {
    const { of } = props;
    if (of)
      untracked(() => {
        shown.set(of);
        held.set(false);
      });
  });
  const said = (text?: (of: T) => string) => {
    const of = shown();
    return of && text ? text(of) : undefined;
  };
  return (
    <Dialog
      open={props.of !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      locked={held()}
      size={props.size}
      title={said(props.title) ?? ''}
      description={said(props.description)}
    >
      <Each of={shown() ? [shown() as T] : []}>
        {(of) => untracked(() => props.children(of(), held.set))}
      </Each>
    </Dialog>
  );
}
