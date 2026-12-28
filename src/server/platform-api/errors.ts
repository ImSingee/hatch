import { Code, ConnectError } from '@connectrpc/connect';
import { create } from '@bufbuild/protobuf';
import { PublicErrorSchema } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/error_pb';
import { DashboardWidgetsUnavailableSchema } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/dashboard_pb';
import { ProviderListRefusedSchema } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/provider_pb';
import { DashboardWidgetsUnavailableError } from '~server/dashboard-errors';
import { AppError } from '~server/errors';
import { RunTokenError } from '~server/agent-runner/run-auth';
import { DataMigrationApprovalRequired } from '~server/apps/data-table/migration-errors';
import { AppManifestValidationError } from '~server/apps/manifest-validation';
import { DeploymentRequestError } from '~server/apps/deployment-errors';
import { ThemeValidationError } from '~server/theme-errors';

const definitions = {
  BAD_REQUEST: [Code.InvalidArgument, 400, 'Invalid request.'],
  APP_MANIFEST_INVALID: [Code.InvalidArgument, 400, 'App manifest is invalid.'],
  THEME_INVALID: [Code.InvalidArgument, 400, 'Theme is invalid.'],
  THEME_NAME_TAKEN: [Code.AlreadyExists, 409, 'Another theme has this name.'],
  THEME_LIBRARY_FULL: [
    Code.Aborted,
    409,
    'The instance keeps no more custom themes. Delete one first.',
  ],
  THEME_ACTIVE: [
    Code.Aborted,
    409,
    'This is your active theme. Activate another one first.',
  ],
  THEME_USED_BY_APP: [
    Code.Aborted,
    409,
    'You gave this theme to an App. Give the App another one first.',
  ],
  UNAUTHORIZED: [Code.Unauthenticated, 401, 'Authentication required.'],
  INVALID_TOKEN: [Code.Unauthenticated, 401, 'Invalid Run credential.'],
  RUN_ENDED: [Code.Unauthenticated, 401, 'Run is no longer live.'],
  SESSION_REQUIRED: [Code.PermissionDenied, 403, 'A user session is required.'],
  FORBIDDEN: [Code.PermissionDenied, 403, 'Cross-origin request denied.'],
  NOT_FOUND: [Code.NotFound, 404, 'Resource not found.'],
  CONFLICT: [Code.Aborted, 409, 'Resource conflict.'],
  APP_SLUG_TAKEN: [Code.AlreadyExists, 409, 'Another App has this slug.'],
  DASHBOARD_CHANGED: [
    Code.Aborted,
    409,
    'The dashboard changed since this revision. Read it again and redo the change.',
  ],
  DASHBOARD_WIDGET_UNAVAILABLE: [
    Code.Aborted,
    409,
    'A dashboard widget is no longer available. Leave it out and try again.',
  ],
  RESOURCE_GENERATION_CONFLICT: [
    Code.Aborted,
    409,
    'Resource was deleted or recreated. Fetch its current source.',
  ],
  PAYLOAD_TOO_LARGE: [Code.ResourceExhausted, 413, 'Payload too large.'],
  TOO_MANY_REQUESTS: [Code.ResourceExhausted, 429, 'Too many requests.'],
  UNSUPPORTED_MEDIA_TYPE: [
    Code.InvalidArgument,
    415,
    'Unsupported content type.',
  ],
  INTERNAL_SERVER_ERROR: [Code.Internal, 500, 'Internal server error.'],
  SERVICE_UNAVAILABLE: [Code.Unavailable, 503, 'Service unavailable.'],
  BUILDER_UNAVAILABLE: [
    Code.Aborted,
    409,
    'This platform has no dedicated Builder.',
  ],
  BUILDER_OFFLINE: [
    Code.Aborted,
    409,
    'No Builder has connected to this platform recently.',
  ],
  DEPLOYMENT_NOT_CANCELABLE: [
    Code.Aborted,
    409,
    'The deployment can no longer be canceled.',
  ],
  DEPLOYMENT_NOT_AWAITING_ARTIFACT: [
    Code.Aborted,
    409,
    'The deployment does not accept a build package now.',
  ],
  DEPLOYMENT_APP_NAME_TOO_LONG: [
    Code.Aborted,
    409,
    "The App's name in this version is longer than the platform takes now.",
  ],
  DEPLOYMENT_ARTIFACT_MISMATCH: [
    Code.Aborted,
    409,
    'The files kept for this version are not the ones that were released.',
  ],
  COMMIT_NOT_ON_MASTER: [
    Code.Aborted,
    409,
    'The commit is not on master. Push it, or deploy a commit on master.',
  ],
  APP_NOT_DEPLOYED: [
    Code.FailedPrecondition,
    409,
    'The App has no live deployment.',
  ],
  APP_DATABASE_NOT_PROVISIONED: [
    Code.FailedPrecondition,
    409,
    'The App has no SQL database. Deploy a version with capabilities.database enabled first.',
  ],
  APP_NOT_NATIVE: [
    Code.FailedPrecondition,
    409,
    'The live deployment has no native frontend.',
  ],
  APP_PACKAGE_UNAVAILABLE: [
    Code.FailedPrecondition,
    409,
    'The live deployment has no native package. Deploy the App again.',
  ],
  PLATFORM_UI_UNAVAILABLE: [
    Code.FailedPrecondition,
    409,
    'This instance has no usable platform UI package.',
  ],
  PLATFORM_UI_CHANGED: [
    Code.Aborted,
    409,
    'The instance started serving another platform UI build. Try again.',
  ],
  SIGNING_KEYS_UNINITIALIZED: [
    Code.FailedPrecondition,
    409,
    'This instance has no package signing keys yet.',
  ],
  RELEASE_KEY_NOT_FOUND: [
    Code.NotFound,
    404,
    'This instance has no such release key.',
  ],
  RELEASE_KEY_CHANGED: [
    Code.FailedPrecondition,
    409,
    'The active release key is not the expected one.',
  ],
  RELEASE_KEY_ACTIVE: [
    Code.FailedPrecondition,
    409,
    'The active release key cannot be revoked. Rotate it first.',
  ],
  NATIVE_CAPABILITY_UNKNOWN: [
    Code.InvalidArgument,
    400,
    'No native capability has this id.',
  ],
  NATIVE_CAPABILITY_NOT_DECLARED: [
    Code.FailedPrecondition,
    409,
    "The App's live deployment does not declare this native capability.",
  ],
  NATIVE_CAPABILITY_PARAMS_NOT_DECLARED: [
    Code.InvalidArgument,
    400,
    'The params go beyond what the live deployment declares.',
  ],
  TAILSCALE_UNAVAILABLE: [
    Code.FailedPrecondition,
    409,
    'Tailscale is not included in this installation.',
  ],
  APP_SHORTCUT_OFF: [
    Code.FailedPrecondition,
    409,
    "The App's home-screen page is off.",
  ],
  HOMEPAGE_UNAVAILABLE: [
    Code.FailedPrecondition,
    409,
    'This homepage is no longer available. Choose another page.',
  ],
  LOGIN_SESSION_CURRENT: [
    Code.FailedPrecondition,
    409,
    'The current session cannot be signed out here.',
  ],
  PASSWORD_INCORRECT: [
    Code.FailedPrecondition,
    409,
    'The current password is not correct.',
  ],
  PASSWORD_NOT_SET: [
    Code.FailedPrecondition,
    409,
    'This account has no password.',
  ],
  DEVICE_NOT_REGISTERED: [
    Code.FailedPrecondition,
    409,
    'Register this device for notifications (RegisterDevice) first.',
  ],
  LIVE_ACTIVITY_ENDED: [
    Code.FailedPrecondition,
    409,
    'The Live Activity has ended.',
  ],
  PROVIDER_MODEL_EXISTS: [
    Code.Aborted,
    409,
    'The provider already has this model.',
  ],
  PROVIDER_HAS_IMAGE_MODELS: [
    Code.Aborted,
    409,
    'This API type cannot generate images. Remove the provider’s image models first.',
  ],
  PROVIDER_NEEDS_CHAT_MODEL: [
    Code.Aborted,
    409,
    'Add a chat model to this provider first.',
  ],
  PROVIDER_UNREACHABLE: [
    Code.InvalidArgument,
    400,
    'The provider could not be reached.',
  ],
  PROVIDER_LIST_REFUSED: [
    Code.InvalidArgument,
    400,
    'The provider refused to list its models.',
  ],
  PROVIDER_LIST_UNUSABLE: [
    Code.InvalidArgument,
    400,
    'The provider did not answer with a model list. Check its base URL.',
  ],
  NOTIFICATION_DEVICE_PUSH_OFF: [
    Code.Aborted,
    409,
    'Push was turned off on this device; turn it back on in the Hatch app.',
  ],
  NOTIFICATION_AGENT_NO_MODEL: [
    Code.Aborted,
    409,
    'Add an AI provider with a model before sending answers to the Agent.',
  ],
  APNS_KEY_INVALID: [
    Code.InvalidArgument,
    400,
    'The private key must be the .p8 file Apple gives for an APNs key.',
  ],
  GATEWAY_TIMEOUT: [
    Code.DeadlineExceeded,
    504,
    'SQL operation timed out. Inspect affected data before retrying.',
  ],
} as const;
export type PublicErrorCode = keyof typeof definitions;

