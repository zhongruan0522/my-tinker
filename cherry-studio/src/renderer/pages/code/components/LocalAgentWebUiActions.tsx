import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useSharedCacheValue } from '@data/hooks/useCache'
import { AgentWebUiControl } from '@renderer/components/localAgent/AgentWebUiControl'
import { useHermesDashboardController } from '@renderer/hooks/agent/useHermesDashboardController'
import { useOpenTransientWebPage } from '@renderer/hooks/useOpenTransientWebPage'
import { ipcApi } from '@renderer/ipc'
import { codeCliForLocalAgent } from '@renderer/pages/code/utils/codeCliForLocalAgent'
import { toast } from '@renderer/services/toast'
import { cliTabIcon } from '@renderer/utils/tabIcons'
import { LOCAL_AGENT_PRESETS, type LocalAgentConfiguration } from '@shared/ai/localAgent'
import { CodeCli } from '@shared/types/codeCli'
import { LOCAL_AGENT_WEB_UI_IDS, type LocalAgentWebUiId } from '@shared/types/managedTool'

import { CodeBuddyWebUiActions } from './CodeBuddyWebUiActions'

interface Props {
  config: LocalAgentConfiguration
  disabled: boolean
}

export function LocalAgentWebUiActions(props: Props) {
  if (props.config.presetId === 'codebuddy-code') return <CodeBuddyWebUiActions {...props} />
  if (props.config.presetId === 'hermes') return <HermesWebUiActions {...props} />
  const id = LOCAL_AGENT_WEB_UI_IDS.find((id) => id === props.config.presetId)
  return id ? <ManagedWebUiActions key={id} {...props} id={id} /> : null
}

function HermesWebUiActions({ disabled }: Props) {
  const controller = useHermesDashboardController(CodeCli.HERMES)
  return (
    <AgentWebUiControl
      disabled={disabled}
      running={controller.running}
      pending={controller.launching || controller.starting || controller.stopping}
      onStart={controller.onLaunch}
      onStop={() => void controller.onStop()}
      onOpen={controller.onOpenDashboard}
    />
  )
}

function ManagedWebUiActions({ config, disabled, id }: Props & { id: LocalAgentWebUiId }) {
  const { t } = useTranslation()
  const openWebPage = useOpenTransientWebPage()
  const statuses = useSharedCacheValue('feature.local_agent.web_ui.status')
  const [pending, setPending] = useState(false)
  const status = statuses?.[id]
  const open = (url: string) =>
    openWebPage({
      id: `local-agent-web-${id}`,
      icon: cliTabIcon(codeCliForLocalAgent(id) ?? id),
      title: LOCAL_AGENT_PRESETS.find((preset) => preset.id === id)!.name,
      url
    })
  const run = async (stop: boolean) => {
    if (pending) return
    setPending(true)
    try {
      if (stop) await ipcApi.request('ai.local_agents.web_stop', { presetId: id })
      else await ipcApi.request('ai.local_agents.web_start', config)
    } catch {
      toast.error(t(stop ? 'code.web_ui.stop_failed' : 'code.launch.error'))
    } finally {
      setPending(false)
    }
  }
  return (
    <AgentWebUiControl
      disabled={disabled}
      running={status?.status === 'running'}
      pending={pending || status?.status === 'starting'}
      onStart={() => void run(false)}
      onStop={() => void run(true)}
      onOpen={() => {
        if (status?.url) open(status.url)
      }}
    />
  )
}
