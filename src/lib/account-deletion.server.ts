/**
 * Deleting a user's account (App Store guideline 5.1.1(v): an app that lets
 * people sign up must let them delete their account from inside the app).
 *
 * Content belongs to workspaces, not to people, and `createdById` columns are
 * `onDelete: 'restrict'`, so a plain `DELETE FROM user` fails for anyone who
 * ever created something. For each workspace the user belongs to:
 *
 * - **Only member:** the workspace goes away with everything in it: items
 *   and their media in R2 (`deleteContentItemWithAssets`), social connections
 *   (revoked upstream when possible), publish jobs, metrics and credentials.
 * - **Shared:** the workspace and its content stay. What the user created or
 *   connected, and the invitations they sent, pass to an owner. When the user
 *   was the only owner, the oldest admin (or, without admins, the oldest
 *   member) becomes owner first.
 *
 * The user row is deleted last; its sessions, accounts and memberships
 * cascade. D1 has no interactive transactions, so every step is idempotent:
 * when one fails, running the deletion again finishes the job.
 */
import { and, asc, eq, inArray, ne } from 'drizzle-orm'
import type { Database } from '../db/client.server'
import {
  contentAsset,
  contentDesign,
  contentDesignVersion,
  contentItem,
  contentPhotoEdit,
  contentPhotoEditVersion,
  invitation,
  mcpWorkspaceState,
  member,
  organization,
  socialConnection,
  socialMetricSnapshot,
  socialPublishJob,
  user,
} from '../db/schema'
import type { MediaBucket } from './content-assets.server'
import { deleteContentItemWithAssets } from './content-assets.server'
import { parseRoles } from './workspace'

export type AccountDeletionDeps = {
  db: Database
  bucket: MediaBucket
  /**
   * Revokes a workspace's social connections upstream (treg, Zernio) before
   * their rows are deleted. Best-effort: failures are logged and the local
   * rows are deleted anyway.
   */
  revokeConnections?: (organizationId: string) => Promise<void>
}

export type AccountDeletionResult = {
  /** Workspaces deleted because the user was their only member. */
  deletedWorkspaceIds: Array<string>
  /** Shared workspaces kept, with the member who took over the user's content. */
  transferred: Array<{ organizationId: string; heirUserId: string; promotedToOwner: boolean }>
}

type MemberRow = { id: string; userId: string; role: string }

const hasRole = (row: MemberRow, role: string) => parseRoles(row.role).includes(role)

/**
 * Picks who inherits the leaving user's content in a shared workspace: an
 * owner who stays, else the oldest admin, else the oldest member (`others`
 * is ordered by join date). `promote` says whether that person must become
 * owner, because the workspace would otherwise have none.
 */
export function chooseHeir(others: ReadonlyArray<MemberRow>): { heir: MemberRow; promote: boolean } {
  if (others.length === 0) throw new Error('chooseHeir needs at least one other member.')
  const owner = others.find((row) => hasRole(row, 'owner'))
  if (owner) return { heir: owner, promote: false }
  const admin = others.find((row) => hasRole(row, 'admin'))
  return { heir: admin ?? others[0]!, promote: true }
}

