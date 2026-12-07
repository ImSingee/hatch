/**
 * Reading NSH capability grants, as the instance's build and the native
 * cores do (`scripts/grant.ts`, `PlatformUiCheck` in Swift and Kotlin): the
 * vectors below are the cores' too.
 */
import { describe, expect, it } from 'vitest';
import { grantExcess, sameGrant } from '../scripts/grant';
import { platformUiCapabilities } from '../scripts/prepare';

const GRANT = {
  network: { hosts: ['*'], http: [] },
  process: { execute: [], exit: false, env: [] },
  fs: { read: [], write: [] },
  statusBar: false,
  clipboard: false,
  picker: true,
  host: ['hatch.host.hello', 'hatch.theme.get'],
  openUrl: { schemes: ['https', 'http', 'mailto'] },
};

/** `[declared, the first path it exceeds GRANT at, or null]`. */
const VECTORS: [unknown, string | null][] = [
  [GRANT, null],
  // Spelled as `nsh publish` writes it: absent leaves are empty.
  [
    { network: { hosts: ['*'] }, host: ['hatch.host.hello'], picker: true },
    null,
  ],
  [{ fs: { read: [] }, process: { exit: false } }, null],
  [{ network: { hosts: ['instance.example.test'] } }, null],
  [{ clipboard: true }, 'clipboard'],
  [{ statusBar: true }, 'statusBar'],
  [{ fs: { read: ['/'] } }, 'fs.read'],
  [{ process: { execute: ['sh'] } }, 'process.execute'],
  [{ host: ['hatch.host.hello', 'hatch.rpc'] }, 'host'],
  [{ openUrl: { schemes: ['https', 'file'] } }, 'openUrl.schemes'],
  // A section grants by being there, even empty.
  [{ webview: {} }, 'webview'],
  [{ webview: { hosts: [] } }, 'webview'],
  [{ webview: { hosts: [], runtimeOrigin: true } }, 'webview'],
  // No declaration at all allows everything.
  [null, 'capabilities'],
  [[], 'capabilities'],
];

describe('the platform UI grant', () => {
  it('names the first thing a declaration allows beyond the grant', () => {
    for (const [declared, excess] of VECTORS)
      expect([declared, grantExcess(declared, GRANT)]).toEqual([
        declared,
        excess,
      ]);
    // A `*` in a declaration is covered only by a `*`.
    expect(
      grantExcess(
        { network: { hosts: ['*'] } },
        { network: { hosts: ['instance.example.test'] } },
      ),
    ).toBe('network.hosts');
    expect(
      grantExcess(
        { webview: { hosts: [], runtimeOrigin: true } },
        { webview: { hosts: [] } },
      ),
    ).toBe('webview.runtimeOrigin');
  });

  it('reads two spellings of one grant as the same', () => {
    expect(
      sameGrant(
        { webview: { runtimeOrigin: true, input: false } },
        { webview: { hosts: [], runtimeOrigin: true } },
      ),
    ).toBe(true);
    expect(sameGrant({ webview: {} }, {})).toBe(false);
    expect(sameGrant(platformUiCapabilities(), platformUiCapabilities())).toBe(
      true,
    );
  });
});
