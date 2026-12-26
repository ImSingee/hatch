import { describe, expect, it } from 'vitest';
import { APP_NAME_MAX_LENGTH, APP_SLUG_MAX_LENGTH } from '~/app-identity';
import {
  isValidAppSlug,
  type NormalizedManifest,
  normalizeManifest,
  parseSourceManifest,
  projectAppManifestUrls,
  snapToSupportedSize,
  sourceManifestSchema,
} from './manifest';

describe('Removed Workflow calls', () => {
  const manifest = (workflows: unknown) => ({
    id: 'demo',
    name: 'Demo',
    capabilities: {},
    workflows,
  });

  it('rejects a manifest that still declares Workflow calls', () => {
    expect(() =>
      parseSourceManifest(
        manifest([{ workflow: 'nightly-digest', alias: 'digest' }]),
      ),
    ).toThrow(/workflows is no longer supported.*App tasks/s);
    expect(() => parseSourceManifest(manifest({}))).toThrow(
      /workflows is no longer supported/,
    );
  });

  it('keeps accepting the empty list materialized source JSON carries', () => {
    expect(() => parseSourceManifest(manifest([]))).not.toThrow();
  });
});

describe('App identity limits', () => {
  it('accepts Unicode App names and slugs at the 64-character boundary', () => {
    const name = '😀'.repeat(APP_NAME_MAX_LENGTH);
    const slug = `a${'b'.repeat(APP_SLUG_MAX_LENGTH - 1)}`;

    expect(
      parseSourceManifest({ id: 'demo', name, capabilities: {} }).name,
    ).toBe(name);
    expect(isValidAppSlug(slug)).toBe(true);
  });

  it('rejects App names and slugs above the 64-character boundary', () => {
    expect(() =>
      parseSourceManifest({
        id: 'demo',
        name: '😀'.repeat(APP_NAME_MAX_LENGTH + 1),
        capabilities: {},
      }),
    ).toThrow(/64/);
    expect(isValidAppSlug(`a${'b'.repeat(APP_SLUG_MAX_LENGTH)}`)).toBe(false);
  });
});

describe('App compatibility manifest', () => {
  const manifest = (compatibilityVersion?: unknown) => ({
    id: 'demo',
    name: 'Demo',
    ...(compatibilityVersion === undefined ? {} : { compatibilityVersion }),
    capabilities: {},
  });

  it.each([1, 2, 3])('preserves declared compatibility v%i', (version) => {
    expect(parseSourceManifest(manifest(version)).compatibilityVersion).toBe(
      version,
    );
  });

  it('keeps compatibility absent for deploy-time defaulting', () => {
    expect(
      parseSourceManifest(manifest()).compatibilityVersion,
    ).toBeUndefined();
  });

  it.each([0, -1, 1.5, '2', null])(
    'rejects invalid compatibilityVersion %j',
    (version) => {
      expect(() => parseSourceManifest(manifest(version))).toThrow(
        /compatibilityVersion/,
      );
    },
  );
});

describe('App manifest top-level fields', () => {
  it('accepts retired fields without adding them to normalized manifests', () => {
    const retired = { legacy: true };
    const parsed = parseSourceManifest({
      id: 'demo',
      name: 'Demo',
      version: retired,
      userscripts: retired,
      capabilities: {},
    });

    expect(parsed.version).toEqual(retired);
    expect(parsed.userscripts).toEqual(retired);
    const normalized = normalizeManifest(parsed);
    expect(normalized).not.toHaveProperty('version');
    expect(normalized).not.toHaveProperty('userscripts');
  });

  it('rejects undeclared fields such as a misspelled backend', () => {
    expect(() =>
      parseSourceManifest({
        id: 'demo',
        name: 'Demo',
        capabilities: {},
        backned: { entry: 'backend/main.ts' },
      }),
    ).toThrow(/backned/);
  });
});

