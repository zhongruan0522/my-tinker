import type { TFunction } from 'i18next'

import { Badge } from '@cherrystudio/ui'
import { isMac, isWin } from '@renderer/utils/platform'
import type { ExternalOpenTarget } from '@shared/types/externalApp'

export function getOpenTargetLabel(target: ExternalOpenTarget, t: TFunction): string {
  if (target.kind === 'file_manager') {
    if (isMac) return t('openTarget.file_manager.finder')
    if (isWin) return t('openTarget.file_manager.file_explorer')
    return t('openTarget.file_manager.files')
  }
  return target.name ?? t('openTarget.default_app')
}

export function getOpenTargetBadge(target: ExternalOpenTarget, t: TFunction) {
  if (target.kind !== 'system_default' || !target.name) return undefined
  return (
    <Badge variant="secondary" className="px-1.5 py-0 text-[10px] font-normal">
      {t('openTarget.default_app')}
    </Badge>
  )
}
