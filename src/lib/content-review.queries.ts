/**
 * TanStack Query helpers for the comments and approval of content items.
 *
 * Reads:  useQuery(itemReviewQueryOptions(itemId)),
 *         useQuery(awaitingMyApprovalQueryOptions())
 * Writes: the hooks below; each puts the returned review in the cache and
 *         refreshes the approval lists. None shows a toast: the caller does.
 */
import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { contentKeys } from './content-cache'
import type { AddCommentInput, ContentReview, DecideApprovalInput, RequestApprovalInput } from './content-review'
import {
  addComment,
  cancelApproval,
  decideApproval,
  deleteComment,
  getItemReview,
  listAwaitingMyApproval,
  listWorkspaceApprovals,
  requestApproval,
} from './content-review.functions'

export function itemReviewQueryOptions(itemId: string) {
  return queryOptions({
    queryKey: contentKeys.review(itemId),
    queryFn: () => getItemReview({ data: { itemId } }),
  })
}

export function workspaceApprovalsQueryOptions() {
  return queryOptions({
    queryKey: [...contentKeys.approvals(), 'all'],
    queryFn: () => listWorkspaceApprovals(),
  })
}

export function awaitingMyApprovalQueryOptions() {
  return queryOptions({
    queryKey: [...contentKeys.approvals(), 'mine'],
    queryFn: () => listAwaitingMyApproval(),
  })
}

function settle(queryClient: QueryClient, itemId: string, next: ContentReview) {
  queryClient.setQueryData(contentKeys.review(itemId), next)
  void queryClient.invalidateQueries({ queryKey: contentKeys.approvals() })
}

export function useAddComment(itemId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: Omit<AddCommentInput, 'itemId'>) =>
      addComment({ data: { ...input, itemId } }),
    onSuccess: (next) => settle(queryClient, itemId, next),
  })
}

export function useDeleteComment(itemId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (commentId: string) => deleteComment({ data: { commentId } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: contentKeys.review(itemId) }),
  })
}

export function useRequestApproval(itemId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: Omit<RequestApprovalInput, 'itemId'>) =>
      requestApproval({ data: { ...input, itemId } }),
    onSuccess: (next) => settle(queryClient, itemId, next),
  })
}

export function useDecideApproval(itemId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: Omit<DecideApprovalInput, 'itemId'>) =>
      decideApproval({ data: { ...input, itemId } }),
    onSuccess: (next) => settle(queryClient, itemId, next),
  })
}

export function useCancelApproval(itemId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => cancelApproval({ data: { itemId } }),
    onSuccess: (next) => settle(queryClient, itemId, next),
  })
}
