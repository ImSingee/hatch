/** Renaming and deleting chats, shared by the Web and the public API. */
import { eq } from 'drizzle-orm';
import { db, schema } from '~/db';
import { deleteAgentSessionAttachments } from './agent-attachments';
import { broadcastSessionWorkspaceCleanup } from './agent-runner/hub';
import { cancelAgentRun, getActiveAgentRun } from './agent-runs';
import { AppError } from './errors';

/**
 * Renames a chat to the trimmed title; false when there is no such chat.
 * A title that trimming empties (only spaces or other Unicode whitespace) is
 * rejected rather than stored.
 */
export async function renameAgentSession(
  id: string,
  title: string,
): Promise<boolean> {
  const trimmed = title.trim();
  if (!trimmed) throw new AppError('The chat title must not be blank.', 400);
  const rows = await db
    .update(schema.agentSessions)
    .set({ title: trimmed })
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
  // Remove files only under the id the database deleted. An id that matched
  // no chat may still name a live chat's directory on a case-insensitive
  // file system (its uppercased id, say). Files a deletion leaves behind (a
  // crash after the row went) are swept later: attachments by
  // `pruneOrphanedAgentAttachmentSessions` (retention) and workspaces by
  // `reconcileRunnerWorkspaces` when a Runner reconnects.
  for (const row of rows) {
    broadcastSessionWorkspaceCleanup(row.id);
    await deleteAgentSessionAttachments(row.id);
  }
  return rows.length > 0;
}
