import { db } from '~/db';

/**
 * Error code of the answer to a client whose deployment no longer fits the
 * live schema. The App SDK reads it (`data.ts`) to load the App again.
 */
export const DATA_STALE_CODE = 'ops.dataTable.clientStale';

/**
 * Whether a frontend or backend built for a superseded deployment may keep
 * using the Data Table API.
 *
 * A deploy or rollback leaves open pages running and lets retired backend
 * instances finish what they hold. Their requests are served against
 * the schema snapshot stored in the App's Data database, whose hash is the
 * App's `dataSchemaHash`. A superseded deployment recorded with that same
 * hash was built for exactly the schema that is live, so its calls stay
 * valid; any other deployment would run old code against a migrated schema
 * and is rejected as stale.
 */
export async function supersededDeploymentSharesDataSchema(
  id: string,
  deploymentId: string,
  currentDataSchemaHash: string | null | undefined,
): Promise<boolean> {
  if (!deploymentId || !currentDataSchemaHash) return false;
  const deployment = await db.query.deployments.findFirst({
    where: { id: deploymentId, appId: id },
    columns: { dataSchemaHash: true },
  });
  return deployment?.dataSchemaHash === currentDataSchemaHash;
}

/**
 * Whether the page that runs `deploymentId` uses Data Tables the live
 * deployment no longer has as they were: it must load again to go on.
 */
export async function deploymentDataIsStale(
  id: string,
  deploymentId: string,
): Promise<boolean> {
  const [app, deployment] = await Promise.all([
    db.query.apps.findFirst({
      where: { id },
      columns: {
        currentDeploymentId: true,
        capabilities: true,
        dataSchemaHash: true,
      },
    }),
    db.query.deployments.findFirst({
      where: { id: deploymentId, appId: id },
      columns: { dataSchemaHash: true },
    }),
  ]);
  if (!app || !deployment?.dataSchemaHash) return false;
  if (app.currentDeploymentId === deploymentId) return false;
  return (
    !app.capabilities?.dataTable ||
    app.dataSchemaHash !== deployment.dataSchemaHash
  );
}
