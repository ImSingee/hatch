/** Renaming and deleting chats, shared by the Web and the public API. */
import { eq } from 'drizzle-orm';
import { db, schema } from '~/db';
import { isSafePathSegment } from '~agent/paths';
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
 * there is no such chat. The file cleanup runs even then, so retrying a
 * deletion whose cleanup failed after the row was gone finishes it.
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
  // Attachments and workspaces are stored only under ids that are safe path
  // segments, so any other id has no files to remove.
  if (isSafePathSegment(id)) {
    broadcastSessionWorkspaceCleanup(id);
    await deleteAgentSessionAttachments(id);
  }
  return rows.length > 0;
}
