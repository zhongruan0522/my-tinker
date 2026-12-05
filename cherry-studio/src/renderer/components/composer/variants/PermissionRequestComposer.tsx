import { ChevronDown, Loader2, ShieldCheck } from 'lucide-react'
import { type ComponentType, useCallback, useState } from 'react'
import { useHotkeys } from 'react-hotkeys-hook'
import { useTranslation } from 'react-i18next'

import { Button, Kbd, ScrollArea, Textarea } from '@cherrystudio/ui'
import { loggerService } from '@logger'
import { ToolArgsTable } from '@renderer/components/chat/messages/tools/shared/ArgsTable'
import { ToolDisclosure } from '@renderer/components/chat/messages/tools/shared/ToolDisclosure'
import type { ToolResponseLike } from '@renderer/components/chat/messages/tools/toolResponse'
import type { MessageToolApprovalInput } from '@renderer/components/chat/messages/types'
import { toast } from '@renderer/services/toast'
import type { McpToolResponse, NormalToolResponse } from '@renderer/types/mcpTool'
import { cn } from '@renderer/utils/style'

import type { ComposerOverride } from '../ComposerContext'
import type { PermissionRequestComposerRequest } from './permissionRequestComposerRequest'

const logger = loggerService.withContext('PermissionRequestComposer')

function isHandledElsewhere(event: KeyboardEvent) {
  return (
    event.defaultPrevented ||
    event.isComposing ||
    (event.key === 'Enter' && event.target instanceof Element && !!event.target.closest('button, [role="button"]'))
  )
}

export type PermissionRequestComposerProps = {
  keyboardShortcuts?: boolean
  request: PermissionRequestComposerRequest
  onRespond: (input: MessageToolApprovalInput) => void | Promise<void>
  className?: string
}

type PermissionRequestComposerOverrideOptions = {
  request: PermissionRequestComposerRequest
  onRespond: (input: MessageToolApprovalInput) => void | Promise<void>
  component?: ComponentType<PermissionRequestComposerProps>
}

function isMcpToolResponse(toolResponse: ToolResponseLike): toolResponse is McpToolResponse {
  return toolResponse.tool.type === 'mcp'
}

function normalizeArgs(args: ToolResponseLike['arguments']): Record<string, unknown> | unknown[] | null {
  if (args === undefined || args === null) return null
  if (typeof args === 'object') return args
  return { value: args }
}

export function createPermissionRequestComposerOverride({
  request,
  onRespond,
  component: Component = PermissionRequestComposer
}: PermissionRequestComposerOverrideOptions): ComposerOverride {
  return {
    id: `tool-permission:${request.approvalId}`,
    priority: 90,
    render: ({ className }) => <Component request={request} onRespond={onRespond} className={className} />
  }
}

function BuiltinPermissionPreview({ toolResponse }: { toolResponse: NormalToolResponse }) {
  const { t } = useTranslation()
  const toolName = toolResponse.tool.name
  const args = normalizeArgs(toolResponse.arguments)
  return (
    <ToolDisclosure
      className="w-full"
      variant="light"
      defaultActiveKey={['unknown-tool']}
      items={[
        {
          key: 'unknown-tool',
          label: <PermissionPreviewHeader toolName={toolName} />,
          children: (
            <ScrollArea
              viewportProps={{ className: 'overflow-x-hidden', 'data-testid': 'permission-builtin-body-scroll' }}
              className="max-h-60">
              <div className="space-y-1">
                {args ? (
                  <ToolArgsTable args={args} title={t('message.tools.sections.input')} />
                ) : (
                  <div className="text-foreground-500 p-3 text-xs">{t('message.tools.noData')}</div>
                )}
              </div>
            </ScrollArea>
          ),
          classNames: { header: 'px-3 py-2', body: 'max-h-none overflow-visible bg-transparent p-2 text-foreground' }
        }
      ]}
    />
  )
}

