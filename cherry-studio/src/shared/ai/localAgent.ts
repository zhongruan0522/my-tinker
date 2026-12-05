import * as z from 'zod'

import type { RuntimeModelOption } from '@cherrystudio/agent-runtime'
import {
  getLocalAgentPreset,
  LOCAL_AGENT_PRESETS,
  type LocalAgentProtocol,
  type LocalCliAgentPreset
} from '@shared/data/presets/localAgents'
import { ModelSchema } from '@shared/data/types/model'

export {
  getLocalAgentPreset,
  LOCAL_AGENT_PRESETS,
  type LocalAgentPreset,
  type LocalAgentProtocol,
  type LocalCliAgentPreset
} from '@shared/data/presets/localAgents'

export function usesPresetAcpLaunch(config: Pick<LocalAgentConfiguration, 'presetId' | 'executableOverride' | 'args'>) {
  const preset = getLocalAgentPreset(config.presetId)
  return (
    preset?.protocol === 'acp' &&
    config.executableOverride === undefined &&
    (config.args.length === 0 ||
      (config.args.length === preset.args.length && config.args.every((arg, i) => arg === preset.args[i])))
  )
}

export function getLocalAgentProtocol(presetId: string | undefined): LocalAgentProtocol {
  if (presetId === undefined) return 'acp'
  const preset = getLocalAgentPreset(presetId)
  if (!preset) throw new Error('Invalid local agent preset')
  return preset.protocol
}

export const LocalAgentConfigurationSchema = z.strictObject({
  presetId: z.enum(LOCAL_AGENT_PRESETS.map(({ id }) => id)).optional(),
  enabled: z.boolean().default(false),
  executableOverride: z.string().trim().min(1).optional(),
  args: z.array(z.string()).default([]),
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string()).default({}),
  nativeModel: z.string().min(1).optional()
})
export type LocalAgentConfiguration = z.infer<typeof LocalAgentConfigurationSchema>

export const LocalAgentAccountSchema = z.strictObject({
  methodId: z.string().min(1),
  service: z.string().min(1).optional(),
  region: z.string().min(1).optional(),
  accountId: z.string().min(1).optional(),
  profileRef: z.string().min(1).optional()
})
export type LocalAgentAccount = z.infer<typeof LocalAgentAccountSchema>

export const LOCAL_CLI_AGENT_PRESETS = LOCAL_AGENT_PRESETS.filter((preset) => preset.protocol !== 'cursor')

export const localCliPresetById: ReadonlyMap<string, LocalCliAgentPreset> = new Map(
  LOCAL_CLI_AGENT_PRESETS.map((preset) => [preset.id, preset])
)

export interface LocalAgentDetection {
  presetId: string
  source: string
  uncertain?: true
  path?: string
  incompatiblePath?: string
  version?: string
  terminalPath?: string
  missingChatExecutable?: string
}

export const LocalAgentAuthMethodSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.enum(['agent', 'terminal']).default('agent')
})
export type LocalAgentAuthMethod = z.infer<typeof LocalAgentAuthMethodSchema>

export const LocalAgentModelCatalogSchema = z.object({
  authMethods: z.array(LocalAgentAuthMethodSchema).optional(),
  models: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string(),
      description: z.string().optional(),
      _meta: z.record(z.string(), z.unknown()).optional(),
      registryModel: ModelSchema.pick({ capabilities: true, inputModalities: true })
        .extend({ id: z.string() })
        .optional(),
      effort: z
        .object({
          options: z.array(z.object({ value: z.string(), name: z.string(), description: z.string().optional() })),
          defaultValue: z.string().optional()
        })
        .optional()
    }) satisfies z.ZodType<RuntimeModelOption>
  ),
  activeModel: z.object({ id: z.string(), name: z.string().optional() }).optional()
})
export type LocalAgentModelCatalog = z.infer<typeof LocalAgentModelCatalogSchema>

export const LocalAgentProtocolInfoSchema = z.object({
  protocolVersion: z.number(),
  agent: z.object({ name: z.string(), version: z.string(), title: z.string().optional() }).optional(),
  capabilities: z.record(z.string(), z.unknown()),
  authMethods: z.array(LocalAgentAuthMethodSchema).optional(),
  verified: z.array(z.enum(['handshake', 'session', 'prompt']))
})
export type LocalAgentProtocolInfo = z.infer<typeof LocalAgentProtocolInfoSchema>

export const LocalAgentCheckResultSchema = z.object({
  ok: z.boolean(),
  status: z.enum(['ready', 'not-installed', 'authentication-required', 'incompatible', 'failed']),
  error: z.string().optional(),
  protocolInfo: LocalAgentProtocolInfoSchema.optional()
})
export type LocalAgentCheckResult = z.infer<typeof LocalAgentCheckResultSchema>

export const LocalAgentInstallResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), reused: z.boolean(), path: z.string() }),
  z.object({
    ok: z.literal(false),
    reason: z.enum([
      'registry',
      'unsupported',
      'missing_runtime',
      'managed_runtime',
      'failed',
      'not_detected',
      'stopping'
    ]),
    manager: z.enum(['npm', 'uv', 'bun']).optional(),
    detail: z.string().optional()
  })
])
export type LocalAgentInstallResult = z.infer<typeof LocalAgentInstallResultSchema>

export const LocalAgentUninstallComponentSchema = z.object({ executable: z.string().min(1), path: z.string().min(1) })
export type LocalAgentUninstallComponent = z.infer<typeof LocalAgentUninstallComponentSchema>

export const LocalAgentUninstallResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true) }),
  z.object({
    ok: z.literal(false),
    reason: z.enum(['busy', 'unsupported', 'changed', 'failed', 'partial']),
    detail: z.string().optional(),
    removed: z.array(z.string()).optional(),
    remaining: z.array(z.string()).optional()
  })
])
export type LocalAgentUninstallResult = z.infer<typeof LocalAgentUninstallResultSchema>
