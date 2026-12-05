import { MockUsePreferenceUtils } from '@test-mocks/renderer/usePreference'
import '@testing-library/jest-dom/vitest'
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type * as CherryStudioUi from '@cherrystudio/ui'
import type * as CodeStyleModule from '@renderer/hooks/useCodeStyle'
import type { AbsoluteFilePath } from '@shared/types/file'

import MarkdownFilePreview from '../MarkdownFilePreview'

const mocks = vi.hoisted(() => ({
  readText: vi.fn()
}))

// Code-block actions come from the real shared Markdown stack; opt into it instead of the renderer-wide stand-in.
vi.mock('@cherrystudio/ui', async (importOriginal) => importOriginal<typeof CherryStudioUi>())

vi.mock('@renderer/components/CodeViewer', () => ({
  default: ({ value }: { value: string }) => <pre aria-label="Code viewer">{value}</pre>
}))

vi.mock('@renderer/hooks/useCodeStyle', async (importOriginal) => ({
  ...(await importOriginal<typeof CodeStyleModule>()),
  useCodeStyle: () => ({ activeCmTheme: 'light' }),
  useCmTheme: () => 'light'
}))

vi.mock('@renderer/services/PyodideService', () => ({
  pyodideService: { runScript: vi.fn() }
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

const filePath = '/tmp/project/docs/DESIGN.md' as AbsoluteFilePath

describe('MarkdownFilePreview code blocks', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    MockUsePreferenceUtils.resetMocks()
    MockUsePreferenceUtils.setMultiplePreferenceValues({
      'chat.code.execution.enabled': true,
      'chat.code.execution.timeout_minutes': 1,
      'chat.code.collapsible': false,
      'chat.code.wrappable': true,
      'chat.code.image_tools': false,
      'chat.message.font_size': 14,
      'chat.code.show_line_numbers': false,
      'chat.code.editor.enabled': true,
      'chat.code.editor.autocompletion': true,
      'chat.code.editor.fold_gutter': false,
      'chat.code.editor.highlight_active_line': false,
      'chat.code.editor.keymap': false,
      'chat.code.editor.theme_light': 'auto',
      'chat.code.editor.theme_dark': 'auto'
    })
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        fs: { readText: mocks.readText }
      }
    })
  })

  it('keeps passive fenced-code actions without chat execution or HTML artifact controls', async () => {
    mocks.readText.mockResolvedValue(
      '```python\nprint("not executed")\n```\n\n```html\n<button>Not an artifact</button>\n```'
    )

    render(
      <MarkdownFilePreview
        filePath={filePath}
        fileName="DESIGN.md"
        metadata={{ size: 128, modifiedAt: 1 }}
        refreshKey={0}
        type="artifact"
      />
    )

    const codeBlocks = await screen.findAllByLabelText('Code viewer')
    expect(codeBlocks[0]).toHaveTextContent('print("not executed")')
    expect(codeBlocks[1]).toHaveTextContent('<button>Not an artifact</button>')
    expect(await screen.findAllByRole('button', { name: 'code_block.copy.source' })).toHaveLength(2)
    expect(screen.queryByRole('button', { name: 'code_block.run' })).not.toBeInTheDocument()
  })
})
