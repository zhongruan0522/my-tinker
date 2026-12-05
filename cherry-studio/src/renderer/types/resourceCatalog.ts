import type { Assistant } from '@shared/data/types/assistant'
import type { Prompt } from '@shared/data/types/prompt'
import type { InstalledSkill, SkillCatalogEntry } from '@shared/types/skill'

export type ResourceType = 'assistant' | 'skill' | 'prompt'

export type ResourceEditDialogTarget = {
  id: string
  /** Deep-link ID naming the page to open (e.g. `prompt`, `tools.knowledge`); see `resolveInitialEditPage`. */
  initialTab?: string
}

export type SortKey = 'updatedAt' | 'createdAt' | 'name'

interface ResourceItemBase<TType extends ResourceType, TRaw> {
  id: string
  type: TType
  name: string
  description: string
  avatar: string
  avatarSrc?: string
  model?: string
  createdAt: string
  updatedAt: string
  raw: TRaw
}

export type ResourceItem =
  | (ResourceItemBase<'assistant', Assistant> & { groupId?: string; groupName?: string })
  | (ResourceItemBase<'skill', InstalledSkill & Partial<Pick<SkillCatalogEntry, 'scope'>>> & {
      groupId?: never
      groupName?: never
    })
  | (ResourceItemBase<'prompt', Prompt> & { groupId?: never; groupName?: never })

export interface GroupItem {
  id: string
  name: string
  count: number
}

export interface ResourceTypeUIConfig {
  icon: React.ElementType
  color: string
}
