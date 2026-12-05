import { application } from '@application'
import type { RuntimeAccountResult } from '@cherrystudio/agent-runtime'
import type { AcpHostBinary, AcpLaunch, AcpModelSelection } from '@cherrystudio/agent-runtime-acp/profile'
import type { AcpAccountReader, AcpModelCatalogReader } from '@cherrystudio/agent-runtime-acp/v1'
import { clinePreset } from '@cherrystudio/agent-runtime-cline-acp'
import { codeBuddyPreset } from '@cherrystudio/agent-runtime-codebuddy-acp'
import { copilotModelProfile, readCopilotAccount } from '@cherrystudio/agent-runtime-copilot-acp'
import { copilotCli } from '@cherrystudio/agent-runtime-copilot-acp/cli'
import { dshEnvironment, dshPreset } from '@cherrystudio/agent-runtime-deepseek-harness-acp'
import { factoryModelProfile, readFactoryAccount } from '@cherrystudio/agent-runtime-factory-acp'
import { factoryCli } from '@cherrystudio/agent-runtime-factory-acp/cli'
import { glmModelProfile } from '@cherrystudio/agent-runtime-glm-acp'
import { glmCli } from '@cherrystudio/agent-runtime-glm-acp/cli'
import { goosePreset } from '@cherrystudio/agent-runtime-goose-acp'
import { grokModelProfile, readGrokAccount, readGrokModelCatalog } from '@cherrystudio/agent-runtime-grok-acp'
import { grokCli } from '@cherrystudio/agent-runtime-grok-acp/cli'
import { hermesPreset } from '@cherrystudio/agent-runtime-hermes-acp'
import { kimiModelProfile, readKimiAccount } from '@cherrystudio/agent-runtime-kimi-acp'
import { kimiCli } from '@cherrystudio/agent-runtime-kimi-acp/cli'
import { minimaxPreset } from '@cherrystudio/agent-runtime-minimax-acp'
import { ompModelProfile } from '@cherrystudio/agent-runtime-omp-acp'
import { attachOpenClawGateway, openClawEnvironment } from '@cherrystudio/agent-runtime-openclaw-acp'
import { openClawCli } from '@cherrystudio/agent-runtime-openclaw-acp/cli'
import { kiloModelProfile, openCodeModelProfile } from '@cherrystudio/agent-runtime-opencode-acp'
import { openCodeCli } from '@cherrystudio/agent-runtime-opencode-acp/cli'
import { piModelProfile, preparePiAcpLaunch } from '@cherrystudio/agent-runtime-pi-acp'
import { poolsidePreset } from '@cherrystudio/agent-runtime-poolside-acp'
import { qwenPreset } from '@cherrystudio/agent-runtime-qwen-acp'
import { snowPreset } from '@cherrystudio/agent-runtime-snow-acp'
import { readVibeAccount, vibeModelProfile } from '@cherrystudio/agent-runtime-vibe-acp'
import { zcodePreset } from '@cherrystudio/agent-runtime-zcode-acp'
import type { LaunchSpec, SpawnStdio } from '@cherrystudio/agent-runtime/stdio'
import type { CliModelBinding } from '@main/ai/runtime/cli/cliModelProfile'
import { requireLaunchRuntime, type PrepareCliCommand } from '@main/ai/runtime/cli/cliProgram'

/** Per-tool launch policy: where a tool stores its model, how it is logged in, probed and prepared. */
type DesktopAcpPreset = {
  account?:
    | { transport: 'acp'; read: AcpAccountReader; args?: readonly string[] }
    | {
        transport: 'cli'
        read(launch: LaunchSpec, spawn: SpawnStdio, signal: AbortSignal): Promise<RuntimeAccountResult>
      }
  readModelCatalog?: AcpModelCatalogReader
  selectModel?(configured: string | undefined, launch: AcpLaunch): AcpModelSelection
  defaultEnv?(): Record<string, string>
  hostBinary?: AcpHostBinary
  prepareCommand?: PrepareCliCommand
  prepareLoginCommand?: (command: AcpLaunch & { executable: string }) => AcpLaunch & { executable: string }
  acquireGateway?(
    overrides: Record<string, string>,
    launch: AcpLaunch,
    signal: AbortSignal
  ): Promise<{ dispose(): Promise<void> } | undefined>
} & CliModelBinding

const presets: ReadonlyMap<string, DesktopAcpPreset> = new Map<string, DesktopAcpPreset>([
  [
    grokCli.id,
    {
      profile: grokModelProfile,
      account: { transport: 'acp', read: readGrokAccount },
      readModelCatalog: readGrokModelCatalog
    }
  ],
  [openCodeCli.id, { profile: openCodeModelProfile }],
  ['kilo', { profile: kiloModelProfile }],
  [glmCli.id, { profile: glmModelProfile }],
  [
    kimiCli.id,
    {
      profile: kimiModelProfile,
      account: { transport: 'acp', read: readKimiAccount }
    }
  ],
  ['omp', { profile: ompModelProfile }],
  [
    copilotCli.id,
    {
      profile: copilotModelProfile,
      account: { transport: 'cli', read: readCopilotAccount }
    }
  ],
  [
    factoryCli.id,
    {
      profile: factoryModelProfile,
      account: { transport: 'acp', read: readFactoryAccount, args: factoryCli.accountArgs }
    }
  ],
  ['mistral-vibe', { profile: vibeModelProfile, account: { transport: 'acp', read: readVibeAccount } }],
  [
    'pi-acp',
    {
      profile: piModelProfile,
      prepareCommand: (command) =>
        preparePiAcpLaunch(command, {
          requireRuntime: requireLaunchRuntime,
          bridgeEntry: () => application.getPath('app.pi_acp.file')
        })
    }
  ],
  [
    openClawCli.id,
    {
      defaultEnv: () =>
        openClawEnvironment(
          application.getPath('external.openclaw.config'),
          application.getPath('external.openclaw.config', 'openclaw.json')
        ),
      acquireGateway: (env, launch, signal) =>
        attachOpenClawGateway(env, launch, () => application.get('OpenClawService').acquireGateway(signal))
    }
  ],
  [
    dshPreset.id,
    {
      selectModel: dshPreset.selectModel,
      defaultEnv: () => dshEnvironment(application.getPath('external.deepseek_harness.config'))
    }
  ],
  [clinePreset.id, { profile: clinePreset.profile, selectModel: clinePreset.selectModel }],
  [goosePreset.id, { profile: goosePreset.profile }],
  [poolsidePreset.id, { profile: poolsidePreset.profile }],
  [codeBuddyPreset.id, { profile: codeBuddyPreset.profile }],
  [snowPreset.id, { profile: snowPreset.profile, selectModel: snowPreset.selectModel }],
  [qwenPreset.id, { profile: qwenPreset.profile }],
  [hermesPreset.id, { profile: hermesPreset.profile }],
  [
    zcodePreset.id,
    {
      profile: zcodePreset.profile,
      hostBinary: zcodePreset.hostBinary,
      prepareLoginCommand: zcodePreset.prepareLoginCommand
    }
  ],
  [minimaxPreset.id, { profile: minimaxPreset.profile }]
])

export function acpPreset(id: string | undefined): DesktopAcpPreset | undefined {
  return id ? presets.get(id) : undefined
}