describe('frontend runtime manifest', () => {
  const source = (app: Record<string, unknown>) => ({
    id: 'demo',
    name: 'Demo',
    capabilities: { frontend: true },
    app: { entry: 'app/main.tsx', routes: [], ...app },
  });

  it('defaults to the web runtime and records only native ones', () => {
    for (const app of [{}, { runtime: 'web' }]) {
      const parsed = parseSourceManifest(source(app));
      expect(normalizeManifest(parsed).app).not.toHaveProperty('runtime');
    }
    const native = parseSourceManifest(source({ runtime: 'native' }));
    expect(native.app?.runtime).toBe('native');
    expect(normalizeManifest(native).app?.runtime).toBe('native');
  });

  it('rejects unknown runtimes and an HTML page for a native frontend', () => {
    expect(() => parseSourceManifest(source({ runtime: 'nsh' }))).toThrow(
      /app\.runtime must be one of: web, native/,
    );
    expect(() =>
      parseSourceManifest(
        source({ runtime: 'native', html: 'app/index.html' }),
      ),
    ).toThrow(/app\.html applies only to the web runtime/);
  });
});

describe('widget runtime manifest', () => {
  const source = (
    app: Record<string, unknown> | undefined,
    widget: Record<string, unknown>,
  ) => ({
    id: 'demo',
    name: 'Demo',
    capabilities: { frontend: app !== undefined, widgets: true },
    ...(app ? { app: { entry: 'app/main.tsx', routes: [], ...app } } : {}),
    widgets: [
      { id: 'beds', name: 'Beds', entry: 'widgets/beds.tsx', ...widget },
    ],
  });

  it('defaults to web and records only native widgets', () => {
    for (const runtime of [undefined, 'web']) {
      const parsed = parseSourceManifest(source({}, { runtime }));
      expect(parsed.widgets[0]?.runtime).toBe('web');
      expect(normalizeManifest(parsed).widgets[0]).not.toHaveProperty(
        'runtime',
      );
    }
    // A native App keeps web widgets working.
    expect(
      parseSourceManifest(source({ runtime: 'native' }, {})).widgets[0]
        ?.runtime,
    ).toBe('web');
    const native = parseSourceManifest(
      source(
        { runtime: 'native' },
        { runtime: 'native', entry: 'app/widgets/beds.tsx' },
      ),
    );
    expect(normalizeManifest(native).widgets[0]?.runtime).toBe('native');
  });

  it('rejects a native widget outside a native App, naming the widget', () => {
    for (const app of [{}, { runtime: 'web' }]) {
      expect(() =>
        parseSourceManifest(
          source(app, { runtime: 'native', entry: 'app/widgets/beds.tsx' }),
        ),
      ).toThrow(
        /widget "beds" has runtime "native", but app\.runtime is not "native"/,
      );
    }
    // A widget-only App has no native frontend to render it.
    expect(() =>
      parseSourceManifest(
        source(undefined, { runtime: 'native', entry: 'app/widgets/beds.tsx' }),
      ),
    ).toThrow(/widget "beds"/);
  });

  it('takes a native widget entry only from app/, beside the App entry', () => {
    for (const entry of [
      'widgets/beds.tsx',
      'app/widgets/beds.js',
      'app/main.tsx',
      // Other spellings of the App entry, which the registry would import.
      'app/./main.tsx',
      'app//main.tsx',
      // Paths the generated registry cannot import.
      'app/widgets/../widgets/beds.tsx',
      '../app/widgets/beds.tsx',
      'app\\widgets\\beds.tsx',
      'app/__hatch_entry.tsx',
      'app/__hatch_widgets.tsx',
    ]) {
      expect(() =>
        parseSourceManifest(
          source({ runtime: 'native' }, { runtime: 'native', entry }),
        ),
      ).toThrow(/widget "beds"/);
    }
    expect(
      parseSourceManifest(
        source(
          { runtime: 'native' },
          { runtime: 'native', entry: './app/widgets/beds.tsx' },
        ),
      ).widgets[0]?.entry,
    ).toBe('./app/widgets/beds.tsx');
    expect(() =>
      parseSourceManifest(source({ runtime: 'native' }, { runtime: 'html' })),
    ).toThrow(/widget runtime must be one of: web, native/);
  });
});

