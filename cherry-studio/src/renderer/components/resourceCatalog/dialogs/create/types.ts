import type { AssistantCreateValues } from '@shared/ai/assistantCreateDto'
import type { UniqueModelId } from '@shared/data/types/model'

/**
 * An uploaded avatar held until the resource exists; an Assistant saves it right after create.
 */
export type AvatarImageDraft = {
  /** Prepared by `prepareAvatarImage`. */
  data: Uint8Array<ArrayBuffer>
  previewUrl: string
}

/**
 * Internal react-hook-form state for the stepped create wizard.
 *
 * Field names are deliberately aligned with the shared edit-dialog field
 * components (`avatar`, `name`, `description`, `modelId`) so those components
 * can be reused as-is.
 */
export type ResourceCreateWizardFormValues = {
  avatar: string
  /** Shown instead of `avatar` while set; the emoji stays the fallback. */
  avatarImage: AvatarImageDraft | null
  name: string
  description: string
  modelId: UniqueModelId | null
  prompt: string
  knowledgeBaseIds: string[]
  // set only by auto create
  mcpServerIds: string[]
  enableWebSearch: boolean
}

/**
 * Validated submit payload handed to the caller's `onSubmit`. `modelId` is
 * guaranteed non-null (both the basic step and the entry view require a model).
 */
export type ResourceCreateWizardValues = AssistantCreateValues
