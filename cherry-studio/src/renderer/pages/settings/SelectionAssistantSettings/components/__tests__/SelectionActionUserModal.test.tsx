import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import type { CustomSelectionAction } from '@shared/types/selection'

import SelectionActionUserModal from '../SelectionActionUserModal'

vi.mock('@renderer/components/Avatar/ModelAvatar', () => ({
  default: () => null
}))

vi.mock('@renderer/components/CopyButton', () => ({
  default: () => null
}))

vi.mock('@renderer/hooks/useAssistant', () => ({
  useAssistants: () => ({
    assistants: [
      { id: 'assistant-1', name: 'Writer' },
      { id: 'assistant-2', name: 'Editor' }
    ]
  })
}))

vi.mock('@renderer/hooks/useModel', () => ({
  useDefaultModel: () => ({ defaultModel: undefined })
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

describe('SelectionActionUserModal', () => {
  it('submits the complete long prompt', () => {
    const longPrompt = 'Keep the prompt inside the dialog.\n'.repeat(200)
    const onOk = vi.fn()
    const editingAction: CustomSelectionAction = {
      id: 'user-long-prompt',
      name: 'Long prompt',
      enabled: true,
      isBuiltIn: false,
      runner: 'default',
      prompt: longPrompt
    }

    render(<SelectionActionUserModal isModalOpen editingAction={editingAction} onOk={onOk} onCancel={vi.fn()} />)

    const prompt = screen.getByPlaceholderText('selection.settings.user_modal.prompt.placeholder')

    expect(prompt).toHaveValue(longPrompt)

    const confirmButton = screen.getByRole('button', { name: 'common.confirm' })
    expect(confirmButton).toBeVisible()

    fireEvent.click(confirmButton)

    expect(onOk).toHaveBeenCalledWith(editingAction)
  })

  it('restores the previous assistant after switching to another runner and back', () => {
    const onOk = vi.fn()
    const editingAction: CustomSelectionAction = {
      id: 'user-assistant',
      name: 'Polish',
      enabled: true,
      isBuiltIn: false,
      runner: 'assistant',
      assistantId: 'assistant-2'
    }
    render(<SelectionActionUserModal isModalOpen editingAction={editingAction} onOk={onOk} onCancel={vi.fn()} />)

    fireEvent.click(screen.getByRole('radio', { name: 'selection.settings.user_modal.model.default' }))
    fireEvent.click(screen.getByRole('radio', { name: 'selection.settings.user_modal.model.assistant' }))
    fireEvent.click(screen.getByRole('button', { name: 'common.confirm' }))

    expect(onOk).toHaveBeenCalledWith(expect.objectContaining({ runner: 'assistant', assistantId: 'assistant-2' }))
  })

  it('keeps the assistant choice when the action switches to the default model', () => {
    const onOk = vi.fn()
    const editingAction: CustomSelectionAction = {
      id: 'user-assistant',
      name: 'Polish',
      enabled: true,
      isBuiltIn: false,
      runner: 'assistant',
      assistantId: 'assistant-2'
    }
    render(<SelectionActionUserModal isModalOpen editingAction={editingAction} onOk={onOk} onCancel={vi.fn()} />)

    fireEvent.click(screen.getByRole('radio', { name: 'selection.settings.user_modal.model.default' }))
    fireEvent.click(screen.getByRole('button', { name: 'common.confirm' }))

    expect(onOk).toHaveBeenCalledWith({ ...editingAction, runner: 'default' })
  })
})