describe('backend manifest', () => {
  const source = (backend: Record<string, unknown>) => ({
    id: 'demo',
    name: 'Demo',
    capabilities: { backend: true },
    backend: { entry: 'backend/main.ts', ...backend },
  });

  it('preserves runtime selection while old manifests leave it absent', () => {
    const legacy = parseSourceManifest(source({}));
    expect(legacy.backend?.runtime).toBeUndefined();
    expect(normalizeManifest(legacy).backend).not.toHaveProperty('runtime');

    for (const runtime of ['deno-run', 'deno-serve']) {
      const parsed = parseSourceManifest(source({ runtime }));
      expect(parsed.backend?.runtime).toBe(runtime);
      expect(normalizeManifest(parsed).backend?.runtime).toBe(runtime);
    }
    expect(() => parseSourceManifest(source({ runtime: 'node' }))).toThrow(
      /runtime/,
    );
  });

  it('rejects the removed backend assets field instead of stripping it', () => {
    const result = sourceManifestSchema.safeParse(
      source({ assets: ['backend/assets'] }),
    );

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toContainEqual(
      expect.objectContaining({
        code: 'unrecognized_keys',
        keys: ['assets'],
        path: ['backend'],
      }),
    );
  });

  it.each(['backend/assets', 'backend/assets/main.ts'])(
    'rejects the reserved assets directory as backend entry: %s',
    (entry) => {
      expect(() => parseSourceManifest(source({ entry }))).toThrow(
        /reserved.*backend\/assets/,
      );
    },
  );

  it('supports bundle-v1 while legacy normalized manifests omit format', () => {
    const legacy: NormalizedManifest = normalizeManifest(
      parseSourceManifest(source({})),
    );
    const bundled: NormalizedManifest = {
      ...legacy,
      backend: {
        entry: 'backend/main.bundle.js',
        format: 'bundle-v1',
      },
    };

    expect(legacy.backend).toEqual({ entry: 'backend/main.ts' });
    expect(bundled.backend).toEqual({
      entry: 'backend/main.bundle.js',
      format: 'bundle-v1',
    });
  });

  it('preserves blocked, restricted, unrestricted, and legacy policies', () => {
    expect(normalizeManifest(parseSourceManifest(source({}))).backend).toEqual({
      entry: 'backend/main.ts',
    });
    expect(
      normalizeManifest(parseSourceManifest(source({ network: [] }))).backend,
    ).toEqual({ entry: 'backend/main.ts', network: [] });
    expect(
      normalizeManifest(
        parseSourceManifest(
          source({
            network: ['API.EXAMPLE.COM:0443', 'api.example.com:443'],
          }),
        ),
      ).backend,
    ).toEqual({
      entry: 'backend/main.ts',
      network: ['api.example.com:443'],
    });
    expect(
      normalizeManifest(
        parseSourceManifest(source({ network: 'unrestricted' })),
      ).backend,
    ).toEqual({ entry: 'backend/main.ts', network: 'unrestricted' });
  });
});

describe('app capabilities manifest', () => {
  const manifest = (capabilities: Record<string, unknown>) => ({
    id: 'demo',
    name: 'Demo',
    capabilities,
  });

  it('accepts known capabilities and applies their defaults', () => {
    const parsed = parseSourceManifest(manifest({}));

    expect(parsed.capabilities).toMatchObject({
      backend: false,
      frontend: false,
      storage: false,
      kv: false,
    });
  });

  it('accepts and preserves storage: false', () => {
    const parsed = parseSourceManifest(manifest({ storage: false }));
    const normalized = normalizeManifest(parsed);

    expect(parsed.capabilities.storage).toBe(false);
    expect(normalized.capabilities.storage).toBe(false);
    expect(normalized).not.toHaveProperty('storage');
  });

  it('accepts storage for a declared backend', () => {
    const parsed = parseSourceManifest({
      ...manifest({ backend: true, storage: true }),
      backend: { entry: 'backend/main.ts' },
    });
    const normalized = normalizeManifest(parsed);

    expect(parsed.capabilities.storage).toBe(true);
    expect(normalized.capabilities.storage).toBe(true);
    expect(normalized).not.toHaveProperty('storage');
  });

  it('accepts retired userscripts fields as unknown legacy data', () => {
    const capability = { enabled: true };
    const declarations = [{ id: 'legacy-script' }];
    const parsed = parseSourceManifest({
      ...manifest({ userscripts: capability }),
      userscripts: declarations,
    });
    const normalized = normalizeManifest(parsed);

    expect(parsed.capabilities).not.toHaveProperty('userscripts');
    expect(parsed.userscripts).toEqual(declarations);
    expect(normalized.capabilities).not.toHaveProperty('userscripts');
    expect(normalized).not.toHaveProperty('userscripts');
  });

  it('requires both the backend capability and backend entry for storage', () => {
    expect(() =>
      parseSourceManifest({
        ...manifest({ storage: true }),
        backend: { entry: 'backend/main.ts' },
      }),
    ).toThrow(/storage requires capabilities\.backend and backend\.entry/);
    expect(() =>
      parseSourceManifest(manifest({ backend: true, storage: true })),
    ).toThrow(/storage requires capabilities\.backend and backend\.entry/);
  });

  it('rejects unknown capability fields', () => {
    expect(() =>
      parseSourceManifest(manifest({ backend: true, madeUp: true })),
    ).toThrow(/madeUp/);
  });
});

