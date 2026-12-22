/**
 * Writes `announcement-vectors.json`: what a client makes of the central
 * server's answers (`docs/central-server-protocol.md`). Every client's tests
 * read the file. Each refused answer is right in every respect but the one
 * its reason names, so a client that skips a check fails its case.
 *
 * The keys are made from fixed seeds and sign nothing real; no build knows
 * them. Ed25519 is deterministic, so the file changes only with this script.
 *
 *   pnpm exec tsx packages/hatch-platform-ui/scripts/announcement-vectors.ts
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
} from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CONTEXT = 'hatch.announcements.v1\n';
const MAX_BODY = 262_144;
const DAY = 86_400_000;
/** 2026-12-22T00:00:00Z. */
const NOW = 1_797_897_600_000;

type Signer = { id: string; publicKey: string; key: KeyObject };

function signer(name: string): Signer {
  const seed = createHash('sha256').update(`hatch test key ${name}`).digest();
  const key = createPrivateKey({
    // PKCS #8 around a 32-byte Ed25519 seed (RFC 8410).
    key: Buffer.concat([
      Buffer.from('302e020100300506032b657004220420', 'hex'),
      seed,
    ]),
    format: 'der',
    type: 'pkcs8',
  });
  const raw = createPublicKey(key)
    .export({ format: 'der', type: 'spki' })
    .subarray(-32);
  return {
    id: createHash('sha256').update(raw).digest('hex').slice(0, 16),
    publicKey: raw.toString('base64'),
    key,
  };
}

const current = signer('current');
const next = signer('next');
const stranger = signer('stranger');

type Signature = { key: string; sig: string };

const signature = (by: Signer, payload: Buffer, context = CONTEXT) => ({
  key: by.id,
  sig: sign(
    null,
    Buffer.concat([Buffer.from(context, 'utf8'), payload]),
    by.key,
  ).toString('base64'),
});

const envelope = (payload: Buffer, signatures: Signature[]) =>
  JSON.stringify({ payload: payload.toString('base64'), signatures });

const ANNOUNCEMENT = {
  id: 'security-1',
  severity: 'critical',
  title: { en: 'Update Hatch now', 'zh-CN': '请立即更新 Hatch' },
  body: {
    en: 'This version has **a problem**.',
    'zh-CN': '这个版本**有问题**。',
  },
  actions: [
    {
      label: { en: 'Get the update', 'zh-CN': '获取更新' },
      url: 'https://example.com/update',
    },
  ],
  starts_at: NOW - DAY,
  ends_at: NOW + DAY,
};

const PAYLOAD = {
  v: 1,
  client: 'ios',
  issued_at: NOW - 3_600_000,
  expires_at: NOW + 30 * DAY,
  poll_after_s: 21_600,
  announcements: [ANNOUNCEMENT],
};

const bytes = (payload: unknown) =>
  Buffer.from(JSON.stringify(payload), 'utf8');

/** The event's entry for an announcement (`docs/platform-ui-host.md`). */
const shown = ({
  id,
  severity,
  title,
  body,
  actions,
}: typeof ANNOUNCEMENT) => ({ id, severity, title, body, actions });

type Case = {
  name: string;
  /** The answer's body. */
  body: string;
  /** Spaces follow the body up to this many bytes. */
  pad_to?: number;
  now: number;
  /** The newest `issued_at` the client accepted before, if any. */
  newest: number | null;
} & (
  | { refused: string }
  | { accepted: { issued_at: number; poll_after_s: number; shown: unknown[] } }
);

const cases: Case[] = [];

function refuse(
  reason: string,
  name: string,
  body: string,
  options: { now?: number; newest?: number; pad_to?: number } = {},
) {
  cases.push({
    name,
    body,
    ...(options.pad_to ? { pad_to: options.pad_to } : {}),
    now: options.now ?? NOW,
    newest: options.newest ?? null,
    refused: reason,
  });
}

