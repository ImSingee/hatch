import { describe, expect, it } from 'vitest';
import { runtimeOutdated } from './runtime-outdated';

describe('runtimeOutdated', () => {
  it('reads the versions of a package built for a newer runtime', () => {
    expect(
      runtimeOutdated(
        'NshError(message: "the package needs runtime 0.8.1 or newer; this runtime is 0.7.0")',
      ),
    ).toEqual({ needs: '0.8.1', runtime: '0.7.0' });
  });

  it('leaves every other refusal alone', () => {
    expect(runtimeOutdated('revoked: release key k1')).toBeNull();
    expect(
      runtimeOutdated(
        'app `dev.hatch.app.x` build 3 is older than build 4, which was accepted before',
      ),
    ).toBeNull();
  });
});