describe('app route manifest', () => {
  const parseRoutes = (routes?: unknown[]) =>
    normalizeManifest(
      parseSourceManifest({
        id: 'demo',
        name: 'Demo',
        capabilities: { frontend: true },
        app: {
          entry: 'app/main.tsx',
          ...(routes === undefined ? {} : { routes }),
        },
      }),
    ).app?.routes;

  it('normalizes static and dynamic route metadata', () => {
    expect(
      parseRoutes([
        { path: '/', description: 'Overview' },
        { path: '/projects/$projectId', description: 'Project details' },
      ]),
    ).toEqual([
      { path: '/', description: 'Overview' },
      { path: '/projects/$projectId', description: 'Project details' },
    ]);
  });

  it('defaults routes to an empty list for existing manifests', () => {
    expect(parseRoutes()).toEqual([]);
  });

  it('projects every legacy URL from current identity without mutation', () => {
    const normalized = normalizeManifest(
      parseSourceManifest({
        id: '01internalid',
        name: 'Demo',
        capabilities: { frontend: true },
        app: { entry: 'app/main.tsx' },
      }),
    );
    const stored: NormalizedManifest = {
      ...normalized,
      capabilities: {
        ...normalized.capabilities,
        webhook: true,
      },
      app: { url: '/api/apps/legacy-id/app/', routes: [] },
      widgets: [
        {
          id: 'summary',
          name: 'Summary',
          url: '/api/apps/legacy-id/widget/summary',
          defaultSize: { w: 4, h: 3 },
          supportedSizes: [],
        },
      ],
      rpc: {
        url: '/api/apps/legacy-id/rpc',
        service: 'demo.v1.DemoService',
      },
      kv: { url: '/api/apps/legacy-id/kv' },
      dataTable: { url: '/api/apps/legacy-id/data' },
      webhook: { url: '/api/hooks/01internalid', auth: 'platform' },
    };
    const before = structuredClone(stored);

    const projected = projectAppManifestUrls(
      stored,
      '01authoritativeid',
      'friendly-demo',
    );

    expect(projected.app?.url).toBe('/app/friendly-demo');
    expect(projected.widgets[0]?.url).toBe(
      '/api/app/01authoritativeid/widget/summary',
    );
    expect(projected.rpc?.url).toBe('/api/app/01authoritativeid/rpc');
    expect(projected.kv?.url).toBe('/api/app/01authoritativeid/kv');
    expect(projected.dataTable?.url).toBe('/api/app/01authoritativeid/data');
    expect(projected.webhook).toEqual({
      url: '/api/app/01authoritativeid/hook',
      auth: 'platform',
    });
    expect(stored).toEqual(before);
  });

  it.each([
    '.hatch/app.tsx',
    '.HATCH/app.tsx',
    'app/.hatch/main.tsx',
    'app\\.hatch\\main.tsx',
  ])(
    'rejects entries inside the platform-owned .hatch directory: %s',
    (entry) => {
      expect(() =>
        parseSourceManifest({
          id: 'demo',
          name: 'Demo',
          capabilities: { frontend: true },
          app: { entry },
        }),
      ).toThrow(/platform-owned.*\.hatch/);
    },
  );

  it('rejects duplicate route paths', () => {
    expect(() =>
      parseRoutes([
        { path: '/settings', description: 'Settings' },
        { path: '/settings', description: 'Other settings' },
      ]),
    ).toThrow(/duplicate app route path/);
  });

  it('rejects relative paths and empty or multiline descriptions', () => {
    expect(() =>
      parseRoutes([{ path: 'settings', description: 'Settings' }]),
    ).toThrow(/route path must start/);
    expect(() => parseRoutes([{ path: '/', description: '' }])).toThrow(
      /description/,
    );
    expect(() => parseRoutes([{ path: '/', description: '   ' }])).toThrow(
      /must not be blank/,
    );
    expect(() =>
      parseRoutes([{ path: '/', description: 'Home\nroute' }]),
    ).toThrow(/must not contain line breaks/);
  });
});