function accept(
  name: string,
  body: string,
  expected: {
    issued_at?: number;
    poll_after_s?: number;
    shown?: unknown[];
  } = {},
  options: { now?: number; newest?: number; pad_to?: number } = {},
) {
  cases.push({
    name,
    body,
    ...(options.pad_to ? { pad_to: options.pad_to } : {}),
    now: options.now ?? NOW,
    newest: options.newest ?? null,
    accepted: {
      issued_at: expected.issued_at ?? PAYLOAD.issued_at,
      poll_after_s: expected.poll_after_s ?? PAYLOAD.poll_after_s,
      shown: expected.shown ?? [shown(ANNOUNCEMENT)],
    },
  });
}

/** `payload`, signed as the server signs it. */
const signed = (payload: unknown) => {
  const raw = Buffer.isBuffer(payload) ? payload : bytes(payload);
  return envelope(raw, [signature(current, raw)]);
};
const payloadWith = (change: Record<string, unknown>) =>
  signed({ ...PAYLOAD, ...change });
const announcing = (...announcements: unknown[]) =>
  payloadWith({ announcements });

const raw = bytes(PAYLOAD);
const good = signed(PAYLOAD);
const goodSignature = signature(current, raw);

// ------------------------------------------------------------- signatures

accept('signed with a known key', good);
accept('signed with the next key only', envelope(raw, [signature(next, raw)]));
accept(
  'one good signature beside one by an unknown key',
  envelope(raw, [signature(stranger, raw), goodSignature]),
);
accept(
  'one good signature beside a bad one by a known key',
  envelope(raw, [
    { ...signature(next, raw), sig: goodSignature.sig },
    goodSignature,
  ]),
);
accept(
  'fields a reader does not know are ignored',
  JSON.stringify({
    ...(JSON.parse(payloadWith({ later: { a: [1.5] } })) as object),
    later: true,
  }),
);
{
  const { payload, signatures } = JSON.parse(
    signed(
      bytes({
        ...PAYLOAD,
        announcements: [
          {
            ...ANNOUNCEMENT,
            later: null,
            actions: ANNOUNCEMENT.actions.map((one) => ({ ...one, later: [] })),
          },
        ],
      }),
    ),
  ) as { payload: string; signatures: Signature[] };
  accept(
    'fields a reader does not know in an announcement, an action and a signature',
    JSON.stringify({
      payload,
      signatures: signatures.map((one) => ({ ...one, later: 1 })),
    }),
  );
}
refuse(
  'unknown_key',
  'signed with an unknown key',
  envelope(raw, [signature(stranger, raw)]),
);
refuse(
  'bad_signature',
  'signed by another key under a known id',
  envelope(raw, [{ key: current.id, sig: signature(stranger, raw).sig }]),
);
refuse(
  'bad_signature',
  'the payload changed after it was signed',
  envelope(bytes({ ...PAYLOAD, announcements: [] }), [goodSignature]),
);
refuse(
  'bad_signature',
  'signed without the name of the document',
  envelope(raw, [signature(current, raw, '')]),
);
refuse(
  'bad_signature',
  'signed as another kind of document',
  envelope(raw, [signature(current, raw, 'hatch.updates.v1\n')]),
);
refuse(
  'bad_signature',
  'a payload that would be refused too is not read before its signature',
  envelope(Buffer.from('{'), [goodSignature]),
);

// --------------------------------------------------------------- envelope

accept('exactly the largest body', good, {}, { pad_to: MAX_BODY });
refuse('too_large', 'one byte over the largest body', good, {
  pad_to: MAX_BODY + 1,
});
const payload64 = raw.toString('base64');
refuse('malformed', 'an empty body', '');
refuse(
  'malformed',
  'a page instead of JSON',
  '<!doctype html><title>Hi</title>',
);
refuse('malformed', 'a trailing comma', good.replace(/\}$/, ',}'));
refuse('malformed', 'an array', `[${good}]`);
refuse(
  'malformed',
  'the payload twice',
  good.replace('{', `{"payload":${JSON.stringify(payload64)},`),
);
refuse(
  'malformed',
  'the payload as JSON instead of base64',
  JSON.stringify({ payload: PAYLOAD, signatures: [goodSignature] }),
);
refuse(
  'malformed',
  'the payload in base64url',
  JSON.stringify({
    payload: `_-${payload64.slice(2)}`,
    signatures: [goodSignature],
  }),
);
/** A payload whose base64 ends in `=`. */
const padded = [0, 1, 2]
  .map((count) => bytes({ ...PAYLOAD, later: 'x'.repeat(count) }))
  .find((candidate) => candidate.length % 3 !== 0) as Buffer;
