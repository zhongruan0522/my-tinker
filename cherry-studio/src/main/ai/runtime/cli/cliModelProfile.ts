import type { AcpJsonModelProfile, AcpYamlModelProfile } from '@cherrystudio/agent-runtime-acp/profile'
import type { TomlModelProfile } from '@cherrystudio/agent-runtime/cli'
import type { CliConfigTarget } from '@shared/utils/cliConfig'

export type CliModelProfile =
  | AcpJsonModelProfile<CliConfigTarget>
  | AcpYamlModelProfile<CliConfigTarget>
  | TomlModelProfile<CliConfigTarget>

export type CliModelBinding = { profile?: CliModelProfile }