describe('keyboard manifest', () => {
  const parse = (
    keyboard: unknown,
    capabilities: object = { frontend: true },
  ) =>
    normalizeManifest(
      parseSourceManifest({
        id: 'demo',
        name: 'Demo',
        capabilities,
        app: { entry: 'app/main.tsx' },
        keyboard,
      }),
    ).keyboard;

  it('stores reserved chords in canonical spelling', () => {
    expect(
      parse({ reserve: ['Mod + K', 'cmd+Option+Shift+P', 'ctrl+esc'] }),
    ).toEqual({ reserve: ['mod+k', 'meta+alt+shift+p', 'ctrl+escape'] });
  });

  it('records nothing when no chord is reserved, as on old deployments', () => {
    expect(parse(undefined)).toBeUndefined();
    expect(parse({})).toBeUndefined();
    expect(parse({ reserve: [] })).toBeUndefined();
  });

  const issues = (
    keyboard: unknown,
    capabilities: object = { frontend: true },
  ) => {
    const result = sourceManifestSchema.safeParse({
      id: 'demo',
      name: 'Demo',
      capabilities,
      ...('frontend' in capabilities
        ? { app: { entry: 'app/main.tsx' } }
        : { backend: { entry: 'backend/main.ts' } }),
      keyboard,
    });
    return result.success
      ? []
      : result.error.issues.map(({ path, message }) => ({ path, message }));
  };

  it('rejects chords a platform shortcut could never use', () => {
    const invalid = [
      'K',
      'shift+K',
      'mod+',
      'mod+hyper+K',
      'mod+ä',
      'mod+__proto__+k',
      'mod+constructor',
    ];
    expect(invalid.map((chord) => issues({ reserve: [chord] }))).toEqual(
      invalid.map(() => [
        { path: ['keyboard', 'reserve', 0], message: expect.any(String) },
      ]),
    );
  });

  it('rejects the same chord spelled twice', () => {
    expect(issues({ reserve: ['mod+K', 'Mod+k'] })).toEqual([
      {
        path: ['keyboard', 'reserve', 1],
        message: 'duplicate reserved shortcut "mod+k"',
      },
    ]);
  });

  it('requires a page or widget to receive the keys', () => {
    expect(issues({ reserve: ['mod+K'] }, { backend: true })).toEqual([
      {
        path: ['keyboard', 'reserve'],
        message: expect.stringMatching(/requires capabilities\.frontend/),
      },
    ]);
  });
});

describe('capability entry contracts', () => {
  it.each([
    [{ frontend: true }, /app\.entry is not declared/],
    [{ backend: true }, /backend\.entry is not declared/],
    [{ widgets: true }, /no widgets are declared/],
  ] as const)(
    'rejects an enabled capability without an entry',
    (capabilities, error) => {
      expect(() =>
        parseSourceManifest({ id: 'demo', name: 'Demo', capabilities }),
      ).toThrow(error);
    },
  );

  it('rejects an RPC declaration without an enabled backend entry', () => {
    expect(() =>
      parseSourceManifest({
        id: 'demo',
        name: 'Demo',
        capabilities: { frontend: true },
        app: { entry: 'app/main.tsx' },
        rpc: {
          proto: 'proto/service.proto',
          service: 'app.v1.DemoService',
        },
      }),
    ).toThrow(/rpc requires capabilities\.backend/);
  });

  it('requires the RPC proto declaration to name a .proto file', () => {
    expect(() =>
      parseSourceManifest({
        id: 'demo',
        name: 'Demo',
        capabilities: { backend: true },
        backend: { entry: 'backend/main.ts' },
        rpc: { proto: 'proto/service', service: 'app.v1.DemoService' },
      }),
    ).toThrow(/proto entry must name a \.proto file/);
  });
});

