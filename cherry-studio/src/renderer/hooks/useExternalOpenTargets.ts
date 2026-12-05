import { useCallback } from 'react'
import useSWRImmutable from 'swr/immutable'

import {
  type ExternalOpenTargetPathKind,
  externalOpenTargetService
} from '@renderer/services/externalOpenTargetService'
import type { ExternalOpenTarget } from '@shared/types/externalApp'

export function useExternalOpenTargets(
  targetPath: string,
  pathKind: ExternalOpenTargetPathKind,
  options?: { enabled?: boolean }
) {
  const query = useSWRImmutable(
    options?.enabled === false ? null : ['external-open-targets', pathKind, targetPath],
    () => externalOpenTargetService.list(targetPath, pathKind),
    { shouldRetryOnError: false }
  )
  const resolvedPathKind = query.data?.pathKind ?? pathKind

  const openTarget = useCallback(
    (target: ExternalOpenTarget) => externalOpenTargetService.open(targetPath, resolvedPathKind, target.id),
    [resolvedPathKind, targetPath]
  )

  return {
    ...query,
    targets: query.data?.targets ?? [],
    openTarget
  }
}