function McpPermissionPreview({ toolResponse }: { toolResponse: McpToolResponse }) {
  const { t } = useTranslation()
  const args = normalizeArgs(toolResponse.arguments)
  const argsPreview = args ? (
    <ScrollArea
      viewportProps={{ className: 'overflow-x-hidden', 'data-testid': 'permission-mcp-args-scroll' }}
      className="max-h-60">
      <ToolArgsTable args={args} title={t('message.tools.sections.input')} />
    </ScrollArea>
  ) : (
    <div className="py-2 text-muted-foreground text-xs">{t('message.tools.noData')}</div>
  )

  return (
    <div className="px-3 py-2">
      <PermissionPreviewHeader toolName={toolResponse.tool.name} description={toolResponse.tool.description} />
      {argsPreview}
    </div>
  )
}

function PermissionPreview({ toolResponse }: { toolResponse: ToolResponseLike }) {
  if (isMcpToolResponse(toolResponse)) {
    return <McpPermissionPreview toolResponse={toolResponse} />
  }

  return <BuiltinPermissionPreview toolResponse={toolResponse} />
}

function getPermissionRequestSubtitle(request: PermissionRequestComposerRequest): string | null {
  const title = request.title.trim()
  const toolName = request.toolResponse.tool.name.trim()

  if (!title || title === toolName) return null
  return title
}

function PermissionPreviewHeader({ toolName, description }: { toolName: string; description?: string }) {
  return (
    <div className="min-w-0 text-foreground text-sm">
      <div className="truncate font-medium">{toolName}</div>
      {description ? (
        <div className="mt-0.5 line-clamp-2 text-muted-foreground text-xs leading-4">{description}</div>
      ) : null}
    </div>
  )
}

