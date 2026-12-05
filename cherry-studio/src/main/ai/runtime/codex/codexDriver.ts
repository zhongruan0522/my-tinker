import { application } from '@application'
import type { RuntimeAccountAccess } from '@cherrystudio/agent-runtime'
import { readCodexAccount } from '@cherrystudio/agent-runtime-codex/launcher'
import type { LocalAgentConfiguration } from '@shared/ai/localAgent'

import { resolveCodexLaunch } from './codexLaunch'
import { checkCodex, listCodexModels } from './codexManagement'
import { codexProcessHost } from './processHost'

export function listModels(config: LocalAgentConfiguration) {
  return listCodexModels({ ...config, nativeModel: undefined }, application.getPath('cherry.bin'))
}

export function check(config: LocalAgentConfiguration) {
  return checkCodex(config, application.getPath('cherry.bin'))
}

export function bindAccount(config: LocalAgentConfiguration): RuntimeAccountAccess {
  return {
    async readAccount(signal) {
      const launch = await resolveCodexLaunch(config, application.getPath('cherry.bin'), signal)
      return readCodexAccount(launch, codexProcessHost, signal)
    }
  }
}
