/**
 * The APNs credentials of an instance: the default one (`./credentials.ts`)
 * and the stored ones, for iOS apps with other bundle ids. A device names its
 * app's bundle id (its APNs topic) when it registers, and that picks the
 * credential. Shared by delivery, the Web Server Functions and the Connect
 * API.
 */
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { db, schema, type TX } from '~/db';
import type { NotificationApnsEnvironment } from '~/db/schema';
import { AppError } from '~server/errors';
import { newNotificationId } from '../ingest';
import { decryptApnsPrivateKey, encryptApnsPrivateKey } from '../secrets';
import { closeApnsSessions } from './client';
import {
  APPLE_ID_RE,
  describeApnsCredentials,
  getApnsCredentials,
  parseApnsKey,
  type ApnsCredentials,
  type ApnsKey,
} from './credentials';

// Advisory-lock namespace for the (int, int) form of pg_advisory_xact_lock.
const APNS_CREDENTIAL_LOCK_NS = 13;

type StoredCredential = typeof schema.apnsCredentials.$inferSelect;
type Environments = Record<NotificationApnsEnvironment, boolean>;

/** What decides a device's credential. `topic` is null for the default app. */
export type ApnsDevice = {
  topic: string | null;
  environment: NotificationApnsEnvironment;
};

/**
 * Whether the instance can push to a device: it has a key (`ready`), none for
 * the app, none for the app in the device's APNs environment, or its default
 * settings are broken and the device needs them.
 */
export type ApnsCredentialState =
  | 'ready'
  | 'no_credential'
  | 'no_environment_key'
  | 'misconfigured';

export type ApnsSender = { teamId: string; topic: string; key: ApnsKey };

/**
 * The bundle id a registered topic stands for: a device that sent none runs
 * the default credential's app, just like one that names that app. Null when
 * the default is misconfigured.
 */
export function apnsAppTopic(topic: string | null): string | null {
  return topic ?? describeApnsCredentials().topic;
}

/** Devices of the app a push was sent for, however they registered it. */
export function sameApnsApp(topic: string | null) {
  return sql`coalesce(${schema.notificationDestinations.apnsTopic}, ${apnsAppTopic(null)}::text) is not distinct from ${apnsAppTopic(topic)}::text`;
}

type Selection = { topic: string | null } & (
  | { state: 'ready'; stored: StoredCredential }
  | { state: 'ready'; stored: null; sender: ApnsSender }
  | { state: Exclude<ApnsCredentialState, 'ready'>; error: string }
);

export type ApnsCredentialSet = {
  select: (device: ApnsDevice) => Selection;
};

const HOW_TO_ADD =
  'Add one in Settings, Notifications, or with "hatch notification apns-credential add".';

/** Read every credential once; choose from it for any number of devices. */
export async function loadApnsCredentials(
  executor: typeof db | TX = db,
): Promise<ApnsCredentialSet> {
  return credentialSet(await executor.query.apnsCredentials.findMany());
}

function credentialSet(rows: StoredCredential[]): ApnsCredentialSet {
  let fallback: ApnsCredentials | null = null;
  let problem = '';
  try {
    fallback = getApnsCredentials();
  } catch (error) {
    problem = `The default APNs settings are invalid: ${
      error instanceof Error ? error.message : String(error)
    }`;
  }
  const select = ({ topic: declared, environment }: ApnsDevice): Selection => {
    const topic = declared ?? fallback?.topic ?? null;
    if (topic === null) {
      return { state: 'misconfigured', topic, error: problem };
    }
    const own = rows.filter((row) => row.topic === topic);
    const stored = own.find((row) => row[environment]);
    if (stored) return { state: 'ready', topic, stored };
    const isDefault = fallback?.topic === topic;
    const key = isDefault ? fallback?.keys[environment] : null;
    if (fallback?.teamId && key) {
      return {
        state: 'ready',
        topic,
        stored: null,
        sender: { teamId: fallback.teamId, topic, key },
      };
    }
    // The broken default may be the one meant for this app.
    if (own.length === 0 && !fallback) {
      return {
        state: 'misconfigured',
        topic,
        error: `No APNs key for ${topic}. ${problem}`,
      };
    }
    return own.length > 0 || isDefault
      ? {
          state: 'no_environment_key',
          topic,
          error: `No APNs ${environment} key for ${topic}. ${HOW_TO_ADD}`,
        }
      : {
          state: 'no_credential',
          topic,
          error: `No APNs key for ${topic}. ${HOW_TO_ADD}`,
        };
  };
  return { select };
}

