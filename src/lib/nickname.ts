/** The rule for a user's nickname, shared by the profile form and the RPC. */
import { z } from 'zod';
import type { PlainTranslationKey } from '~i18n';

export const nicknameSchema = z
  .string()
  .trim()
  .min(1, 'account.profile.nicknameRequired' satisfies PlainTranslationKey);
