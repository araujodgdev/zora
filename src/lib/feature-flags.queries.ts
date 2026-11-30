import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { FeatureFlagKey, FeatureFlagState } from './feature-flags'
import {
  getMyFeatureFlags,
  listAdminFeatureFlags,
  removeFeatureFlagUser,
  setFeatureFlagUser,
  updateFeatureFlag,
} from './feature-flags.functions'

export const featureFlagKeys = {
  all: ['feature-flags'] as const,
  mine: () => [...featureFlagKeys.all, 'mine'] as const,
  admin: () => [...featureFlagKeys.all, 'admin'] as const,
}

/** The flags that are on for the signed-in user. */
export function myFeatureFlagsQueryOptions() {
  return queryOptions({
    queryKey: featureFlagKeys.mine(),
    queryFn: () => getMyFeatureFlags(),
    staleTime: 60_000,
  })
}

/** Every flag with its state and per-user overrides (platform admins only). */
export function adminFeatureFlagsQueryOptions() {
  return queryOptions({
    queryKey: featureFlagKeys.admin(),
    queryFn: () => listAdminFeatureFlags(),
  })
}

/**
 * Whether a feature is on for the signed-in user. `false` while loading or
 * on error, so a feature never flashes on. Inside the app shell only.
 */
export function useFeatureFlag(key: FeatureFlagKey): boolean {
  const { data } = useQuery(myFeatureFlagsQueryOptions())
  return data?.[key] === true
}

/** Changes a flag's state from the admin panel. */
export function useUpdateFeatureFlag() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (data: { key: string; state: FeatureFlagState }) => updateFeatureFlag({ data }),
    onError: (error) => toast.error(error.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: featureFlagKeys.all }),
  })
}

/** Grants or blocks a flag for one user (by email) from the admin panel. */
export function useSetFeatureFlagUser() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (data: { key: string; email: string; enabled: boolean }) =>
      setFeatureFlagUser({ data }),
    onError: (error) => toast.error(error.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: featureFlagKeys.all }),
  })
}

/** Removes a per-user override from the admin panel. */
export function useRemoveFeatureFlagUser() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (data: { key: string; userId: string }) => removeFeatureFlagUser({ data }),
    onError: (error) => toast.error(error.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: featureFlagKeys.all }),
  })
}