/** The key to sign a device's pushes with, or why there is none. */
export function apnsSender(
  credentials: ApnsCredentialSet,
  device: ApnsDevice,
): ApnsSender | { error: string } {
  const selection = credentials.select(device);
  if (selection.state !== 'ready') return { error: selection.error };
  if (!selection.stored) return selection.sender;
  const { id, topic, teamId, keyId, privateKeyCiphertext } = selection.stored;
  let key: ApnsKey | null = null;
  try {
    key = parseApnsKey(keyId, decryptApnsPrivateKey(id, privateKeyCiphertext));
  } catch {
    // Reported below; the platform secret changed or the row was altered.
  }
  if (!key) {
    return {
      error: `The stored APNs key for ${topic} cannot be read. Replace it.`,
    };
  }
  return { teamId, topic, key };
}

/** ================== management ================== */

export type ApnsCredentialView = {
  id: string;
  topic: string;
  teamId: string;
  keyId: string;
  production: boolean;
  sandbox: boolean;
  /** Registered devices whose pushes this key signs. */
  deviceCount: number;
  /** How many of them have no key once this one is deleted. */
  devicesWithoutKey: number;
  createdAt: string;
  updatedAt: string;
};

export type ApnsDefaultCredentialView = ReturnType<
  typeof describeApnsCredentials
> & {
  deviceCount: number;
  /** A stored key for the same app is used instead in this environment. */
  overriddenProduction: boolean;
  overriddenSandbox: boolean;
};

export type ApnsCredentialsView = {
  /** Built in, or set with `HATCH_APNS_*`; not changed here. */
  defaultCredential: ApnsDefaultCredentialView;
  credentials: ApnsCredentialView[];
};

/**
 * Registered devices by the credential that signs their pushes. A topic has
 * one stored key per environment, so without it only the default can take
 * over: `onlyStored` are the devices it does not serve.
 */
async function devicesByCredential(executor: typeof db | TX) {
  const credentials = await loadApnsCredentials(executor);
  const devices = await executor.query.notificationDestinations.findMany({
    where: { type: 'device' },
    columns: { id: true, apnsTopic: true, apnsEnvironment: true },
  });
  const withoutStored = credentialSet([]);
  const stored = new Map<string, string[]>();
  const onlyStored = new Set<string>();
  const byDefault: string[] = [];
  for (const device of devices) {
    const target: ApnsDevice = {
      topic: device.apnsTopic,
      environment: device.apnsEnvironment ?? 'production',
    };
    const selection = credentials.select(target);
    if (selection.state !== 'ready') continue;
    if (!selection.stored) {
      byDefault.push(device.id);
      continue;
    }
    const { id } = selection.stored;
    stored.set(id, [...(stored.get(id) ?? []), device.id]);
    if (withoutStored.select(target).state !== 'ready')
      onlyStored.add(device.id);
  }
  return { stored, byDefault, onlyStored };
}

export async function listApnsCredentials(): Promise<ApnsCredentialsView> {
  const [rows, devices] = await Promise.all([
    db.query.apnsCredentials.findMany({
      orderBy: { topic: 'asc', createdAt: 'asc', id: 'asc' },
    }),
    devicesByCredential(db),
  ]);
  const fallback = describeApnsCredentials();
  const overridden = (environment: NotificationApnsEnvironment) =>
    fallback[environment] &&
    rows.some((row) => row.topic === fallback.topic && row[environment]);
  return {
    defaultCredential: {
      ...fallback,
      deviceCount: devices.byDefault.length,
      overriddenProduction: overridden('production'),
      overriddenSandbox: overridden('sandbox'),
    },
    credentials: rows.map((row) => {
      const signs = devices.stored.get(row.id) ?? [];
      return {
        id: row.id,
        topic: row.topic,
        teamId: row.teamId,
        keyId: row.keyId,
        production: row.production,
        sandbox: row.sandbox,
        deviceCount: signs.length,
        devicesWithoutKey: signs.filter((device) =>
          devices.onlyStored.has(device),
        ).length,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      };
    }),
  };
}

