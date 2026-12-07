import { _api } from '@iconify/react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type * as CherryStudioUi from '@cherrystudio/ui'

vi.mock('@cherrystudio/ui', async (importOriginal) => importOriginal<typeof CherryStudioUi>())
vi.unmock('@iconify/react')

import { FileTree } from '../FileTree'
import type { FileTreeNode, FileTreeProps } from '../types'

afterEach(() => {
  cleanup()
})

const nodes: FileTreeNode[] = [
  {
    id: 'root',
    name: 'Root',
    kind: 'folder',
    path: 'root',
    children: [
      { id: 'a', name: 'A.md', kind: 'file', path: 'root/a.md' },
      { id: 'config', name: 'config.json', kind: 'file', path: 'root/config.json' },
      {
        id: 'sub',
        name: 'Sub',
        kind: 'folder',
        path: 'root/sub',
        children: [{ id: 'b', name: 'B.md', kind: 'file', path: 'root/sub/b.md' }]
      }
    ]
  }
]

/**
 * Bypass virtualization in tests by rendering a plain list - DynamicVirtualList
 * needs a sized scroll container which jsdom does not provide.
 */
const passthroughRenderList: NonNullable<FileTreeProps['renderList']> = ({ flat, renderItem }) => (
  <div data-testid="passthrough-list">{flat.map((_item, index) => renderItem(index))}</div>
)

describe('FileTree', () => {
  it('renders rows without drag support', () => {
    render(<FileTree nodes={nodes} defaultExpandedIds={new Set(['root'])} renderList={passthroughRenderList} />)
    const rootRow = screen.getByText('Root').closest('[data-node-id="root"]')!
    expect(rootRow).toHaveAttribute('draggable', 'false')
  })

  it('toggles expand on folder row click', async () => {
    const user = userEvent.setup()
    render(<FileTree nodes={nodes} renderList={passthroughRenderList} />)
    expect(screen.queryByText('A.md')).toBeNull()
    await user.click(screen.getByText('Root'))
    expect(screen.getByText('A.md')).toBeInTheDocument()
  })

  it('exposes tree semantics and supports keyboard expansion and selection', async () => {
    const onSelectedChange = vi.fn()
    const user = userEvent.setup()
    render(
      <FileTree
        nodes={nodes}
        ariaLabel="Source files"
        onSelectedChange={onSelectedChange}
        renderList={passthroughRenderList}
      />
    )

    expect(screen.getByRole('tree', { name: 'Source files' })).toBeInTheDocument()
    const rootRow = screen.getByRole('treeitem', { name: 'Root' })
    rootRow.focus()
    await user.keyboard('{Enter}')

    expect(rootRow).toHaveAttribute('aria-expanded', 'true')
    const markdownRow = screen.getByRole('treeitem', { name: 'A.md' })
    markdownRow.focus()
    await user.keyboard(' ')

    expect(onSelectedChange).toHaveBeenLastCalledWith('a')
  })

  it('reports selection through onSelectedChange', async () => {
    const onSelectedChange = vi.fn()
    const user = userEvent.setup()
    render(<FileTree nodes={nodes} onSelectedChange={onSelectedChange} renderList={passthroughRenderList} />)
    await user.click(screen.getByText('Root'))
    expect(onSelectedChange).toHaveBeenCalledWith('root')
  })
})

describe('FileTree - search box', () => {
  it('reflects the controlled keyword and reports input changes', () => {
    const onSearchKeywordChange = vi.fn()
    render(
      <FileTree
        nodes={nodes}
        showSearch
        searchKeyword="hello"
        onSearchKeywordChange={onSearchKeywordChange}
        renderList={passthroughRenderList}
      />
    )
    const input = screen.getByTestId<HTMLInputElement>('file-tree-search-input')
    expect(input.value).toBe('hello')
    fireEvent.change(input, { target: { value: 'updated' } })
    expect(onSearchKeywordChange).toHaveBeenCalledWith('updated')
  })

  it('labels the clear button with searchClearLabel', async () => {
    const onSearchKeywordChange = vi.fn()
    const user = userEvent.setup()
    render(
      <FileTree
        nodes={nodes}
        showSearch
        searchKeyword="abc"
        searchClearLabel="Clear files search"
        onSearchKeywordChange={onSearchKeywordChange}
        renderList={passthroughRenderList}
      />
    )

    await user.click(screen.getByLabelText('Clear files search'))
    expect(onSearchKeywordChange).toHaveBeenCalledWith('')
  })

  it('clears the keyword via the clear button', async () => {
    const onSearchKeywordChange = vi.fn()
    const user = userEvent.setup()
    render(
      <FileTree
        nodes={nodes}
        showSearch
        searchKeyword="abc"
        onSearchKeywordChange={onSearchKeywordChange}
        renderList={passthroughRenderList}
      />
    )
    await user.click(screen.getByLabelText('Clear search'))
    expect(onSearchKeywordChange).toHaveBeenCalledWith('')
  })
})

// Folder names must resolve to bundled assets in both disclosure states, without an API request.
it('renders folder icons offline before and after expansion', async () => {
  const originalFetch = _api.getFetch()
  const offlineFetch = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'))
  _api.setFetch(offlineFetch)
  const view = render(<FileTree nodes={nodes} renderList={passthroughRenderList} />)
  try {
    const rootRow = screen.getByRole('treeitem', { name: 'Root' })
    expect(rootRow.querySelector('svg.iconify')).toBeVisible()
    await userEvent.click(screen.getByText('Root'))
    expect(rootRow.querySelector('svg.iconify')).toBeVisible()
    expect(offlineFetch).not.toHaveBeenCalled()
  } finally {
    view.unmount()
    if (originalFetch) _api.setFetch(originalFetch)
  }
})
