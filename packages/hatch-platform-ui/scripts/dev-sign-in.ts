/**
 * Signs the dev harness in to an instance with a user's email and password
 * and writes the instance, the session token and the user to
 * `app/dev/instance.gen.ts` (gitignored, readable by its owner only), which
 * `app/dev.tsx` reads. The password comes from `HATCH_DEV_PASSWORD`, never
 * an argument.
 *
 *   HATCH_DEV_PASSWORD=... pnpm platform-ui:sign-in --origin http://localhost:3000 --email you@example.com
 *   pnpm platform-ui:sign-in --sign-out
 *
 * `--sign-out` only clears the file: the session stays valid at the
 * instance, and a harness that saved instances of its own keeps them (it
 * signs out in Me → Sign out, or removes the instance in the picker).
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { instanceOrigin, readSession } from '../app/host/contract.ts';
import { PLATFORM_UI_ROOT, SIGNED_OUT_INSTANCE } from './prepare.ts';

const target = path.join(PLATFORM_UI_ROOT, 'app/dev/instance.gen.ts');

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

const { values } = parseArgs({
  options: {
    origin: { type: 'string' },
    email: { type: 'string' },
    'sign-out': { type: 'boolean' },
  },
});

if (values['sign-out']) {
  fs.writeFileSync(target, SIGNED_OUT_INSTANCE, { mode: 0o600 });
  console.log(
    `cleared ${path.relative(process.cwd(), target)}: the session is not ` +
      'revoked at the instance, and the dev harness keeps the instances it ' +
      'saved (sign out there in Me → Sign out, or remove the instance).',
  );
  process.exit(0);
}

const origin = instanceOrigin(values.origin);
if (!origin)
  fail('Supply --origin as https://host[:port], or http:// on localhost.');
if (!values.email) fail('Supply --email.');
const password = process.env.HATCH_DEV_PASSWORD;
if (!password) fail('Set HATCH_DEV_PASSWORD to the user’s password.');

const response = await fetch(`${origin}/api/auth/sign-in/email`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin },
  body: JSON.stringify({ email: values.email, password }),
});
const token = response.headers.get('set-auth-token');
const body = (await response.json().catch(() => null)) as {
  user?: { id?: unknown; name?: unknown; email?: unknown };
} | null;
if (!response.ok || !token || !body?.user)
  fail(`Sign-in failed (HTTP ${response.status}).`);

const session = readSession({
  origin,
  token,
  user: {
    id: body.user.id,
    name: typeof body.user.name === 'string' ? body.user.name : '',
    email: typeof body.user.email === 'string' ? body.user.email : null,
  },
});
fs.writeFileSync(
  target,
  `// Written by scripts/dev-sign-in.ts: a session token. Never commit it.
export const DEV_INSTANCE: unknown = ${JSON.stringify(session, null, 2)};
`,
  { mode: 0o600 },
);
fs.chmodSync(target, 0o600);
console.log(
  `signed in to ${origin} as ${session?.user.email ?? session?.user.id}`,
);