describe('snapToSupportedSize', () => {
  it('returns undefined for an empty list (free-form fallback)', () => {
    expect(snapToSupportedSize([], { w: 4, h: 3 })).toBeUndefined();
  });

  it('picks the nearest footprint by grid-unit distance', () => {
    const sizes = [
      { w: 2, h: 2 },
      { w: 6, h: 6 },
    ];
    expect(snapToSupportedSize(sizes, { w: 3, h: 3 })).toEqual({ w: 2, h: 2 });
    expect(snapToSupportedSize(sizes, { w: 5, h: 5 })).toEqual({ w: 6, h: 6 });
  });

  it('breaks ties toward the first declared size', () => {
    const sizes = [
      { w: 2, h: 2 },
      { w: 4, h: 4 },
    ];
    expect(snapToSupportedSize(sizes, { w: 3, h: 3 })).toEqual({ w: 2, h: 2 });
  });
});

describe('normalizeManifest widgets', () => {
  const normalize = (widget: Record<string, unknown>) =>
    normalizeManifest(
      parseSourceManifest({
        id: 'demo',
        name: 'Demo',
        capabilities: { widgets: true },
        widgets: [{ id: 'w', name: 'W', entry: 'widgets/w.tsx', ...widget }],
      }),
    ).widgets[0];

  it('de-duplicates supportedSizes preserving author order', () => {
    const w = normalize({
      defaultSize: { w: 4, h: 3 },
      supportedSizes: [
        { w: 3, h: 2 },
        { w: 4, h: 3 },
        { w: 3, h: 2 },
      ],
    });
    expect(w.supportedSizes).toEqual([
      { w: 3, h: 2 },
      { w: 4, h: 3 },
    ]);
  });

  it('snaps defaultSize into the supported set when it is not a member', () => {
    const w = normalize({
      defaultSize: { w: 5, h: 5 },
      supportedSizes: [
        { w: 3, h: 2 },
        { w: 4, h: 3 },
      ],
    });
    expect(w.defaultSize).toEqual({ w: 4, h: 3 });
  });

  it('keeps a defaultSize that is already supported', () => {
    const w = normalize({
      defaultSize: { w: 3, h: 2 },
      supportedSizes: [
        { w: 3, h: 2 },
        { w: 6, h: 4 },
      ],
    });
    expect(w.defaultSize).toEqual({ w: 3, h: 2 });
  });

  it('leaves supportedSizes empty (free-form) when undeclared', () => {
    const w = normalize({ defaultSize: { w: 4, h: 3 } });
    expect(w.supportedSizes).toEqual([]);
    expect(w.defaultSize).toEqual({ w: 4, h: 3 });
  });
});

describe('App extra permission declarations', () => {
  const manifest = (extraPermissions: unknown) => ({
    id: 'demo',
    name: 'Demo',
    capabilities: { backend: true },
    backend: { entry: 'backend/main.ts', extraPermissions },
  });
  it('accepts arbitrary permission flags, deduplicates and preserves normalization', () => {
    const flags = ['--allow-ffi', '--allow-run=a,b', '--allow-all'];
    const parsed = parseSourceManifest(manifest([...flags, flags[0]]));
    expect(parsed.backend?.extraPermissions).toEqual(flags);
    expect(normalizeManifest(parsed).backend?.extraPermissions).toEqual(flags);
  });
  it.each([
    ['--inspect'],
    ['--config=x'],
    ['--allow-run=echo\n--inspect'],
    ['--allow-read=\r/x'],
    ['--allow-run=echo\0'],
    '--allow-run',
    null,
    [1],
  ])('rejects non-permission or unsafe argv declarations %j', (flags) => {
    expect(() => parseSourceManifest(manifest(flags))).toThrow(
      /extraPermissions/,
    );
  });
});

