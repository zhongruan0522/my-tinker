import type { LocalClaudeLaunch } from '@cherrystudio/agent-runtime-claude-code'
import { claudeCli, claudeModelProfile } from '@cherrystudio/agent-runtime-claude-code/cli'
import type { LocalAgentConfiguration } from '@shared/ai/localAgent'

import { requireInstallation, resolveCliProgram } from '../cli/cliProgram'

export async function resolveClaudeLaunch(config: LocalAgentConfiguration, cwd: string, signal: AbortSignal) {
  const program = await resolveCliProgram(config, 'models', signal, {
    profile: claudeModelProfile,
    componentId: claudeCli.executable,
    windowsShell: claudeCli.windowsShell
  })
  return {
    installation: requireInstallation(program.installation, claudeCli.executable),
    cwd,
    env: program.env,
    args: program.args,
    ...(program.nativeModel && { nativeModel: program.nativeModel })
  } satisfies LocalClaudeLaunch & { env: Record<string, string>; nativeModel?: string }
}