/** `AppError.code`s that are public codes too. */
const DOMAIN_CODES = {
  'app.slug.taken': 'APP_SLUG_TAKEN',
  'dashboard.widgetUnavailable': 'DASHBOARD_WIDGET_UNAVAILABLE',
  'deployment.nameTooLong': 'DEPLOYMENT_APP_NAME_TOO_LONG',
  'deployment.artifactMismatch': 'DEPLOYMENT_ARTIFACT_MISMATCH',
  'deployments.commitNotOnMaster': 'COMMIT_NOT_ON_MASTER',
  'ops.database.notProvisioned': 'APP_DATABASE_NOT_PROVISIONED',
  'nativePackages.appNotDeployed': 'APP_NOT_DEPLOYED',
  'nativePackages.appNotNative': 'APP_NOT_NATIVE',
  'nativePackages.unavailable': 'APP_PACKAGE_UNAVAILABLE',
  'platformUi.unavailable': 'PLATFORM_UI_UNAVAILABLE',
  'platformUi.changed': 'PLATFORM_UI_CHANGED',
  'signingKeys.uninitialized': 'SIGNING_KEYS_UNINITIALIZED',
  'signingKeys.releaseKeyNotFound': 'RELEASE_KEY_NOT_FOUND',
  'signingKeys.releaseKeyActive': 'RELEASE_KEY_ACTIVE',
  'signingKeys.activeKeyChanged': 'RELEASE_KEY_CHANGED',
  'nativeGrants.unknownCapability': 'NATIVE_CAPABILITY_UNKNOWN',
  'nativeGrants.notDeclared': 'NATIVE_CAPABILITY_NOT_DECLARED',
  'nativeGrants.paramsNotDeclared': 'NATIVE_CAPABILITY_PARAMS_NOT_DECLARED',
  'appShortcut.off': 'APP_SHORTCUT_OFF',
  'homepage.unavailable': 'HOMEPAGE_UNAVAILABLE',
  'account.currentSessionRevoke': 'LOGIN_SESSION_CURRENT',
  'account.INVALID_PASSWORD': 'PASSWORD_INCORRECT',
  'account.CREDENTIAL_ACCOUNT_NOT_FOUND': 'PASSWORD_NOT_SET',
  'tailscale.unavailable': 'TAILSCALE_UNAVAILABLE',
  'notifications.devicePushOff': 'NOTIFICATION_DEVICE_PUSH_OFF',
  'notifications.agentNoModel': 'NOTIFICATION_AGENT_NO_MODEL',
  'notifications.apnsPrivateKeyInvalid': 'APNS_KEY_INVALID',
  'providers.duplicateModel': 'PROVIDER_MODEL_EXISTS',
  'providers.apiTypeDropsImageModels': 'PROVIDER_HAS_IMAGE_MODELS',
  'providers.noChatModel': 'PROVIDER_NEEDS_CHAT_MODEL',
  'providers.unreachable': 'PROVIDER_UNREACHABLE',
  'providers.remoteListRefused': 'PROVIDER_LIST_REFUSED',
  'providers.remoteListNotJson': 'PROVIDER_LIST_UNUSABLE',
  'providers.remoteListNoData': 'PROVIDER_LIST_UNUSABLE',
  'providers.remoteListTooLarge': 'PROVIDER_LIST_UNUSABLE',
  theme_name_taken: 'THEME_NAME_TAKEN',
  theme_library_full: 'THEME_LIBRARY_FULL',
  theme_active: 'THEME_ACTIVE',
  theme_active_app: 'THEME_USED_BY_APP',
  DEVICE_NOT_REGISTERED: 'DEVICE_NOT_REGISTERED',
  GLANCE_ACTIVITY_ENDED: 'LIVE_ACTIVITY_ENDED',
} as const satisfies Record<string, PublicErrorCode>;