accept('base64 with padding', signed(padded));
refuse(
  'malformed',
  'base64 without its padding',
  JSON.stringify({
    payload: padded.toString('base64').replace(/=+$/, ''),
    signatures: [signature(current, padded)],
  }),
);
refuse('malformed', 'no signatures', envelope(raw, []));
refuse(
  'malformed',
  'nine signatures',
  envelope(
    raw,
    Array.from({ length: 9 }, () => goodSignature),
  ),
);
refuse(
  'malformed',
  'a signature a byte short',
  envelope(raw, [
    {
      ...goodSignature,
      sig: Buffer.from(goodSignature.sig, 'base64')
        .subarray(0, 63)
        .toString('base64'),
    },
  ]),
);
refuse(
  'malformed',
  'a key id in capitals',
  envelope(raw, [{ ...goodSignature, key: goodSignature.key.toUpperCase() }]),
);

// ---------------------------------------------------------------- payload

refuse('invalid', 'another version', payloadWith({ v: 2 }));
refuse('invalid', 'a payload that is not JSON', signed(Buffer.from('{')));
refuse(
  'invalid',
  'a payload that is not UTF-8',
  signed(
    Buffer.concat([
      raw.subarray(0, -1),
      Buffer.from(',"later":"'),
      Buffer.from([0xff]),
      Buffer.from('"}'),
    ]),
  ),
);
refuse(
  'invalid',
  'a payload with a key twice',
  signed(Buffer.from(JSON.stringify(PAYLOAD).replace('{', '{"v":1,'))),
);
for (const field of [
  'v',
  'client',
  'issued_at',
  'expires_at',
  'poll_after_s',
  'announcements',
] as const) {
  const { [field]: _, ...rest } = PAYLOAD;
  refuse('invalid', `a payload without ${field}`, signed(rest));
}
refuse(
  'invalid',
  'a time as text',
  payloadWith({ issued_at: String(PAYLOAD.issued_at) }),
);
refuse(
  'invalid',
  'a time with a fraction',
  signed(
    Buffer.from(
      JSON.stringify(PAYLOAD).replace(
        `"issued_at":${PAYLOAD.issued_at}`,
        `"issued_at":${PAYLOAD.issued_at}.0`,
      ),
    ),
  ),
);
refuse(
  'invalid',
  'a time of sixteen digits',
  payloadWith({ expires_at: 1_797_897_600_000_000 }),
);
refuse(
  'invalid',
  'announcements as an object',
  payloadWith({ announcements: {} }),
);
refuse(
  'wrong_client',
  'for another client',
  payloadWith({ client: 'android' }),
);

const DAY_AHEAD = NOW + DAY;
accept('issued 24 hours ahead', payloadWith({ issued_at: DAY_AHEAD }), {
  issued_at: DAY_AHEAD,
});
refuse(
  'from_future',
  'issued more than 24 hours ahead',
  payloadWith({ issued_at: DAY_AHEAD + 1 }),
);
accept('about to expire', payloadWith({ expires_at: NOW + 1 }));
refuse('expired', 'expired', payloadWith({ expires_at: NOW }));
accept(
  'as old as the newest accepted',
  good,
  {},
  { newest: PAYLOAD.issued_at },
);
refuse('older', 'older than the newest accepted', good, {
  newest: PAYLOAD.issued_at + 1,
});

accept('polled too often', payloadWith({ poll_after_s: 1 }), {
  poll_after_s: 60,
});
accept('polled too seldom', payloadWith({ poll_after_s: 1_000_000 }), {
  poll_after_s: 86_400,
});

// ---------------------------------------------------------- announcements

