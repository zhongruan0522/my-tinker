import { useNavigate, useSearch } from '@tanstack/react-router'
import { Filter } from 'lucide-react'
import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import {
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Tooltip
} from '@cherrystudio/ui'
import { usePersistCache } from '@data/hooks/useCache'
import { ResourceCatalogView } from '@renderer/components/resourceCatalog/catalog'
import { SettingsContentBody } from '@renderer/components/SettingsPrimitives'
import type { ResourceItem } from '@renderer/types/resourceCatalog'
import { cn } from '@renderer/utils/style'

type SkillScopeTab = 'all' | 'builtin'

export function SkillsSettings() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [enabledOnly, setEnabledOnly] = usePersistCache('settings.skills.enabled_only')
  // The scope lives in the route search so it survives the round-trip through the detail route.
  const search: { scope?: SkillScopeTab } = useSearch({ strict: false })
  const scope = search.scope ?? 'all'
  const setScope = (next: string) => void navigate({ to: '/settings/skills', search: { scope: next as SkillScopeTab } })
  const filterResource = useCallback(
    (resource: ResourceItem) =>
      resource.type === 'skill' &&
      (!enabledOnly || resource.raw.isGlobalEnabled) &&
      (scope === 'all' || resource.raw.scope === scope),
    [enabledOnly, scope]
  )
  const enabledOnlyLabel = t('settings.skills.enabledOnly')

  return (
    <SettingsContentBody
      className="min-h-0 flex-1 overflow-hidden p-0 pt-4"
      innerClassName="flex min-h-0 max-w-none flex-1 flex-col">
      <Tabs value={scope} onValueChange={setScope} className="min-h-0 flex-1">
        <TabsContent value={scope} className="mt-0 flex min-h-0 flex-1 flex-col">
          <ResourceCatalogView
            resourceType="skill"
            variant="settings"
            title={t('settings.skills.title')}
            toolbarLeading={
              <DropdownMenu>
                <Tooltip title={t('settings.skills.filterLabel')} asChild>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('settings.skills.filterLabel')}
                      className={cn('text-muted-foreground', enabledOnly && 'text-primary')}>
                      <Filter size={16} aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                </Tooltip>
                <DropdownMenuContent align="start" className="min-w-44">
                  <DropdownMenuCheckboxItem checked={enabledOnly} onCheckedChange={setEnabledOnly}>
                    {enabledOnlyLabel}
                  </DropdownMenuCheckboxItem>
                </DropdownMenuContent>
              </DropdownMenu>
            }
            toolbarFooter={
              <TabsList className="shrink-0 [&_[data-slot=tabs-trigger]]:px-4" aria-label={t('settings.skills.title')}>
                <TabsTrigger value="all">{t('common.all')}</TabsTrigger>
                <TabsTrigger value="builtin">{t('settings.skills.tabs.builtin')}</TabsTrigger>
              </TabsList>
            }
            className="min-h-0 flex-1"
            onOpenSkill={(skill) =>
              void navigate({ to: '/settings/skills/$skillId', params: { skillId: skill.id }, search: { scope } })
            }
            filterResource={filterResource}
          />
        </TabsContent>
      </Tabs>
    </SettingsContentBody>
  )
}
