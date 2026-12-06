/**
 * Server functions for the comments and approval of content items (see
 * `./content-review`). Every function requires a session through
 * `authMiddleware` and acts in `context.workspace`. Changes that concern
 * other people notify their phones (`pushToUsersQuietly`).
 */
import { notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { setResponseStatus } from '@tanstack/react-start/server'
import type { Database } from '../db/client.server'
import { authMiddleware } from './auth-middleware'
import type { ContentItem } from './content'
import {
  addCommentSchema,
  decideApprovalSchema,
  deleteCommentSchema,
  itemReviewSchema,
  requestApprovalSchema,
} from './content-review'
import type { ContentApproval, ContentReview } from './content-review'
import * as review from './content-review.server'
import { getServerEnv } from './env.server'
import { createExpoPushSender, pushToUsersQuietly } from './push.server'
import type { UserNotification } from './push.server'

function found<T>(value: T | null): T {
  if (value === null) throw notFound()
  return value
}

/** Rule violations become 422; the message reaches the UI. */
async function withReviewErrors<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof review.ReviewRuleError) setResponseStatus(422)
    throw error
  }
}

async function notify(db: Database, notice: UserNotification) {
  const sender = createExpoPushSender({ accessToken: getServerEnv().EXPO_ACCESS_TOKEN })
  await pushToUsersQuietly(db, sender, [notice])
}

export const getItemReview = createServerFn({ method: 'GET' })
  .middleware([authMiddleware])
  .validator(itemReviewSchema)
  .handler(
    async ({ context, data }): Promise<ContentReview> =>
      found(await review.getItemReview(context.db, context.workspace.id, data.itemId)),
  )

export const listWorkspaceApprovals = createServerFn({ method: 'GET' })
  .middleware([authMiddleware])
  .handler(
    ({ context }): Promise<Array<ContentApproval>> =>
      review.listWorkspaceApprovals(context.db, context.workspace.id),
  )

export const listAwaitingMyApproval = createServerFn({ method: 'GET' })
  .middleware([authMiddleware])
  .handler(
    ({ context }): Promise<Array<{ item: ContentItem; approval: ContentApproval }>> =>
      review.listAwaitingMyApproval(
        context.db,
        context.workspace.id,
        context.user.id,
        context.workspace.role,
      ),
  )

export const addComment = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator(addCommentSchema)
  .handler(({ context, data }): Promise<ContentReview> =>
    withReviewErrors(async () => {
      const result = found(
        await review.addComment(context.db, context.workspace.id, data.itemId, context.user, data.body),
      )
      await notify(context.db, result.notice)
      return result.review
    }),
  )

export const deleteComment = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator(deleteCommentSchema)
  .handler(({ context, data }): Promise<{ itemId: string }> =>
    withReviewErrors(async () =>
      found(
        await review.deleteComment(
          context.db,
          context.workspace.id,
          data.commentId,
          context.user.id,
          context.workspace.role,
        ),
      ),
    ),
  )

export const requestApproval = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator(requestApprovalSchema)
  .handler(({ context, data }): Promise<ContentReview> =>
    withReviewErrors(async () => {
      const result = found(
        await review.requestApproval(context.db, context.workspace.id, data.itemId, context.user, data),
      )
      await notify(context.db, result.notice)
      return result.review
    }),
  )

export const decideApproval = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator(decideApprovalSchema)
  .handler(({ context, data }): Promise<ContentReview> =>
    withReviewErrors(async () => {
      const result = found(
        await review.decideApproval(
          context.db,
          context.workspace.id,
          data.itemId,
          { ...context.user, role: context.workspace.role },
          data,
        ),
      )
      await notify(context.db, result.notice)
      return result.review
    }),
  )

export const cancelApproval = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator(itemReviewSchema)
  .handler(({ context, data }): Promise<ContentReview> =>
    withReviewErrors(async () =>
      found(
        await review.cancelApproval(context.db, context.workspace.id, data.itemId, {
          ...context.user,
          role: context.workspace.role,
        }),
      ),
    ),
  )
