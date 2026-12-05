import type { AcpLaunch, AcpModelSelection } from '@cherrystudio/agent-runtime-acp/profile'
import type { LocalAgentConfiguration } from '@shared/ai/localAgent'

import { resolveCliProgram, type LaunchPurpose } from '../cli/cliProgram'
import { acpPreset } from './acpPresets'

export function resolveAcpLaunch(
  config: LocalAgentConfiguration,
  signal?: AbortSignal,
  purpose: LaunchPurpose = 'run'
) {
  return resolveCliProgram(config, purpose, signal, acpPreset(config.presetId))
}

export function resolveAcpModelLaunch(config: LocalAgentConfiguration, signal?: AbortSignal) {
  return resolveAcpLaunch(config, signal, 'models')
}

export function acpModelSelection(config: LocalAgentConfiguration, launch: AcpLaunch): AcpModelSelection {
  return (
    acpPreset(config.presetId)?.selectModel?.(config.nativeModel, launch) ?? {
      model: config.nativeModel ?? launch.nativeModel
    }
  )
}