async function transferWorkspace(
  db: Database,
  organizationId: string,
  userId: string,
  others: ReadonlyArray<MemberRow>,
) {
  const { heir, promote } = chooseHeir(others)
  const items = db
    .select({ id: contentItem.id })
    .from(contentItem)
    .where(eq(contentItem.organizationId, organizationId))
  const designs = db
    .select({ id: contentDesign.id })
    .from(contentDesign)
    .where(inArray(contentDesign.contentItemId, items))
  const edits = db
    .select({ id: contentPhotoEdit.id })
    .from(contentPhotoEdit)
    .where(inArray(contentPhotoEdit.contentItemId, items))
  const to = heir.userId

  const reassign = [
    db
      .update(contentItem)
      .set({ createdById: to })
      .where(and(eq(contentItem.organizationId, organizationId), eq(contentItem.createdById, userId))),
    db
      .update(contentAsset)
      .set({ createdById: to })
      .where(and(inArray(contentAsset.contentItemId, items), eq(contentAsset.createdById, userId))),
    db
      .update(contentDesign)
      .set({ createdById: to })
      .where(and(inArray(contentDesign.contentItemId, items), eq(contentDesign.createdById, userId))),
    db
      .update(contentDesignVersion)
      .set({ createdById: to })
      .where(
        and(inArray(contentDesignVersion.designId, designs), eq(contentDesignVersion.createdById, userId)),
      ),
    db
      .update(contentPhotoEdit)
      .set({ createdById: to })
      .where(and(inArray(contentPhotoEdit.contentItemId, items), eq(contentPhotoEdit.createdById, userId))),
    db
      .update(contentPhotoEditVersion)
      .set({ createdById: to })
      .where(
        and(inArray(contentPhotoEditVersion.editId, edits), eq(contentPhotoEditVersion.createdById, userId)),
      ),
    db
      .update(socialConnection)
      .set({ connectedById: to })
      .where(
        and(eq(socialConnection.organizationId, organizationId), eq(socialConnection.connectedById, userId)),
      ),
    // Pending invitations would otherwise cascade away with the inviter.
    db
      .update(invitation)
      .set({ inviterId: to })
      .where(and(eq(invitation.organizationId, organizationId), eq(invitation.inviterId, userId))),
  ] as const
  const promotion = db.update(member).set({ role: 'owner' }).where(eq(member.id, heir.id))
  // One batch: atomic on D1.
  await (promote ? db.batch([promotion, ...reassign]) : db.batch(reassign))
  return { organizationId, heirUserId: to, promotedToOwner: promote }
}

async function deleteWorkspace(deps: AccountDeletionDeps, organizationId: string) {
  const { db } = deps
  const items = await db
    .select({ id: contentItem.id })
    .from(contentItem)
    .where(eq(contentItem.organizationId, organizationId))
  // Each item takes its assets, designs, photo edits (rows and R2 objects),
  // publish jobs and metric snapshots with it.
  for (const item of items) {
    await deleteContentItemWithAssets(db, deps.bucket, organizationId, item.id)
  }

  if (deps.revokeConnections) {
    await deps.revokeConnections(organizationId).catch((error: unknown) => {
      console.error('[account-deletion] could not revoke connections of', organizationId, error)
    })
  }

  // What still points at the workspace with `onDelete: 'restrict'`. Members,
  // invitations and the workspace's Zernio key cascade with it.
  await db.batch([
    db.delete(socialMetricSnapshot).where(eq(socialMetricSnapshot.organizationId, organizationId)),
    db.delete(socialPublishJob).where(eq(socialPublishJob.organizationId, organizationId)),
    db.delete(socialConnection).where(eq(socialConnection.organizationId, organizationId)),
    db.delete(mcpWorkspaceState).where(eq(mcpWorkspaceState.organizationId, organizationId)),
    db.delete(organization).where(eq(organization.id, organizationId)),
  ])
}

/**
 * Deletes the user and handles each of their workspaces as described at the
 * top of this module. The caller must already have confirmed the user's
 * identity (password).
 */
export async function deleteUserAccount(
  deps: AccountDeletionDeps,
  userId: string,
): Promise<AccountDeletionResult> {
  const { db } = deps
  const memberships = await db
    .select({ organizationId: member.organizationId })
    .from(member)
    .where(eq(member.userId, userId))

  const result: AccountDeletionResult = { deletedWorkspaceIds: [], transferred: [] }
  for (const { organizationId } of memberships) {
    const others = await db
      .select({ id: member.id, userId: member.userId, role: member.role })
      .from(member)
      .where(and(eq(member.organizationId, organizationId), ne(member.userId, userId)))
      .orderBy(asc(member.createdAt), asc(member.id))
    if (others.length === 0) {
      await deleteWorkspace(deps, organizationId)
      result.deletedWorkspaceIds.push(organizationId)
    } else {
      result.transferred.push(await transferWorkspace(db, organizationId, userId, others))
    }
  }

  // Sessions, accounts, memberships, MCP state and flag overrides cascade.
  await db.delete(user).where(eq(user.id, userId))
  return result
}
