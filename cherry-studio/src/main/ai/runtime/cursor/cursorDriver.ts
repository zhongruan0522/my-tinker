import { application } from '@application'
import { getShellEnv } from '@main/utils/shellEnv'
import type { LocalAgentAccount, LocalAgentConfiguration } from '@shared/ai/localAgent'

type CursorBoundConfiguration = LocalAgentConfiguration & { account?: LocalAgentAccount }

export function cursorCredentialSelection(config: CursorBoundConfiguration) {
  const methodId = config.account?.methodId
  return methodId ? { methodId, sdkAuthPath: application.getPath('external.cursor.sdk_auth.file') } : undefined
}

export async function listModels(config: CursorBoundConfiguration) {
  const { listCursorModels } = await import('@cherrystudio/agent-runtime-cursor')
  return {
    models: await listCursorModels(
      config.env,
      getShellEnv,
      AbortSignal.timeout(30_000),
      cursorCredentialSelection(config)
    )
  }
}

export async function bindAccount(config: CursorBoundConfiguration) {
  const { bindCursorAccount } = await import('@cherrystudio/agent-runtime-cursor')
  return bindCursorAccount(
    config.env,
    getShellEnv,
    application.getPath('external.cursor.sdk_auth.file'),
    config.account?.methodId
  )
}

export async function check(config: CursorBoundConfiguration): Promise<void> {
  await listModels(config)
}