export function publicApiError(code: PublicErrorCode, message?: string) {
  const [connectCode, httpStatus, fallback] = definitions[code];
  return new ConnectError(message ?? fallback, connectCode, undefined, [
    {
      desc: PublicErrorSchema,
      value: create(PublicErrorSchema, { code, httpStatus }),
    },
  ]);
}

/** Preserve declared business errors, never exception text or decoded input. */
export function publicError(
  error: unknown,
  redactDomain = false,
): ConnectError {
  if (error instanceof DataMigrationApprovalRequired)
    return publicApiError(
      'CONFLICT',
      `Destructive Data Table migration requires explicit approval.\nApproval token: ${error.plan.approvalToken}\nInspect schema changes before retrying with --allow-destructive-data-migration and --data-migration-approval-token.`,
    );
  if (error instanceof DeploymentRequestError)
    return publicApiError(error.code, redactDomain ? undefined : error.message);
  // Its message names manifest fields and schema rules, never authored values.
  if (error instanceof AppManifestValidationError)
    return publicApiError(
      'APP_MANIFEST_INVALID',
      redactDomain ? undefined : error.message,
    );
  // Its message names theme keys and colour roles, never other input.
  if (error instanceof ThemeValidationError)
    return publicApiError(
      'THEME_INVALID',
      redactDomain ? undefined : error.message,
    );
  if (error instanceof AppError && error.status === 504)
    return publicApiError('GATEWAY_TIMEOUT');
  if (error instanceof AppError && error.status === 503)
    return publicApiError('SERVICE_UNAVAILABLE');
  if (error instanceof RunTokenError)
    return publicApiError(
      error.code === 'invalid_token' ? 'INVALID_TOKEN' : 'RUN_ENDED',
    );
  if (error instanceof DashboardWidgetsUnavailableError && !redactDomain) {
    const named = publicApiError('DASHBOARD_WIDGET_UNAVAILABLE', error.message);
    named.details.push({
      desc: DashboardWidgetsUnavailableSchema,
      value: create(DashboardWidgetsUnavailableSchema, {
        widgetIds: error.widgetIds,
      }),
    });
    return named;
  }
  if (
    error instanceof AppError &&
    error.code === 'providers.remoteListRefused' &&
    !redactDomain
  ) {
    const refused = publicApiError('PROVIDER_LIST_REFUSED', error.message);
    const details = String(error.params?.details ?? '');
    refused.details.push({
      desc: ProviderListRefusedSchema,
      value: create(ProviderListRefusedSchema, {
        status: Number(error.params?.status ?? 0),
        // `-` is what the Web UI shows for none.
        details: details === '-' ? '' : details,
      }),
    });
    return refused;
  }
  // Domain errors with a stable code of their own keep it, as the Web UI
  // sees it, instead of collapsing into their HTTP status.
  if (error instanceof AppError && error.code && error.code in DOMAIN_CODES)
    return publicApiError(
      DOMAIN_CODES[error.code as keyof typeof DOMAIN_CODES],
      redactDomain ? undefined : error.message,
    );
  if (error instanceof AppError && error.status < 500) {
    const codes: Record<number, PublicErrorCode> = {
      400: 'BAD_REQUEST',
      401: 'UNAUTHORIZED',
      403: 'FORBIDDEN',
      404: 'NOT_FOUND',
      409: 'CONFLICT',
      413: 'PAYLOAD_TOO_LARGE',
      415: 'UNSUPPORTED_MEDIA_TYPE',
      429: 'TOO_MANY_REQUESTS',
    };
    return publicApiError(
      codes[error.status] ?? 'BAD_REQUEST',
      redactDomain ? undefined : error.message,
    );
  }
  if (error instanceof ConnectError) {
    if (error.findDetails(PublicErrorSchema).length) return error;
    // Protovalidate's details contain field paths and rules, not input values.
    if (error.code === Code.InvalidArgument) {
      const safe = publicApiError('BAD_REQUEST');
      safe.details.push(...error.details);
      return safe;
    }
    if (error.code === Code.ResourceExhausted)
      return publicApiError('PAYLOAD_TOO_LARGE');
    if (error.code === Code.Canceled || error.code === Code.DeadlineExceeded)
      return error;
  }
  return publicApiError('INTERNAL_SERVER_ERROR');
}