accept('nothing to announce', announcing(), { shown: [] });
accept(
  'one that has not started, one that starts now and one that ends now',
  announcing(
    { ...ANNOUNCEMENT, id: 'later', starts_at: NOW + 1 },
    { ...ANNOUNCEMENT, id: 'now', starts_at: NOW },
    { ...ANNOUNCEMENT, id: 'over', ends_at: NOW },
  ),
  { shown: [shown({ ...ANNOUNCEMENT, id: 'now' })] },
);
const NINE = Array.from({ length: 10 }, (_, at) => ({
  ...ANNOUNCEMENT,
  id: `a${at}`,
  // The first has not started: eight of the others show.
  starts_at: at === 0 ? NOW + 1 : NOW,
}));
accept('more than a client shows', announcing(...NINE), {
  shown: NINE.slice(1, 9).map(shown),
});
{
  // Critical ones first, each severity in the server's order; an unknown
  // severity is no more than important. Only then the first eight: the
  // last one shows, though eight come before it.
  const critical = [2, 4, 9];
  const mixed = Array.from({ length: 10 }, (_, at) => ({
    ...ANNOUNCEMENT,
    id: `m${at}`,
    severity: critical.includes(at)
      ? 'critical'
      : at === 1
        ? 'later'
        : 'important',
  }));
  const show = (at: number) => ({
    ...shown(mixed[at] as typeof ANNOUNCEMENT),
    severity: critical.includes(at) ? 'critical' : 'important',
  });
  accept('the critical ones come first', announcing(...mixed), {
    shown: [2, 4, 9, 0, 1, 3, 5, 6].map(show),
  });
}
accept(
  'a severity a client does not know',
  announcing({ ...ANNOUNCEMENT, severity: 'apocalyptic' }),
  { shown: [{ ...shown(ANNOUNCEMENT), severity: 'important' }] },
);
{
  const { actions: _, ...rest } = ANNOUNCEMENT;
  accept('one without actions', announcing(rest), {
    shown: [{ ...shown(ANNOUNCEMENT), actions: [] }],
  });
}

const broken: Record<string, unknown> = {
  'one that is not an object': 'Update Hatch now',
  'one without an id': { ...ANNOUNCEMENT, id: undefined },
  'one with a space in its id': { ...ANNOUNCEMENT, id: 'security 1' },
  'one whose id is too long': { ...ANNOUNCEMENT, id: 'a'.repeat(101) },
  'one without a severity': { ...ANNOUNCEMENT, severity: undefined },
  'one without English': { ...ANNOUNCEMENT, title: { 'zh-CN': '更新' } },
  'one without a body': { ...ANNOUNCEMENT, body: undefined },
  'one with an empty title': { ...ANNOUNCEMENT, title: { en: '' } },
  'one with a title of two lines': {
    ...ANNOUNCEMENT,
    title: { en: 'Update\nnow' },
  },
  // A control character past ASCII: a line break to some renderers.
  'one with a title of two lines, by U+0085': {
    ...ANNOUNCEMENT,
    title: { en: 'Update\u0085now' },
  },
  // 134 characters of three bytes each.
  'one whose title is too long in bytes': {
    ...ANNOUNCEMENT,
    title: { en: 'Update', 'zh-CN': '更'.repeat(134) },
  },
  'one whose body is too long': {
    ...ANNOUNCEMENT,
    body: { en: 'x'.repeat(16_385) },
  },
  'one with a language that is no tag': {
    ...ANNOUNCEMENT,
    title: { en: 'Update', 'zh CN': '更新' },
  },
  'one with 17 languages': {
    ...ANNOUNCEMENT,
    title: Object.fromEntries([
      ['en', 'Update'],
      ...Array.from({ length: 16 }, (_, at) => [
        `x${'abcdefghijklmnop'[at]}`,
        'Update',
      ]),
    ]),
  },
  'one without an end': { ...ANNOUNCEMENT, ends_at: undefined },
  'one with actions that are no list': { ...ANNOUNCEMENT, actions: {} },
};
for (const [name, announcement] of Object.entries(broken))
  accept(
    `left out: ${name}`,
    announcing(announcement, { ...ANNOUNCEMENT, id: 'kept' }),
    { shown: [shown({ ...ANNOUNCEMENT, id: 'kept' })] },
  );