async function credentialView(id: string): Promise<ApnsCredentialView> {
  const { credentials } = await listApnsCredentials();
  const view = credentials.find((entry) => entry.id === id);
  if (!view) notFound();
  return view;
}

function notFound(): never {
  throw new AppError('APNs credential not found.', 404, {
    code: 'notifications.apnsCredentialNotFound',
  });
}

export const APNS_TOPIC_RE = /^[A-Za-z0-9.-]{1,155}$/;

export function isBundleId(value: string): boolean {
  return APNS_TOPIC_RE.test(value) && !value.includes('.push-type.');
}

function cleanTopic(value: string): string {
  const topic = value.trim();
  if (!isBundleId(topic)) {
    throw new AppError(
      "The topic must be the app's bundle id, such as com.example.todo, without a push-type suffix.",
      400,
      { code: 'notifications.apnsTopicInvalid' },
    );
  }
  return topic;
}

function cleanTeamId(value: string): string {
  const teamId = value.trim();
  if (!APPLE_ID_RE.test(teamId)) {
    throw new AppError('The team id must be the 10-character Apple id.', 400, {
      code: 'notifications.apnsTeamIdInvalid',
    });
  }
  return teamId;
}

/** Check the key and seal it for its row. Never quotes the key. */
function sealKey(id: string, keyIdInput: string, pem: string) {
  const keyId = keyIdInput.trim();
  if (!APPLE_ID_RE.test(keyId)) {
    throw new AppError('The key id must be the 10-character Apple id.', 400, {
      code: 'notifications.apnsKeyIdInvalid',
    });
  }
  const parsed = parseApnsKey(keyId, pem.trim());
  if (!parsed) {
    throw new AppError(
      'The private key must be the .p8 file Apple gives for an APNs key.',
      400,
      { code: 'notifications.apnsPrivateKeyInvalid' },
    );
  }
  return {
    keyId,
    privateKeyCiphertext: encryptApnsPrivateKey(
      id,
      parsed.key.export({ type: 'pkcs8', format: 'pem' }).toString(),
    ),
  };
}

function assertEnvironment(environments: Environments) {
  if (environments.production || environments.sandbox) return;
  throw new AppError(
    'The key must serve production, sandbox or both APNs environments.',
    400,
    { code: 'notifications.apnsEnvironmentRequired' },
  );
}

/**
 * A bundle id belongs to one Apple team, so a second team for the same app is
 * a mistake that would only show as pushes Apple refuses.
 */
function assertTeam(topic: string, teamId: string, known: string | null) {
  if (!known || known === teamId) return;
  throw new AppError(
    `${topic} already has an APNs key of team ${known}; a bundle id belongs to one Apple team.`,
    409,
    {
      code: 'notifications.apnsTeamMismatch',
      params: { topic, team: known },
    },
  );
}

function defaultTeamOf(topic: string): string | null {
  const status = describeApnsCredentials();
  return status.topic === topic ? status.teamId : null;
}

