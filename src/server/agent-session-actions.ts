/** Renaming and deleting chats, shared by the Web and the public API. */
import { eq } from 'drizzle-orm';
import { db, schema } from '~/db';
import { deleteAgentSessionAttachments } from './agent-attachments';
import { broadcastSessionWorkspaceCleanup } from './agent-runner/hub';
import { cancelAgentRun, getActiveAgentRun } from './agent-runs';

/** Renames a chat; false when there is no such chat. */
export async function renameAgentSession(
  id: string,
  title: string,
): Promise<boolean> {
  const rows = await db
    .update(schema.agentSessions)
    .set({ title: title.trim() })
    .where(eq(schema.agentSessions.id, id))
    .returning({ id: schema.agentSessions.id });
  return rows.length > 0;
}

/**
 * Deletes a chat with its runs, attachments and Runner workspace; false when
 * there is no such chat.
 */
export async function deleteAgentSession(id: string): Promise<boolean> {
  // Abort (and wait for) any in-flight run first. Otherwise the deletion
  // cascades the run rows while its model/tool execution keeps going in the
  // background — still running shell commands, deploys, etc. after the chat is
  // gone — and late event inserts would hit already-deleted rows.
  const active = await getActiveAgentRun(id);
  if (active) await cancelAgentRun(active.id);
  const rows = await db
    .delete(schema.agentSessions)
    .where(eq(schema.agentSessions.id, id))
    .returning({ id: schema.agentSessions.id });
  if (rows.length === 0) return false;
  broadcastSessionWorkspaceCleanup(id);
  await deleteAgentSessionAttachments(id);
  return true;
}
