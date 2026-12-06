import { useCallback } from 'react'

import { useCherryCloudModelAvailability } from '@renderer/hooks/useCherryCloudModelAvailability'
import type { Model } from '@shared/data/types/model'

/** Cloud availability check for owners that independently validate model, provider and capability eligibility. */
export function useIsCherryCloudModelSelectable({ enabled = true }: { enabled?: boolean } = {}): (
  model: Model
) => boolean {
  const { isModelHidden, isModelUnavailable } = useCherryCloudModelAvailability(enabled)
  return useCallback(
    (model: Model) => !isModelHidden(model) && !isModelUnavailable(model),
    [isModelHidden, isModelUnavailable]
  )
}