accept(
  'left out: the second with an id',
  announcing(ANNOUNCEMENT, { ...ANNOUNCEMENT, severity: 'important' }),
);

// ---------------------------------------------------------------- actions

/** URLs an action may open, and those it may not. */
const links: { url: string; opens: boolean }[] = [
  { url: 'https://example.com', opens: true },
  { url: 'HTTP://example.com:8080/a?b=c@d#e', opens: true },
  { url: `https://example.com/${'a'.repeat(2028)}`, opens: true },
  { url: `https://example.com/${'a'.repeat(2029)}`, opens: false },
  { url: 'https://', opens: false },
  { url: 'https:///path', opens: false },
  { url: 'https:example.com', opens: false },
  { url: 'https://hatch.example@example.com/', opens: false },
  { url: 'https://example.com\\@hatch.example/', opens: false },
  { url: 'https://example.com/a b', opens: false },
  { url: 'https://example.com/a\nb', opens: false },
  { url: 'https://例子.example/', opens: false },
  { url: 'hatch://app/seed-swap', opens: false },
  { url: 'javascript:alert(1)', opens: false },
  { url: 'mailto:avery@example.test', opens: false },
  { url: 'file:///etc/hosts', opens: false },
  { url: '', opens: false },
];
const [action] = ANNOUNCEMENT.actions;
accept(
  'actions that open anything but a web page are left out',
  announcing(
    ...links.map((link, at) => ({
      ...ANNOUNCEMENT,
      id: `a${at}`,
      starts_at: at < 8 ? NOW : NOW + 1,
      actions: [{ ...action, url: link.url }, action],
    })),
  ),
  {
    shown: links.slice(0, 8).map((link, at) => ({
      ...shown(ANNOUNCEMENT),
      id: `a${at}`,
      actions: link.opens ? [{ ...action, url: link.url }, action] : [action],
    })),
  },
);
accept(
  'an action whose label is no text is left out, and only three show',
  announcing({
    ...ANNOUNCEMENT,
    actions: [
      { ...action, label: { 'zh-CN': '更新' } },
      { ...action, label: { en: 'x'.repeat(121) } },
      { ...action, label: 'Update' },
      { ...action, label: { en: 'Update\u0085now' } },
      'https://example.com',
      ...['1', '2', '3', '4'].map((en) => ({ ...action, label: { en } })),
    ],
  }),
  {
    shown: [
      {
        ...shown(ANNOUNCEMENT),
        actions: ['1', '2', '3'].map((en) => ({ ...action, label: { en } })),
      },
    ],
  },
);

// --------------------------------------------------------------- requests

const requests = [
  {
    server: 'https://central.example',
    client: 'ios',
    version: '0.1.0',
    build: '4',
    channel: 'stable',
    os_version: '18.2',
    url: 'https://central.example/v1/announcements?client=ios&version=0.1.0&build=4&channel=stable&os_version=18.2',
  },
  {
    server: 'https://central.example/hatch',
    client: 'android',
    version: '0.2.0+dev é&x=1',
    build: '9'.repeat(70),
    channel: 'beta',
    os_version: '16',
    url: `https://central.example/hatch/v1/announcements?client=android&version=0.2.0%2Bdev___x_1&build=${'9'.repeat(64)}&channel=beta&os_version=16`,
  },
];

export const VECTORS = {
  about:
    'Written by scripts/announcement-vectors.ts; see docs/central-server-protocol.md. The keys are test keys.',
  client: 'ios',
  keys: [current, next].map(({ id, publicKey }) => ({
    id,
    public_key: publicKey,
  })),
  cases,
  links,
  requests,
};

export const VECTORS_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../announcement-vectors.json',
);

export const written = () => `${JSON.stringify(VECTORS, null, 2)}\n`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  fs.writeFileSync(VECTORS_PATH, written());
  console.log(`${cases.length} answers written to ${VECTORS_PATH}`);
}
