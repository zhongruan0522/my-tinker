import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

import type { JSONReport, JSONReportSuite } from '@playwright/test/reporter'

import {
  caseGrep,
  getCase,
  missingCapabilities,
  parseTaskSelection,
  PHASE_IDS,
  selectCases,
  supportsPlatform,
  TASK_SELECTIONS
} from '../cases'

describe('regression execution plan', () => {
  it('selects only the requested task within its workflow phase', () => {
    expect(selectCases('translation-settings', 'translation').map(({ id }) => id)).toEqual(['MP-86'])
    expect(selectCases('knowledge-smoke', 'knowledge').map(({ id }) => id)).toEqual(['K-01'])
    expect(selectCases('code-cli', 'codeTools').map(({ id }) => id)).toEqual(['CODE-01'])
    expect(selectCases('notes', 'modelsAndAssistants')).toEqual([])
    expect(selectCases('notes', 'basicFeatures').map(({ id }) => id)).toEqual(['N-01'])
    expect(() => getCase('missing')).toThrow('Unknown regression case')
  })

  it.each([
    ['notes', ['N-01', 'MP-11', 'MP-74', 'MP-75', 'MP-76', 'MP-77', 'MP-78', 'MP-79']],
    ['knowledge', ['K-01', 'MP-59', 'MP-60', 'MP-61', 'MP-62', 'MP-63', 'MP-64', 'MP-65', 'MP-66', 'MP-67']],
    ['code-tools', ['CODE-01', 'CODE-03']],
    ['paintings', ['MP-91']],
    ['translation', ['T-01', 'T-02', 'MP-81', 'MP-82', 'MP-83', 'MP-85', 'MP-86']]
  ] as const)('includes existing scenarios as well as case-library scenarios in %s', (task, ids) => {
    expect(selectCases(task).map(({ id }) => id)).toEqual(ids)
  })

  it.each([
    ['notes-smoke', ['N-01']],
    ['notes-export', ['MP-11']],
    ['customize-shortcuts', ['MP-109']],
    ['knowledge-smoke', ['K-01']],
    ['mini-app-pinning', ['MP-103']],
    ['marketplace-smoke', ['MARKET-01']],
    ['scheduled-tasks', ['MP-58']],
    ['chat-error-recovery', ['MP-17']],
    ['chat-web-tools', ['MP-10', 'MP-35']],
    ['message-token-details', ['MP-39']],
    ['code-block-toolbar', ['MP-40']],
    ['note-knowledge-export', ['MP-79']],
    ['message-input-settings', ['MP-107']],
    ['file-library-upload', ['MP-68']],
    ['file-library-preview', ['MP-70']],
    ['native-recovery', ['MP-110', 'MP-116']],
    ['native-notifications', ['MP-110']],
    ['cherryin-chat', ['M-01']]
  ] as const)('keeps the focused task %s limited to its intended scenarios', (task, ids) => {
    expect(selectCases(task).map(({ id }) => id)).toEqual(ids)
  })

  it('rejects the removed image-generation task before execution', () => {
    expect(() => parseTaskSelection('image-generation')).toThrow()
  })

  it('keeps execution order out of selectable task names', () => {
    for (const task of TASK_SELECTIONS) expect(task).not.toMatch(/^\d/)
  })

  it('keeps every manifest phase backed by a phase test file', () => {
    expect(readdirSync(resolve('tests/e2e/regression/phases')).sort()).toEqual(
      PHASE_IDS.map((phase) => `${phase}.test.ts`).sort()
    )
    for (const phase of PHASE_IDS) expect(phase).toMatch(/^[a-z][a-zA-Z0-9]*$/)
  })
  it('blocks native interactions when desktop automation is missing without blocking pure UI tasks', () => {
    expect(missingCapabilities('C-02', { desktopAutomation: { available: false } })).toEqual(['desktopAutomation'])
    expect(missingCapabilities('C-02', {})).toEqual(['desktopAutomation'])
    expect(missingCapabilities('C-02', { desktopAutomation: { available: true } })).toEqual([])
    expect(missingCapabilities('N-01', {})).toEqual([])
    expect(
      missingCapabilities('MP-09', {
        desktopAutomation: { available: true },
        screenCapture: { available: false }
      })
    ).toEqual(['screenCapture'])
  })

  it('covers every regression case on both desktop platforms', () => {
    for (const { id } of selectCases('all')) {
      expect(supportsPlatform(id, 'macos'), id).toBe(true)
      expect(supportsPlatform(id, 'windows'), id).toBe(true)
    }
  })
})

it.each([
  'all',
  'notes',
  'notes-smoke',
  'knowledge',
  'code-tools',
  'native-recovery',
  'custom-provider-chat,polish-prompts,browser-recovery',
  'notes-smoke,startup-smoke,notes-smoke'
] as const)('discovers the selected %s cases through Playwright without matching another task prefix', (task) => {
  const directory = mkdtempSync(join(tmpdir(), 'cherry-regression-enumeration-'))
  try {
    const cli = createRequire(import.meta.url).resolve('@playwright/test/cli')
    const args = [cli, 'test', '--config', 'playwright.regression.config.ts', '--list', '--reporter=json']
    const selection = parseTaskSelection(task)
    const grep = caseGrep(selection)
    if (grep) args.push('--grep', grep)
    const report = JSON.parse(
      execFileSync(process.execPath, args, {
        encoding: 'utf8',
        timeout: 20_000,
        env: { ...process.env, CHERRY_TEST_RUN_DIR: directory }
      })
    ) as JSONReport
    const collect = (suites: JSONReportSuite[]): Array<{ id: string | undefined; tasks: string[]; phase: string }> =>
      suites.flatMap((suite) => [
        ...suite.specs.flatMap((spec) =>
          spec.tests.map((test) => ({
            id: test.annotations.find(({ type }) => type === 'regression-case')?.description,
            tasks: spec.tags,
            phase: basename(spec.file, '.test.ts')
          }))
        ),
        ...collect(suite.suites ?? [])
      ])
    expect(report.errors).toEqual([])
    const discovered = collect(report.suites)
    const selected = selectCases(selection).map(({ id, tasks, phase }) => ({ id, tasks, phase }))
    expect(discovered).toHaveLength(selected.length)
    for (const phase of PHASE_IDS) {
      expect(discovered.filter((test) => test.phase === phase)).toEqual(selected.filter((test) => test.phase === phase))
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