describe('notifications manifest', () => {
  const base = {
    id: 'notifier',
    name: 'Notifier',
    capabilities: { backend: true, notifications: true },
    backend: { entry: 'backend/main.ts' },
  };

  it('normalizes declared kinds and the destination declaration', () => {
    const normalized = normalizeManifest(
      parseSourceManifest({
        ...base,
        notifications: {
          kinds: [{ kind: 'order.shipped', name: 'Order shipped' }],
          destination: { description: 'Forwards to Slack' },
        },
      }),
    );
    expect(normalized.notifications).toEqual({
      url: '/api/app/notifier/notifications',
      kinds: [{ kind: 'order.shipped', name: 'Order shipped' }],
      destination: { description: 'Forwards to Slack' },
    });
  });

  it('requires a backend, a matching capability, and unique kinds', () => {
    const kinds = [{ kind: 'alert', name: 'Alert' }];
    expect(() =>
      parseSourceManifest({
        ...base,
        capabilities: { notifications: true },
        backend: undefined,
        notifications: { kinds },
      }),
    ).toThrow(/requires capabilities.backend/);
    expect(() =>
      parseSourceManifest({
        ...base,
        capabilities: { backend: true },
        notifications: { kinds },
      }),
    ).toThrow(/capabilities.notifications is false/);
    expect(() =>
      parseSourceManifest({
        ...base,
        notifications: { kinds: [...kinds, ...kinds] },
      }),
    ).toThrow(/duplicate notification kind/);
    expect(() =>
      parseSourceManifest({ ...base, notifications: { kinds: [] } }),
    ).toThrow(/at least one kind or destination/);
  });
});

describe('ai manifest', () => {
  const roles = [
    {
      name: 'summarize',
      kind: 'chat',
      description: 'Summarize',
      needs: ['tools'],
    },
    { name: 'cover', kind: 'image', description: 'Draw a cover' },
  ];
  const base = {
    id: 'writer',
    name: 'Writer',
    capabilities: { backend: true, ai: true },
    backend: { entry: 'backend/main.ts' },
  };

  it('normalizes declared roles and the signed endpoint', () => {
    const normalized = normalizeManifest(
      parseSourceManifest({ ...base, ai: { roles } }),
    );
    expect(normalized.capabilities.ai).toBe(true);
    expect(normalized.ai).toEqual({ url: '/api/app/writer/ai', roles });
    expect(
      projectAppManifestUrls(normalized, 'writer', 'renamed').ai?.url,
    ).toBe('/api/app/writer/ai');
  });

  it('requires a backend, a matching capability, and valid unique roles', () => {
    expect(() =>
      parseSourceManifest({
        ...base,
        capabilities: { ai: true },
        backend: undefined,
        ai: { roles },
      }),
    ).toThrow(/capabilities.ai requires capabilities.backend/);
    expect(() =>
      parseSourceManifest({
        ...base,
        capabilities: { backend: true },
        ai: { roles },
      }),
    ).toThrow(/capabilities.ai is false/);
    expect(() => parseSourceManifest(base)).toThrow(/ai is not declared/);
    expect(() =>
      parseSourceManifest({ ...base, ai: { roles: [...roles, roles[0]] } }),
    ).toThrow(/duplicate AI role name/);
    expect(() =>
      parseSourceManifest({
        ...base,
        ai: { roles: [{ name: 'Bad Name', kind: 'chat', description: 'x' }] },
      }),
    ).toThrow(/name must be/);
    expect(() =>
      parseSourceManifest({
        ...base,
        ai: {
          roles: [{ ...roles[1], needs: ['tools'] }],
        },
      }),
    ).toThrow(/needs applies only to chat roles/);
  });
});

