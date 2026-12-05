import { ipcApi } from '@renderer/ipc'
import type { ExternalOpenTargetResult } from '@shared/types/externalApp'

export type ExternalOpenTargetPathKind = ExternalOpenTargetResult['pathKind']

class ExternalOpenTargetService {
  list(targetPath: string, pathKind: ExternalOpenTargetPathKind): Promise<ExternalOpenTargetResult> {
    return ipcApi.request('external_app.target.list', { targetPath, pathKind })
  }

  open(targetPath: string, pathKind: ExternalOpenTargetPathKind, targetId: string): Promise<void> {
    return ipcApi.request('external_app.target.open', { targetPath, pathKind, targetId })
  }
}

export const externalOpenTargetService = new ExternalOpenTargetService()
