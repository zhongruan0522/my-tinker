import { Check, FolderSearch, Import, Loader2, TriangleAlert } from 'lucide-react'
import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  Button,
  Center,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  EmptyState,
  ScrollArea,
  Spinner
} from '@cherrystudio/ui'
import { ResourceCatalogSearchInput } from '@renderer/components/resourceCatalog/ResourceCatalogSearchInput'
import { useSystemSkills } from '@renderer/hooks/useSkills'
import { toast } from '@renderer/services/toast'
import type { SystemSkillCandidate } from '@shared/types/skill'

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function SystemSkillDialog({ open, onOpenChange }: Props) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const { skills, loading, error, importSkill, importing } = useSystemSkills(open)
  const visibleSkills = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase()
    if (!normalizedQuery) return skills

    return skills.filter((skill) =>
      [skill.name, skill.description].some((value) => value?.toLowerCase().includes(normalizedQuery))
    )
  }, [query, skills])

  const handleImport = useCallback(
    async (skill: SystemSkillCandidate) => {
      const installed = await importSkill(skill)
      if (installed) toast.success(t('library.system_skill.import_success', { name: skill.name }))
    },
    [importSkill, t]
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        closeOnOverlayClick
        size="xl"
        className="flex h-[min(640px,82vh)] flex-col gap-0 overflow-hidden p-0"
        data-testid="system-skill-dialog">
        <div className="shrink-0 border-b border-border-subtle px-6 pt-5 pb-4">
          <DialogHeader className="min-w-0 text-left">
            <DialogTitle>{t('library.system_skill.title')}</DialogTitle>
            <p className="mt-1 text-xs text-muted-foreground">{t('library.system_skill.description')}</p>
          </DialogHeader>
          <ResourceCatalogSearchInput
            autoFocus
            value={query}
            onValueChange={setQuery}
            placeholder={t('library.system_skill.search_placeholder')}
            className="mt-3"
          />
        </div>

        <div className="flex min-h-0 flex-1 flex-col">
          {loading && skills.length === 0 ? (
            <Center className="min-h-0 flex-1 text-sm text-foreground-tertiary">
              <Spinner text={t('common.loading')} />
            </Center>
          ) : error ? (
            <EmptyState title={t('common.error')} description={error} className="min-h-0 flex-1" />
          ) : skills.length === 0 ? (
            <EmptyState
              title={t('library.system_skill.empty_title')}
              description={t('library.system_skill.empty_description')}
              className="min-h-0 flex-1"
            />
          ) : visibleSkills.length === 0 ? (
            <EmptyState title={t('common.no_results')} className="min-h-0 flex-1" />
          ) : (
            <ScrollArea
              type="auto"
              className="min-h-0 flex-1"
              viewportProps={{ role: 'list' }}
              contentProps={{ className: 'px-6 py-1' }}>
              {visibleSkills.map((skill) => (
                <SystemSkillRow
                  key={skill.id}
                  skill={skill}
                  importing={importing.has(skill.id)}
                  onImport={() => void handleImport(skill)}
                />
              ))}
            </ScrollArea>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function SystemSkillRow({
  skill,
  importing,
  onImport
}: {
  skill: SystemSkillCandidate
  importing: boolean
  onImport: () => void
}) {
  const { t } = useTranslation()
  const placementNames = Array.from(new Set(skill.placements.map((placement) => placement.sourceName))).join(', ')
  const imported = skill.status === 'registered'
  const disabled = importing || skill.status === 'conflict' || imported
  const buttonLabel =
    skill.status === 'conflict'
      ? t('library.system_skill.conflict')
      : skill.status === 'available'
        ? t('library.system_skill.import')
        : t('library.system_skill.imported')

  return (
    <div
      role="listitem"
      className="flex min-h-20 items-center gap-4 border-b border-border-subtle px-2 py-3 last:border-b-0">
      <div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-secondary text-foreground-tertiary">
        {skill.status === 'conflict' ? <TriangleAlert className="size-4" /> : <FolderSearch className="size-4" />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-[13px] font-medium text-foreground">{skill.name}</span>
          <span className="shrink-0 text-xs text-foreground-tertiary">{placementNames}</span>
        </div>
        {skill.description ? (
          <p className="mt-0.5 truncate text-xs text-muted-foreground">{skill.description}</p>
        ) : null}
        <p className="mt-1 truncate font-mono text-[11px] text-foreground-tertiary">{skill.directoryPath}</p>
      </div>
      <Button variant="outline" size="sm" disabled={disabled} onClick={onImport} className="shrink-0">
        {importing ? (
          <Loader2 className="size-3 animate-spin" />
        ) : imported ? (
          <Check className="size-3" />
        ) : (
          <Import className="size-3" />
        )}
        {buttonLabel}
      </Button>
    </div>
  )
}
