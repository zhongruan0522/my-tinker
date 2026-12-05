import { application } from '@application'
import { probeClaudeModels } from '@cherrystudio/agent-runtime-claude-code'
import type { LocalAgentConfiguration } from '@shared/ai/localAgent'

import { createClaudeCodeProcessDiagnostics, createSpawnClaudeCodeProcess } from './ClaudeCodeProcessManager'
import { resolveClaudeLaunch } from './localClaudeLaunch'

export async function listModels(config: LocalAgentConfiguration) {
  return probeLocalClaude(config, application.getPath('cherry.bin'), AbortSignal.timeout(30_000))
}

export async function check(config: LocalAgentConfiguration): Promise<void> {
  await listModels(config)
}

async function probeLocalClaude(config: LocalAgentConfiguration, cwd: string, signal: AbortSignal) {
  const launch = await resolveClaudeLaunch(config, cwd, signal)
  const diagnostics = createClaudeCodeProcessDiagnostics()
  const abort = new AbortController()
  const cancel = () => abort.abort(signal.reason)
  signal.throwIfAborted()
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const models = await probeClaudeModels(
      launch,
      abort,
      createSpawnClaudeCodeProcess(diagnostics),
      () => diagnostics.exited
    )
    signal.throwIfAborted()
    return { models }
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}
