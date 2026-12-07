import type React from 'react'

import type { TreeListSlotArgs } from '@cherrystudio/ui'

export type FileTreeNodeKind = 'file' | 'folder'

export interface FileTreeNode {
  id: string
  name: string
  kind: FileTreeNodeKind
  /** Canonical path consumed by @pierre/trees for model preparation. */
  path: string
  children?: FileTreeNode[]
}

export interface FileTreeProps {
  nodes: FileTreeNode[]

  /** Accessible name for the tree surface. */
  ariaLabel?: string

  expandedIds?: ReadonlySet<string>
  defaultExpandedIds?: ReadonlySet<string>
  onExpandedChange?: (next: ReadonlySet<string>) => void

  selectedId?: string | null
  defaultSelectedId?: string | null
  onSelectedChange?: (id: string | null) => void

  /**
   * When false, folders show only the chevron and file icons take the chevron column,
   * so sibling folder and file names align. Default: true.
   */
  showFolderIcons?: boolean
  /** Override default folder/file icons. */
  fileIcon?: (node: FileTreeNode) => React.ReactNode
  folderIcon?: (node: FileTreeNode, expanded: boolean) => React.ReactNode

  /** Override the virtualizer slot. Default uses DynamicVirtualList. */
  renderList?: (args: TreeListSlotArgs<FileTreeNode>) => React.ReactNode
  /** Content spacing for the default virtual list. */
  contentProps?: React.ComponentProps<'div'>
  /** When true, folder rows are treated as sticky headers by the default virtualizer. Default: true. */
  stickyFolders?: boolean

  /** When true, renders a controlled search input above the tree. Filtering is the caller's responsibility - pass already-filtered `nodes`. */
  showSearch?: boolean
  /** Controlled search keyword. Required when `showSearch` is true. */
  searchKeyword?: string
  /** Fires on every keystroke in the search input. */
  onSearchKeywordChange?: (keyword: string) => void
  /** Placeholder for the search input. */
  searchPlaceholder?: string
  /** Accessible label for the search clear button. */
  searchClearLabel?: string
  searchClassName?: string
}