function isUniqueViolation(error: unknown): boolean {
  for (let current = error; current;) {
    if ((current as { code?: unknown }).code === '23505') return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** The unique indexes decide, so concurrent writers cannot both win. */
async function rejectTaken<T>(topic: string, write: () => Promise<T>) {
  try {
    return await write();
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    throw new AppError(
      `${topic} already has an APNs key for this environment; replace that one.`,
      409,
      { code: 'notifications.apnsCredentialExists', params: { topic } },
    );
  }
}

/**
 * After a change of keys: forget what APNs said about the old one on the
 * devices concerned (a disabled device keeps the reason it was disabled for).
 */
async function clearErrors(tx: TX, deviceIds: string[]) {
  if (deviceIds.length === 0) return;
  await tx
    .update(schema.notificationDestinations)
    .set({ lastError: null })
    .where(
      and(
        inArray(schema.notificationDestinations.id, deviceIds),
        eq(schema.notificationDestinations.enabled, true),
        isNotNull(schema.notificationDestinations.lastError),
      ),
    );
}

export async function createApnsCredential(
  input: {
    topic: string;
    teamId: string;
    keyId: string;
    privateKey: string;
  } & Environments,
): Promise<ApnsCredentialView> {
  const id = newNotificationId();
  const topic = cleanTopic(input.topic);
  const teamId = cleanTeamId(input.teamId);
  assertEnvironment(input);
  assertTeam(topic, teamId, defaultTeamOf(topic));
  const sealed = sealKey(id, input.keyId, input.privateKey);
  await rejectTaken(topic, () =>
    db.transaction(async (tx) => {
      // The indexes let a production and a sandbox key in side by side, so
      // writers of one app take turns to see each other's team.
      await tx.execute(
        sql`select pg_advisory_xact_lock(${APNS_CREDENTIAL_LOCK_NS}, hashtext(${topic}))`,
      );
      const other = await tx.query.apnsCredentials.findFirst({
        where: { topic },
        columns: { teamId: true },
      });
      assertTeam(topic, teamId, other?.teamId ?? null);
      await tx.insert(schema.apnsCredentials).values({
        id,
        topic,
        teamId,
        ...sealed,
        production: input.production,
        sandbox: input.sandbox,
      });
      const { stored } = await devicesByCredential(tx);
      await clearErrors(tx, stored.get(id) ?? []);
    }),
  );
  closeApnsSessions();
  return credentialView(id);
}

/**
 * Put a new key in place of a credential's old one. Devices keep their
 * registration, and their next push is signed with the new key. The team
 * changes when an app is transferred; the topic never does, since another
 * bundle id is another app.
 */
export async function replaceApnsCredential(
  input: {
    id: string;
    keyId: string;
    privateKey: string;
    teamId?: string;
  } & Partial<Environments>,
): Promise<ApnsCredentialView> {
  const { id } = input;
  const existing = await db.query.apnsCredentials.findFirst({ where: { id } });
  if (!existing) notFound();
  const { topic } = existing;
  const teamId =
    input.teamId === undefined ? undefined : cleanTeamId(input.teamId);
  if (teamId) assertTeam(topic, teamId, defaultTeamOf(topic));
  const sealed = sealKey(id, input.keyId, input.privateKey);
  await rejectTaken(topic, () =>
    db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(schema.apnsCredentials)
        .where(eq(schema.apnsCredentials.id, id))
        .for('update');
      if (!row) notFound();
      const environments = {
        production: input.production ?? row.production,
        sandbox: input.sandbox ?? row.sandbox,
      };
      assertEnvironment(environments);
      const before = await devicesByCredential(tx);
      await tx
        .update(schema.apnsCredentials)
        .set({ ...sealed, ...environments, ...(teamId ? { teamId } : {}) })
        .where(eq(schema.apnsCredentials.id, id));
      const after = await devicesByCredential(tx);
      await clearErrors(tx, [
        ...new Set([
          ...(before.stored.get(id) ?? []),
          ...(after.stored.get(id) ?? []),
        ]),
      ]);
    }),
  );
  closeApnsSessions();
  return credentialView(id);
}

/**
 * Delete a credential. Its devices stay registered, with their routes and
 * groups: only the phone could register them again, and they work as soon as
 * their app has a key. Returns how many are left without one.
 */
export async function deleteApnsCredential(
  id: string,
): Promise<{ devicesWithoutKey: number }> {
  const devicesWithoutKey = await db.transaction(async (tx) => {
    const { stored, onlyStored } = await devicesByCredential(tx);
    const devices = stored.get(id) ?? [];
    const deleted = await tx
      .delete(schema.apnsCredentials)
      .where(eq(schema.apnsCredentials.id, id))
      .returning({ id: schema.apnsCredentials.id });
    if (deleted.length === 0) notFound();
    await clearErrors(tx, devices);
    return devices.filter((device) => onlyStored.has(device)).length;
  });
  closeApnsSessions();
  return { devicesWithoutKey };
}
