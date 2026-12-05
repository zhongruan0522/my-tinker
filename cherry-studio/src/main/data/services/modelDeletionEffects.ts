import { notifyDataApiDataChange } from '@data/dataApiDataChange'

/** Publish model-deletion effects so model caches refresh in every window. */
export function notifyModelsDeleted(uniqueModelIds: readonly string[]): void {
  if (uniqueModelIds.length === 0) return
  notifyDataApiDataChange([{ endpoint: '/models', kind: 'membership', entityIds: [...uniqueModelIds] }])
}
