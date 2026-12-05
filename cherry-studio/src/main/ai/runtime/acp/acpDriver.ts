import { application } from '@application'
import type { RuntimeAccountAccess } from '@cherrystudio/agent-runtime'
import { withStartupSignal } from '@cherrystudio/agent-runtime/stdio'
import { usesPresetAcpLaunch, type LocalAgentConfiguration } from '@shared/ai/localAgent'

import { spawnLocalAgentStdio } from '../stdioProcess'
import { resolveAcpLaunch } from './acpLaunch'
import { AcpManagement, authenticateLocalAcp } from './AcpManagement'
import { acpPreset } from './acpPresets'

export function listModels(config: LocalAgentConfiguration) {
  const cwd = application.getPath('cherry.bin')
  return withManagement({ ...config, nativeModel: undefined }, (access) => access.listModels(cwd))
}

export function check(config: LocalAgentConfiguration) {
  const cwd = application.getPath('cherry.bin')
  return withManagement(config, (access) => access.check(cwd))
}

async function withManagement<T>(
  config: LocalAgentConfiguration,
  operation: (access: AcpManagement) => Promise<T>,
  signal = AbortSignal.timeout(30_000)
) {
  const access = new AcpManagement(config)
  try {
    return await withStartupSignal(
      signal,
      () => operation(access),
      () => access.close()
    )
  } finally {
    await access.close()
  }
}

export function bindAccount(config: LocalAgentConfiguration): RuntimeAccountAccess {
  const cwd = application.getPath('cherry.bin')
  const preset = acpPreset(config.presetId)
  const account = usesPresetAcpLaunch(config) ? preset?.account : undefined
  return {
    ...(account && {
      async readAccount(signal) {
        if (account.transport === 'acp')
          return withManagement(config, (access) => access.readAccount(cwd, account.read, account.args), signal)
        const launch = await resolveAcpLaunch(config, signal, 'account')
        return account.read({ ...launch, cwd }, spawnLocalAgentStdio, signal)
      }
    }),
    authenticate: ({ methodId }, host, signal) =>
      authenticateLocalAcp(config, cwd, methodId, host.confirmBrowser, signal)
  }
}
