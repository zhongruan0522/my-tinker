import type { RuntimeAccountAccess, RuntimeAccountResult } from '@cherrystudio/agent-runtime'
import {
  getLocalAgentPreset,
  getLocalAgentProtocol,
  type LocalAgentCheckResult,
  type LocalAgentConfiguration,
  type LocalAgentModelCatalog,
  type LocalAgentProtocol,
  type LocalAgentProtocolInfo
} from '@shared/ai/localAgent'

import { authenticateViaCli, resolveCliAuthCommand } from './cliAuth'
import { readCliAccount } from './localAgentAuthStatus'
import { enrichLocalAgentModels } from './localAgentModelMetadata'

interface LocalRuntimeAdapter {
  listModels(config: LocalAgentConfiguration): Promise<LocalAgentModelCatalog>
  check(config: LocalAgentConfiguration): Promise<LocalAgentProtocolInfo | void>
  bindAccount?(config: LocalAgentConfiguration): RuntimeAccountAccess | Promise<RuntimeAccountAccess>
}

const localRuntimeAdapters: Record<LocalAgentProtocol, () => Promise<LocalRuntimeAdapter>> = {
  acp: () => import('@main/ai/runtime/acp/acpDriver'),
  claude: () => import('@main/ai/runtime/claudeCode/localClaudeDriver'),
  codex: () => import('@main/ai/runtime/codex/codexDriver'),
  cursor: () => import('@main/ai/runtime/cursor/cursorDriver')
}

export async function listLocalAgentModels(config: LocalAgentConfiguration): Promise<LocalAgentModelCatalog> {
  const adapter = await localRuntimeAdapters[getLocalAgentProtocol(config.presetId)]()
  const catalog = await adapter.listModels(config)
  return { ...catalog, models: enrichLocalAgentModels(catalog.models, config.presetId) }
}

export async function checkLocalAgent(config: LocalAgentConfiguration): Promise<LocalAgentCheckResult> {
  try {
    const adapter = await localRuntimeAdapters[getLocalAgentProtocol(config.presetId)]()
    const protocolInfo = await adapter.check(config)
    return protocolInfo ? { ok: true, status: 'ready', protocolInfo } : { ok: true, status: 'ready' }
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    return {
      ok: false,
      status:
        code === 'LOCAL_AGENT_NOT_INSTALLED'
          ? 'not-installed'
          : code === -32000 || (error instanceof Error && error.name === 'AuthenticationError')
            ? 'authentication-required'
            : code === -32601 || code === -32602
              ? 'incompatible'
              : 'failed',
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function resolveLocalRuntimeAccount(config: LocalAgentConfiguration): Promise<RuntimeAccountAccess> {
  const adapter = await localRuntimeAdapters[getLocalAgentProtocol(config.presetId)]()
  const native = await adapter.bindAccount?.(config)
  const preset = getLocalAgentPreset(config.presetId)
  const hasCliLogin = preset?.cliLogin?.length || preset?.providerLogin
  return {
    ...native,
    ...(!native?.readAccount && preset?.accountProbe && { readAccount: (signal) => readCliAccount(config, signal) }),
    ...(hasCliLogin && {
      authenticate(request, host, signal) {
        const spec = resolveCliAuthCommand(config.presetId, request.methodId, request)
        if (spec) return authenticateViaCli(config, spec, host, signal)
        if (native?.authenticate) return native.authenticate(request, host, signal)
        throw new Error('Unknown authentication method')
      }
    })
  }
}

export async function readLocalAgentAccount(config: LocalAgentConfiguration): Promise<RuntimeAccountResult> {
  const access = await resolveLocalRuntimeAccount(config)
  return (
    access.readAccount?.(AbortSignal.timeout(10_000)).catch(() => ({ status: 'unknown' as const })) ?? {
      status: 'unsupported'
    }
  )
}
