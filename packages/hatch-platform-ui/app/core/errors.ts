/**
 * Failures the screens tell apart. `code` is stable; the screens translate
 * it, never the message, which is for logs.
 */
export type UiErrorCode =
  /** No answer: offline, refused, timed out. */
  | 'network'
  /** The instance refused the token: the host signs in again. */
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  /** No App offers a widget of the dashboard that was saved any more. */
  | 'widget_unavailable'
  /** The instance is older than what was asked of it: it has no such
   * call. */
  | 'outdated'
  /** The instance refused the request as it was. */
  | 'invalid'
  /** The instance answered something the UI cannot read. */
  | 'invalid_response'
  /** A run request whose answer was lost: the run may have started. */
  | 'ambiguous_run'
  /** The request is larger than the instance takes. */
  | 'too_large'
  /** The instance takes no more of these for now. */
  | 'too_many'
  /** The instance does not answer for an App's Data Tables now: a deployment
   * is changing them. Nothing was done. */
  | 'tables_busy'
  /** The event stream broke off; reconnect to resume. */
  | 'stream_interrupted'
  | 'cancelled'
  /** The instance has no model for a new message. */
  | 'no_model'
  /** The instance no longer offers the model a message named. */
  | 'model_unavailable'
  /** The model a message named no longer offers its thinking level. */
  | 'level_unavailable'
  /** The user's current password was not the one they typed. */
  | 'password_incorrect'
  /** The user signs in some other way and has no password. */
  | 'password_not_set'
  /** The page or App picked as the homepage is gone. */
  | 'homepage_unavailable'
  /** Another theme of the library has the name. */
  | 'theme_name_taken'
  /** `ValidateTheme` says why. */
  | 'theme_invalid'
  | 'theme_library_full'
  /** The theme to delete is the user's own. */
  | 'theme_active'
  /** The user gave the theme to delete to an App. */
  | 'theme_used_by_app'
  /** The AI provider has the model already. */
  | 'provider_model_exists'
  /** The API type cannot make pictures, and the provider has models for it. */
  | 'provider_has_image_models'
  /** A test needs a chat model that is on. */
  | 'provider_needs_chat_model'
  /** The AI provider did not answer the instance. */
  | 'provider_unreachable'
  /** The instance has no Tailscale program. */
  | 'tailscale_unavailable'
  /** No Builder is online to build a commit. */
  | 'builder_offline'
  /** A later restore took the commit off the App's history. */
  | 'commit_gone'
  /** Push was turned off on the device itself. */
  | 'device_push_off'
  /** The Agent has no model to answer with. */
  | 'agent_no_model'
  /** The file is no key of Apple's push service. */
  | 'apns_key_invalid'
  /** The App's name in the version is longer than the instance takes now. */
  | 'version_name_too_long'
  /** What the version was built into is not what was released. */
  | 'version_files_changed'
  /** The AI provider refused to list its models (`refusal`). */
  | 'provider_list_refused'
  /** It answered, though not with a list of models. */
  | 'provider_list_unusable'
  /** No app on the device opened a link. */
  | 'link_not_opened'
  | 'download_not_started'
  /** The instance answered with a redirect, which a request never follows:
   * it would carry the token to another address. */
  | 'redirect_blocked'
  | 'server';

export type ProviderRefusal = { status: number; details: string };

export class UiError extends Error {
  constructor(
    readonly code: UiErrorCode,
    message: string,
    readonly status?: number,
    /** `widget_unavailable`: the ids of the widgets, as the request had them. */
    readonly widgets: readonly string[] = [],
    /** `provider_list_refused`: what the provider answered, in its own words;
     * `details: ''`: it gave none. */
    readonly refusal: ProviderRefusal | null = null,
    /** The instance itself answered so, and named a code: not a proxy, nor a
     * failure on the way. */
    readonly own: boolean = false,
  ) {
    super(message);
    this.name = 'UiError';
  }
}

/** How long what follows the instance waits after a refusal (401) for the
 * host's new token before it asks again with the one it has: the host keeps
 * a session whose refusal was not the instance's own (a reverse proxy's). */
export const REFUSED_RETRY_MS = 30_000;

/** The instance refused `token`, the one the request carried (`null`: the
 * browser's cookie, which may be another one the next time): a caller
 * that sees a newer token can try again at once. */
