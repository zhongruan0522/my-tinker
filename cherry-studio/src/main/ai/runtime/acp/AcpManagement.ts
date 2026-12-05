import type { RuntimeLoginHost } from '@cherrystudio/agent-runtime'
import {
  acpAuthMethods,
  connectAcpManagementStdio,
  type AcpAccountReader,
  type AcpManagementAgent,
  type AcpInitializeResponse
} from '@cherrystudio/agent-runtime-acp/v1'
import {
  localCliPresetById,
  type LocalAgentConfiguration,
  type LocalAgentModelCatalog,
  type LocalAgentProtocolInfo
} from '@shared/ai/localAgent'

import { acpError } from './acpError'
import { acpModelSelection, resolveAcpLaunch, resolveAcpModelLaunch } from './acpLaunch'
import { acpPreset } from './acpPresets'
import { AcpProcess } from './AcpProcess'

export class AcpManagement {
  private readonly process = new AcpProcess()
  private readonly controller = new AbortController()
  private closeSession?: () => Promise<unknown>

  constructor(private readonly config: LocalAgentConfiguration) {}

  check(cwd: string) {
    return this.run(cwd, resolveAcpLaunch, (agent) => acpProtocolInfo(agent.response))
  }

  authenticate(cwd: string, methodId: string, confirmLoginInBrowser: RuntimeLoginHost['confirmBrowser']) {
    return this.run(
      cwd,
      resolveAcpLaunch,
      (agent) => agent.authenticate(methodId),
      (stdin, stdout, info) => connectAcpManagementStdio(stdin, stdout, info, confirmLoginInBrowser)
    )
  }

  listModels(cwd: string): Promise<LocalAgentModelCatalog> {
    return this.run(cwd, resolveAcpModelLaunch, async (agent, launch) => {
      const id = this.config.presetId
      const preset = acpPreset(id)
      const { models, activeModel, closeSession } = await agent.readModels(cwd, {
        read: preset?.readModelCatalog,
        legacyModes: id ? localCliPresetById.get(id)?.legacyModes : undefined
      })
      this.closeSession = closeSession
      const implicit = acpModelSelection(this.config, launch).implicit
      return {
        models,
        activeModel: activeModel ?? (implicit ? { id: implicit } : undefined),
        authMethods: acpAuthMethods(agent.response)
      }
    })
  }

  readAccount(cwd: string, read: AcpAccountReader, args?: readonly string[]) {
    return this.run(
      cwd,
      async (config, signal) => {
        const launch = await resolveAcpLaunch(config, signal, 'account')
        return args ? { ...launch, args: [...args] } : launch
      },
      (agent, launch) => agent.readAccount(read, launch)
    )
  }

  close(): Promise<void> {
    this.controller.abort()
    return this.process.close(this.closeSession)
  }

  private async run<T>(
    cwd: string,
    resolveLaunch: typeof resolveAcpModelLaunch,
    operation: (agent: AcpManagementAgent, launch: Awaited<ReturnType<typeof resolveAcpModelLaunch>>) => Promise<T> | T,
    connect = connectAcpManagementStdio
  ): Promise<T> {
    try {
      const signal = this.controller.signal
      const launch = await resolveLaunch(this.config, signal)
      const client = await this.process.open(this.config, launch, cwd, signal, connect)
      return await operation(await client.initialize(), launch)
    } catch (error) {
      throw acpError(error, this.process.stderr)
    }
  }
}

export async function authenticateLocalAcp(
  config: LocalAgentConfiguration,
  cwd: string,
  methodId: string,
  confirmLoginInBrowser: RuntimeLoginHost['confirmBrowser'],
  signal: AbortSignal
) {
  signal.throwIfAborted()
  const management = new AcpManagement(config)
  const cancel = () => {
    void management.close().catch(() => {})
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    await management.authenticate(cwd, methodId, confirmLoginInBrowser)
  } finally {
    signal.removeEventListener('abort', cancel)
    await management.close()
  }
}

function acpProtocolInfo(response: AcpInitializeResponse): LocalAgentProtocolInfo {
  return {
    protocolVersion: response.protocolVersion,
    agent: response.agentInfo
      ? {
          name: response.agentInfo.name,
          version: response.agentInfo.version,
          ...(response.agentInfo.title ? { title: response.agentInfo.title } : {})
        }
      : undefined,
    capabilities: response.agentCapabilities ?? {},
    authMethods: acpAuthMethods(response),
    verified: ['handshake']
  }
}