describe('tasks manifest', () => {
  const task = { name: 'digest', method: 'RunDigest' };
  const manifest = (overrides: Record<string, unknown> = {}) => ({
    id: 'demo',
    name: 'Demo',
    capabilities: { backend: true, tasks: true },
    backend: { entry: 'backend/main.ts' },
    rpc: { proto: 'proto/service.proto', service: 'app.v1.Svc' },
    tasks: { definitions: [task] },
    ...overrides,
  });

  it('defaults the App cap and normalizes each task', () => {
    const parsed = parseSourceManifest(
      manifest({
        tasks: {
          definitions: [
            {
              ...task,
              concurrency: 1,
              cron: [{ name: 'daily', schedule: '0 9 * * *', input: { a: 1 } }],
              webhook: true,
            },
          ],
        },
      }),
    );
    expect(parsed.tasks?.concurrency).toBe(4);
    expect(normalizeManifest(parsed).tasks).toEqual({
      concurrency: 4,
      definitions: [
        {
          name: 'digest',
          method: 'RunDigest',
          concurrency: 1,
          cron: [{ name: 'daily', schedule: '0 9 * * *', input: { a: 1 } }],
          webhook: true,
          inputSchema: {},
          inputType: '',
        },
      ],
    });
  });

  it.each([
    [
      'without a backend and rpc',
      { capabilities: { tasks: true }, backend: undefined, rpc: undefined },
      /requires capabilities.backend/,
    ],
    [
      'on a long-running backend',
      { backendMode: 'long-running' },
      /serverless/,
    ],
    [
      'declared without the capability',
      { capabilities: { backend: true } },
      /capabilities.tasks is false/,
    ],
    [
      'with a duplicate name',
      { tasks: { definitions: [task, task] } },
      /duplicate task name/,
    ],
    [
      'named runs',
      { tasks: { definitions: [{ ...task, name: 'runs' }] } },
      /reserved/,
    ],
    [
      'above the concurrency bound',
      { tasks: { concurrency: 33, definitions: [task] } },
      /32/,
    ],
    [
      'with a task cap above the App cap',
      { tasks: { concurrency: 2, definitions: [{ ...task, concurrency: 3 }] } },
      /exceeds tasks.concurrency/,
    ],
    [
      'with an undeclared task field',
      { tasks: { definitions: [{ ...task, input: {} }] } },
      /input/,
    ],
  ])('rejects tasks %s', (_label, overrides, message) => {
    expect(() => parseSourceManifest(manifest(overrides))).toThrow(message);
  });
});

describe('Native capability declarations (app.native)', () => {
  const manifest = (native: unknown, runtime = 'native') => ({
    id: 'demo',
    name: 'Demo',
    capabilities: { frontend: true },
    app: { entry: 'app/main.tsx', runtime, native },
  });

  it('normalizes ids and params and keeps them in the deployed manifest', () => {
    const source = parseSourceManifest(
      manifest([
        'widget',
        {
          id: 'health',
          params: { read: ['steps', 'sleep', 'steps'], write: ['weight'] },
        },
        { id: 'media' },
      ]),
    );
    const native = [
      { id: 'widget', params: {} },
      {
        id: 'health',
        params: { read: ['sleep', 'steps'], write: ['weight'] },
      },
      { id: 'media', params: {} },
    ];
    expect(source.app?.native).toEqual(native);
    expect(normalizeManifest(source).app?.native).toEqual(native);
    // Parsing the normalized form again changes nothing.
    expect(parseSourceManifest(manifest(native)).app?.native).toEqual(native);
  });

  it('deploys a source that still declares the dropped `shortcut`', () => {
    expect(
      parseSourceManifest(manifest(['shortcut', 'widget'])).app?.native,
    ).toEqual([{ id: 'widget', params: {} }]);
  });

  it('rejects ids and params outside the catalog, repeats and web Apps', () => {
    for (const [native, message] of [
      [['camera'], /unknown native capability "camera"/],
      [['widget', 'widget'], /declared twice/],
      [[{ id: 'health', params: { read: ['blood-type'] } }], /no value/],
      // Only the device computes it.
      [[{ id: 'health', params: { write: ['exercise-minutes'] } }], /no value/],
      [['health'], /needs at least one value of: read, write/],
      [[{ id: 'widget', params: { toString: ['x'] } }], /takes no params/],
      [[{ id: 'media', params: { constructor: [] } }], /no param/],
    ] as const) {
      expect(() => parseSourceManifest(manifest(native))).toThrow(message);
    }
    expect(() => parseSourceManifest(manifest(['widget'], 'web'))).toThrow(
      /app.native applies only to the native runtime/,
    );
  });
});