export class UnauthenticatedError extends UiError {
  constructor(readonly token: string | null) {
    super('unauthenticated', 'Sign in again.', 401);
  }
}

/** Whether the instance may have done what was asked although it failed: no
 * answer, one that could not be read, or a failure on the way, a proxy's
 * too. */
export const mayBeDone = (error: unknown): boolean =>
  !(error instanceof UiError) ||
  error.code === 'network' ||
  error.code === 'invalid_response' ||
  error.code === 'server';

/** The code of a Connect error (`{ code: "not_found" }`), a run route's
 * `Hatch-Error-Code`, or the HTTP status. */
export function errorCodeOf(
  status: number,
  connectCode?: unknown,
  publicCode?: string,
): UiErrorCode {
  switch (publicCode) {
    // Connect answers both with one code and one HTTP status, 429.
    case 'PAYLOAD_TOO_LARGE':
      return 'too_large';
    case 'TOO_MANY_REQUESTS':
      return 'too_many';
    case 'DASHBOARD_WIDGET_UNAVAILABLE':
      return 'widget_unavailable';
    case 'PASSWORD_INCORRECT':
      return 'password_incorrect';
    case 'PASSWORD_NOT_SET':
      return 'password_not_set';
    case 'HOMEPAGE_UNAVAILABLE':
      return 'homepage_unavailable';
    case 'THEME_NAME_TAKEN':
      return 'theme_name_taken';
    case 'THEME_INVALID':
      return 'theme_invalid';
    case 'THEME_LIBRARY_FULL':
      return 'theme_library_full';
    case 'THEME_ACTIVE':
      return 'theme_active';
    case 'THEME_USED_BY_APP':
      return 'theme_used_by_app';
    case 'PROVIDER_MODEL_EXISTS':
      return 'provider_model_exists';
    case 'PROVIDER_HAS_IMAGE_MODELS':
      return 'provider_has_image_models';
    case 'PROVIDER_NEEDS_CHAT_MODEL':
      return 'provider_needs_chat_model';
    case 'PROVIDER_UNREACHABLE':
      return 'provider_unreachable';
    case 'BUILDER_OFFLINE':
    case 'BUILDER_UNAVAILABLE':
      return 'builder_offline';
    case 'COMMIT_NOT_ON_MASTER':
      return 'commit_gone';
    case 'NOTIFICATION_DEVICE_PUSH_OFF':
      return 'device_push_off';
    case 'NOTIFICATION_AGENT_NO_MODEL':
      return 'agent_no_model';
    case 'APNS_KEY_INVALID':
      return 'apns_key_invalid';
    case 'DEPLOYMENT_APP_NAME_TOO_LONG':
      return 'version_name_too_long';
    case 'DEPLOYMENT_ARTIFACT_MISMATCH':
      return 'version_files_changed';
    case 'TAILSCALE_UNAVAILABLE':
      return 'tailscale_unavailable';
    case 'PROVIDER_LIST_REFUSED':
      return 'provider_list_refused';
    case 'PROVIDER_LIST_UNUSABLE':
      return 'provider_list_unusable';
  }
  switch (connectCode) {
    case 'agent.modelUnavailable':
      return 'model_unavailable';
    case 'agent.thinkingLevelUnsupported':
      return 'level_unavailable';
    case 'unauthenticated':
      return 'unauthenticated';
    case 'permission_denied':
      return 'forbidden';
    case 'not_found':
      return 'not_found';
    case 'aborted':
    case 'already_exists':
    case 'failed_precondition':
      return 'conflict';
    case 'invalid_argument':
    case 'out_of_range':
      return 'invalid';
    case 'unavailable':
    case 'deadline_exceeded':
      return 'network';
  }
  if (status === 401) return 'unauthenticated';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 413) return 'too_large';
  if (status === 429) return 'too_many';
  if (status === 400 || status === 422) return 'invalid';
  return 'server';
}

/** The request was aborted on purpose: nothing to show. */
export function isCancelled(error: unknown): boolean {
  return error instanceof UiError && error.code === 'cancelled';
}

export function linkNotOpened(): UiError {
  return new UiError('link_not_opened', 'No app opened the link.');
}

export function downloadNotStarted(): UiError {
  return new UiError('download_not_started', 'The host began no download.');
}

export function abortError(): UiError {
  return new UiError('cancelled', 'Cancelled.');
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}