export default function PermissionRequestComposer({
  request,
  onRespond,
  className,
  keyboardShortcuts = true
}: PermissionRequestComposerProps) {
  const { t } = useTranslation()
  const [submittingApprovalId, setSubmittingApprovalId] = useState<string | null>(null)
  const [rejectionDraft, setRejectionDraft] = useState({ approvalId: request.approvalId, value: '', expanded: false })

  const reasonExpanded = rejectionDraft.approvalId === request.approvalId && rejectionDraft.expanded
  const isSubmitting = submittingApprovalId === request.approvalId
  const rejectionReason = rejectionDraft.approvalId === request.approvalId ? rejectionDraft.value : ''
  // A typed reason means the user is denying — Enter must not approve behind their back.
  const hasRejectionReason = rejectionReason.trim().length > 0
  const subtitle = getPermissionRequestSubtitle(request)

  const respond = useCallback(
    async (input: MessageToolApprovalInput, action: 'approve' | 'deny') => {
      const approvalId = request.approvalId
      setSubmittingApprovalId(approvalId)
      try {
        await onRespond(input)
      } catch (error) {
        logger.error('Failed to send permission response', error as Error, {
          action,
          approvalId
        })
        toast.error(t('chat.tool_approval.error.sendFailed'))
        setSubmittingApprovalId((current) => (current === approvalId ? null : current))
      }
    },
    [onRespond, request.approvalId, t]
  )

  const approve = useCallback(async () => {
    if (isSubmitting) return
    await respond(
      {
        match: request.match,
        approved: true
      },
      'approve'
    )
  }, [isSubmitting, request.match, respond])

  const deny = useCallback(async () => {
    if (isSubmitting) return
    const reason = rejectionReason.trim() || undefined
    await respond(
      {
        match: request.match,
        approved: false,
        reason
      },
      'deny'
    )
  }, [isSubmitting, rejectionReason, request.match, respond])

  useHotkeys(
    'enter',
    () => {
      void (hasRejectionReason ? deny() : approve())
    },
    { enabled: keyboardShortcuts, preventDefault: true, ignoreEventWhen: isHandledElsewhere },
    [approve, deny, hasRejectionReason]
  )
  useHotkeys(
    'esc',
    () => {
      void deny()
    },
    { enabled: keyboardShortcuts, preventDefault: true, ignoreEventWhen: isHandledElsewhere },
    [deny]
  )

  return (
    <div
      data-composer-viewport-inset-target=""
      // pointer-events-auto: the composer dock stack is click-through; override
      // composers re-enable interaction on their own root.
      className={cn('pointer-events-auto relative z-2 flex min-w-0 flex-col px-4.5 pt-0 pb-4.5', className)}>
      <div
        className="min-w-0 overflow-hidden rounded-[17px] border-[0.5px] border-border p-2.5 shadow-[0_1px_5px_rgba(15,23,42,0.05)] backdrop-blur dark:shadow-[0_1px_5px_rgba(0,0,0,0.14)]"
        style={{ backgroundColor: 'color-mix(in srgb, var(--background) 88%, transparent)' }}>
        <div className="flex min-w-0 items-center gap-2 px-1">
          <h2 className="flex shrink-0 items-center gap-2 font-semibold text-foreground text-sm leading-5">
            <span className="inline-flex shrink-0 text-muted-foreground">
              <ShieldCheck aria-hidden="true" className="size-4" />
            </span>
            {t('chat.tool_approval.title')}
          </h2>
          {/* Live region stays mounted while idle so injecting the processing pill is announced */}
          <div role="status" aria-live="polite" className="ml-auto shrink-0">
            {isSubmitting ? (
              <div className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2 py-1 font-medium text-[11px] text-muted-foreground">
                <Loader2 aria-hidden="true" className="size-3 animate-spin" />
                {t('message.processing')}
              </div>
            ) : null}
          </div>
        </div>

        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 px-1 text-muted-foreground text-xs">
          <span>{t('chat.tool_approval.source')}</span>
          <span className="text-foreground">{t('common.assistant')}</span>
        </div>
        {subtitle ? <p className="mt-1 break-words px-1 text-muted-foreground text-xs">{subtitle}</p> : null}
        <div className="mt-2 overflow-hidden rounded-[12px] bg-muted dark:bg-muted/30" data-testid="permission-preview">
          <PermissionPreview toolResponse={request.toolResponse} />
        </div>

        <div className="mt-2 px-1">
          <Button
            type="button"
            variant="ghost"
            disabled={isSubmitting}
            aria-expanded={reasonExpanded}
            className="h-auto gap-1 px-0 py-1 text-muted-foreground text-xs"
            onClick={() =>
              setRejectionDraft({ approvalId: request.approvalId, value: rejectionReason, expanded: !reasonExpanded })
            }>
            <ChevronDown aria-hidden="true" className={cn('size-3', reasonExpanded && 'rotate-180')} />
            {t('chat.tool_approval.reasonLabel')}
          </Button>
          {reasonExpanded ? (
            <Textarea.Input
              value={rejectionReason}
              disabled={isSubmitting}
              maxLength={500}
              rows={2}
              aria-label={t('chat.tool_approval.reasonLabel')}
              placeholder={t('chat.tool_approval.reasonPlaceholder')}
              className="mt-1 min-h-14 resize-none px-3 py-2 text-sm"
              onValueChange={(value) => setRejectionDraft({ approvalId: request.approvalId, value, expanded: true })}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
                event.preventDefault()
                void (hasRejectionReason ? deny() : approve())
              }}
            />
          ) : null}
        </div>

        <div data-testid="permission-actions" className="mt-2.5 flex min-w-0 flex-wrap justify-end gap-2 px-1 pb-0.5">
          <Button type="button" variant="outline" disabled={isSubmitting} onClick={() => void deny()}>
            {t('chat.tool_approval.button.deny')}
            {keyboardShortcuts && (
              <Kbd aria-hidden="true" className="bg-muted text-muted-foreground">
                {hasRejectionReason ? 'Enter' : 'Esc'}
              </Kbd>
            )}
          </Button>
          <Button type="button" variant="emphasis" disabled={isSubmitting} onClick={() => void approve()}>
            {t('chat.tool_approval.button.allow')}
            {!hasRejectionReason && keyboardShortcuts && (
              <Kbd aria-hidden="true" className="bg-current/10 text-current">
                Enter
              </Kbd>
            )}
          </Button>
        </div>
      </div>
    </div>
  )
}
