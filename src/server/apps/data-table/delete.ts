/** Server-only: permanent deletion for a disabled managed Data Table. */
import { eq } from 'drizzle-orm';
import { db, schema } from '~/db';
import { AppError } from '~server/errors';
import {
  type DatabaseContents,
  readDatabaseContents,
} from '../database-contents';
import { appDeployLock } from '../deploy-lock';
import { waitForDataMigrationBarrier } from './migrate';
import { dropAppDataDatabase, withAppDataCutoverLock } from './provision';
import { closeDataRealtime } from './realtime';

export const APP_DATA_DATABASE_NOT_PROVISIONED_ERROR =
  'Data Table database is not provisioned.';

/**
 * Delete a retained managed Data database after its capability is disabled.
 *
 * The App and Data cutover locks serialize this guard with deploy and rollback.
 * Capability gating prevents new Data requests while the realtime close and
 * migration barrier drain requests that passed their guard before disablement.
 * Registration is cleared only after both the database and role are gone.
 */
export async function deleteAppDataDatabase(
  id: string,
  /** What the person typed or saw; checked only when the caller asked. */
  confirmation?: { dbName: string; appName: string },
): Promise<{ ok: true; dbName: string; contents: DatabaseContents | null }> {
  return appDeployLock.withLock(id, () =>
    withAppDataCutoverLock(id, async () => {
      const app = await db.query.apps.findFirst({
        where: { id },
        columns: {
          name: true,
          status: true,
          capabilities: true,
          dataDbName: true,
          dataDbPasswordCiphertext: true,
          dataActivationId: true,
        },
      });
      if (!app) throw new Error(`App "${id}" not found.`);
      if (app.status === 'building') {
        throw new AppError(
          'Cannot delete the Data Table database while a deployment is in progress.',
          409,
          { code: 'ops.dataTable.deleteDeployInProgress' },
        );
      }
      if (app.capabilities?.dataTable) {
        throw new AppError(
          'Disable capabilities.dataTable before deleting the Data Table database.',
          409,
          { code: 'ops.dataTable.capabilityEnabled' },
        );
      }
      if (app.dataActivationId) {
        throw new AppError(
          'Cannot delete the Data Table database while a deployment is being finalized.',
          409,
          { code: 'ops.dataTable.deleteFinalizing' },
        );
      }
      if (!app.dataDbName) {
        throw new AppError(APP_DATA_DATABASE_NOT_PROVISIONED_ERROR, 409, {
          code: 'ops.dataTable.notProvisioned',
        });
      }
      if (confirmation && app.dataDbName !== confirmation.dbName) {
        throw new AppError(
          'Data Table database name confirmation does not match.',
          400,
          { code: 'ops.dataTable.nameMismatch' },
        );
      }

      if (confirmation && app.name !== confirmation.appName) {
        throw new AppError('App name confirmation does not match.', 400, {
          code: 'ops.appNameMismatch',
        });
      }

      await closeDataRealtime(id);
      // A failed first provisioning attempt can leave a reserved physical name
      // without a committed credential. No Data client can exist in that state,
      // so there is no migration/read transaction to drain before the forced
      // administrative drop.
      if (app.dataDbPasswordCiphertext) {
        await waitForDataMigrationBarrier(id);
      }
      const dbName = app.dataDbName;
      const contents = await readDatabaseContents(dbName);
      await dropAppDataDatabase(id);
      await db
        .update(schema.apps)
        .set({
          dataDbName: null,
          dataDbPasswordCiphertext: null,
          dataSchemaHash: null,
          dataActivationId: null,
        })
        .where(eq(schema.apps.id, id));
      return { ok: true, dbName, contents };
    }),
  );
}
