import type { ComponentType } from 'react'

import type { FileLocation } from '@renderer/types/fileLocation'
import type { AbsoluteFilePath, PhysicalFileMetadata } from '@shared/types/file'

/** The size and modification time of the loaded file, as far as preview plugins need to know it. */
export type FilePreviewFileMetadata = Pick<Extract<PhysicalFileMetadata, { kind: 'file' }>, 'size' | 'modifiedAt'>
export type FilePreviewMetadataRequest = () => Promise<PhysicalFileMetadata | null>
export type FilePreviewType = 'artifact' | 'file'

export interface FilePreviewPluginProps {
  location?: FileLocation
  filePath: AbsoluteFilePath
  fileName: string
  metadata: FilePreviewFileMetadata
  /** Shares the host's current metadata request, including while an earlier preview is retained. */
  metadataRequest?: FilePreviewMetadataRequest
  refreshKey: number
  type?: FilePreviewType
}

export interface FilePreviewPlugin {
  id: string
  extensions: readonly string[]
  load: () => Promise<{ default: ComponentType<FilePreviewPluginProps> }>
}
