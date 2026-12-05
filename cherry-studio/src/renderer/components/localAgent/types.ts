import type { ModelDisplayTag } from '@renderer/utils/model'
import type { LocalAgentModelCatalog } from '@shared/ai/localAgent'

export type LocalAgentModelOption = LocalAgentModelCatalog['models'][number] & {
  group?: string
  providerId?: string
  apiModelId?: string
  source?: 'native' | 'gateway'
  tags?: readonly ModelDisplayTag[]
}

export type LocalAgentModelSourceRestrictions = Partial<Record<'native' | 'gateway', string>>
