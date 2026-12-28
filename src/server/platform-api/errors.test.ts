/**
 * Public RPC errors carry stable codes: a domain error with a code of its
 * own reaches the CLI as that code, never as its bare HTTP status.
 */
import { describe, expect, it, vi } from 'vitest';
import { PublicErrorSchema } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/error_pb';
import { ProviderListRefusedSchema } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/provider_pb';

// Run credentials (and their database) play no part here.
vi.mock('~server/agent-runner/run-auth', () => ({
  RunTokenError: class RunTokenError extends Error {},
}));

const { AppError } = await import('../errors');
const { publicError } = await import('./errors');

describe('public RPC error codes', () => {
  it('reports a commit that is not on master by its own code', () => {
    const error = publicError(
      new AppError('Cannot deploy app "a": commit c is not on master.', 409, {
        code: 'deployments.commitNotOnMaster',
      }),
    );
    expect(error.findDetails(PublicErrorSchema)[0]).toMatchObject({
      code: 'COMMIT_NOT_ON_MASTER',
      httpStatus: 409,
    });
    expect(error.rawMessage).toMatch(/is not on master/);
  });

  it.each([
    ['deployment.nameTooLong', 'DEPLOYMENT_APP_NAME_TOO_LONG'],
    ['deployment.artifactMismatch', 'DEPLOYMENT_ARTIFACT_MISMATCH'],
  ])('says why a version cannot be restored: %s', (domain, code) => {
    const error = publicError(new AppError('No.', 409, { code: domain }));
    expect(error.findDetails(PublicErrorSchema)[0]).toMatchObject({
      code,
      httpStatus: 409,
    });
  });

  it("carries a provider's own refusal, which a client shows as it is", () => {
    const refused = (details: string) =>
      publicError(
        new AppError(`Refused (401): ${details}`, 400, {
          code: 'providers.remoteListRefused',
          params: { status: 401, details },
        }),
      );
    const error = refused('invalid x-api-key');
    expect(error.findDetails(PublicErrorSchema)[0]).toMatchObject({
      code: 'PROVIDER_LIST_REFUSED',
      httpStatus: 400,
    });
    expect(error.findDetails(ProviderListRefusedSchema)[0]).toMatchObject({
      status: 401,
      details: 'invalid x-api-key',
    });
    expect(
      refused('-').findDetails(ProviderListRefusedSchema)[0]?.details,
    ).toBe('');
  });

  it('tells an answer that is no model list from a wrong request', () => {
    for (const code of [
      'providers.remoteListNotJson',
      'providers.remoteListNoData',
      'providers.remoteListTooLarge',
    ])
      expect(
        publicError(new AppError('No list.', 400, { code })).findDetails(
          PublicErrorSchema,
        )[0],
      ).toMatchObject({ code: 'PROVIDER_LIST_UNUSABLE', httpStatus: 400 });
  });

  it('keeps other conflicts generic', () => {
    expect(
      publicError(new AppError('Busy.', 409)).findDetails(PublicErrorSchema)[0]
        ?.code,
    ).toBe('CONFLICT');
  });
});
