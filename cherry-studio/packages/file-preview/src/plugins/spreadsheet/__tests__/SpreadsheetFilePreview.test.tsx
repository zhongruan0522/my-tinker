import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type React from 'react'
import type { PropsWithChildren } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { previewTestDocument } from '../../../__tests__/previewTestDocument'
import { createMockWorkbookModel } from '../mockModel'
import type { ChartModel } from '../renderModel'
import SpreadsheetFilePreview from '../SpreadsheetFilePreview'
import type { XlsxWorkbookState } from '../useXlsxWorkbook'
import type { XlsxGridProps } from '../XlsxGrid'

const unusedRead = async () => new Uint8Array()

const mocks = vi.hoisted(() => ({
  workbookState: { status: 'idle' } as unknown,
  translationCalls: [] as Array<{ key: string; options?: Record<string, unknown> }>,
  gridProps: [] as unknown[],
  /** Status-bar text captured at every committed frame, to catch a stale frame an effect later clears. */
  commitFrames: [] as Array<{ sheet: string; statusBar: string | null }>,
  rangeSelection: { range: 'A2:D4', rect: { top: 2, left: 1, bottom: 4, right: 4 } },
  chartRendererRender: vi.fn(() => () => {}),
  chartRendererModuleLoadCount: 0,
  chartRendererModuleShouldReject: false,
  createObjectURL: vi.fn(),
  revokeObjectURL: vi.fn(),
  logger: {
    error: vi.fn()
  }
}))

vi.mock('../useXlsxWorkbook', () => ({
  XLSX_PREVIEW_MAX_SIZE_BYTES: 20 * 1024 * 1024,
  useXlsxWorkbook: () => {
    return mocks.workbookState
  }
}))

/** Single cells the mocked grid can report, as (range -> sparse cell key, 1-based rect). */
const SELECTABLE_CELLS = {
  B6: { key: '6:2', rect: { top: 6, left: 2, bottom: 6, right: 2 } },
  B9: { key: '9:2', rect: { top: 9, left: 2, bottom: 9, right: 2 } },
  A3: { key: '3:1', rect: { top: 3, left: 1, bottom: 3, right: 1 } }
} as const

/** What the mocked grid's range button reports by default: the header block plus its first two data rows. */
const SELECTABLE_RANGE = { range: 'A2:D4', rect: { top: 2, left: 1, bottom: 4, right: 4 } }

vi.mock('../XlsxGrid', async () => {
  const React = await import('react')
  // Named (and capitalized) so the useLayoutEffect below reads as a component to rules-of-hooks.
  const MockXlsxGrid = (props: {
    sheet: { name: string; cells: Record<string, unknown> }
    zoom: number
    onSelectCell?: (info: unknown) => void
    renderChart?: (chart: unknown, container: HTMLElement) => () => void
  }) => {
    mocks.gridProps.push(props)
    // Runs during commit, before passive effects — so a value that only an effect clears is still visible.
    React.useLayoutEffect(() => {
      mocks.commitFrames.push({
        sheet: props.sheet.name,
        statusBar: document.querySelector('[data-testid="xlsx-preview-status-bar"]')?.textContent ?? null
      })
    })
    const selectCell = (range: keyof typeof SELECTABLE_CELLS) =>
      props.onSelectCell?.({
        range,
        rect: SELECTABLE_CELLS[range].rect,
        cell: props.sheet.cells[SELECTABLE_CELLS[range].key] ?? null
      })
    return (
      <div
        data-testid="xlsx-grid"
        data-sheet-name={props.sheet.name}
        data-zoom={props.zoom}
        data-has-render-chart={String(Boolean(props.renderChart))}>
        <button type="button" data-testid="grid-select-b6" onClick={() => selectCell('B6')}>
          select B6
        </button>
        <button type="button" data-testid="grid-select-b9" onClick={() => selectCell('B9')}>
          select B9
        </button>
        <button type="button" data-testid="grid-select-a3" onClick={() => selectCell('A3')}>
          select A3
        </button>
        <button
          type="button"
          data-testid="grid-select-range"
          onClick={() => props.onSelectCell?.({ ...mocks.rangeSelection, cell: null })}>
          select range
        </button>
      </div>
    )
  }
  return { default: MockXlsxGrid }
})

vi.mock('../charts/EchartsChartRenderer', () => {
  mocks.chartRendererModuleLoadCount += 1
  if (mocks.chartRendererModuleShouldReject) {
    throw new Error('chart renderer chunk failed')
  }
  return {
    echartsChartRenderer: { render: mocks.chartRendererRender }
  }
})

vi.mock('../../../previewContext', () => ({
  usePreviewLogger: () => mocks.logger,
  usePreviewHost: () => ({})
}))

vi.mock('@cherrystudio/ui', async () => {
  const React = await import('react')
  const TabsContext = React.createContext<{ value?: string; onValueChange?: (v: string) => void }>({})
  return {
    Button: ({ children, ...props }: PropsWithChildren<React.ComponentPropsWithoutRef<'button'>>) => (
      <button type="button" {...props}>
        {children}
      </button>
    ),
    EmptyState: ({ title, description }: { title: string; description?: string }) => (
      <div data-testid="empty-state">
        <span>{title}</span>
        <span>{description}</span>
      </div>
    ),
    ScrollArea: ({
      children,
      viewportProps,
      ...props
    }: React.ComponentProps<'div'> & { viewportProps?: React.ComponentProps<'div'> }) => (
      <div {...props} {...viewportProps}>
        {children}
      </div>
    ),
    Tooltip: ({ children }: PropsWithChildren<{ content?: string; delay?: number }>) => <>{children}</>,
    Tabs: ({
      value,
      onValueChange,
      children
    }: PropsWithChildren<{
      value?: string
      onValueChange?: (v: string) => void
      variant?: string
      className?: string
    }>) => <TabsContext value={{ value, onValueChange }}>{children}</TabsContext>,
    TabsList: ({ children, ...props }: PropsWithChildren<React.ComponentPropsWithoutRef<'div'>>) => (
      <div role="tablist" {...props}>
        {children}
      </div>
    ),
    TabsTrigger: ({
      value,
      children,
      ...props
    }: PropsWithChildren<{ value: string } & React.ComponentPropsWithoutRef<'button'>>) => {
      const ctx = React.use(TabsContext)
      return (
        <button
          type="button"
          role="tab"
          aria-selected={ctx.value === value}
          onClick={() => ctx.onValueChange?.(value)}
          {...props}>
          {children}
        </button>
      )
    }
  }
})

vi.mock('@cherrystudio/ui/lib/utils', () => ({
  cn: (...args: unknown[]) => args.filter(Boolean).join(' ')
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      mocks.translationCalls.push({ key, options })
      return key
    }
  })
}))

const setWorkbookState = (state: XlsxWorkbookState) => {
  mocks.workbookState = state
}

const lastGridProps = () => {
  const props = mocks.gridProps.at(-1)
  if (!props) throw new Error('Expected XlsxGrid to have rendered')
  return props as XlsxGridProps
}

/** Remove charts from the mock model so tests unrelated to chart lazy loading do not trigger act warnings. */
const modelWithoutCharts = () => {
  const model = createMockWorkbookModel()
  for (const sheet of model.sheets) sheet.charts = []
  return model
}

const renderPanel = (size = 1024) =>
  render(
    <SpreadsheetFilePreview
      sourceId={'/tmp/project/book.xlsx'}
      fileName="book.xlsx"
      document={previewTestDocument(size, 1, unusedRead, 0)}
    />
  )

describe('SpreadsheetFilePreview', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.translationCalls.length = 0
    mocks.gridProps.length = 0
    mocks.commitFrames.length = 0
    mocks.rangeSelection = SELECTABLE_RANGE
    mocks.chartRendererRender.mockImplementation(() => () => {})
    mocks.chartRendererModuleShouldReject = false
    mocks.createObjectURL.mockReturnValue('blob:xlsx-image')
    setWorkbookState({ status: 'loading' })
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: mocks.createObjectURL })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: mocks.revokeObjectURL })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders the loading state while parsing', () => {
    setWorkbookState({ status: 'loading' })

    renderPanel()

    expect(screen.getByRole('status')).toHaveTextContent('file_preview.loading')
    expect(screen.queryByTestId('xlsx-grid')).not.toBeInTheDocument()
  })

  it('renders the error state with a translated description, not the raw technical message', () => {
    setWorkbookState({ status: 'error', message: 'not an xlsx' })

    renderPanel()

    expect(screen.getByTestId('empty-state')).toHaveTextContent('file_preview.load_error.title')
    // The raw worker message is logged, not shown; the UI uses a translated, generic description.
    expect(screen.getByTestId('empty-state')).toHaveTextContent('xlsx_preview.error.description')
    expect(screen.getByTestId('empty-state')).not.toHaveTextContent('not an xlsx')
  })

  it('renders the grid and visible sheet tabs when ready, with no status text until a cell is selected', () => {
    setWorkbookState({ status: 'ready', model: modelWithoutCharts() })

    renderPanel()

    expect(screen.getByTestId('spreadsheet-file-preview')).toBeInTheDocument()
    expect(screen.getByTestId('xlsx-grid')).toHaveAttribute('data-sheet-name', 'Sales')
    expect(screen.getByRole('tab', { name: 'Sales' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'Notes' })).toHaveAttribute('aria-selected', 'false')
    // Hidden sheets get no tab.
    expect(screen.queryByRole('tab', { name: 'HiddenSheet' })).not.toBeInTheDocument()
    // No selection → no status text (the sheet tabs already show the active sheet).
    expect(screen.queryByTestId('xlsx-preview-status-bar')).not.toBeInTheDocument()
  })

  it('keeps the active sheet and zoom during refresh and falls back when that sheet disappears', async () => {
    const user = userEvent.setup()
    const model = modelWithoutCharts()
    setWorkbookState({ status: 'ready', model })
    const { rerender } = renderPanel()
    await user.click(screen.getByRole('tab', { name: 'Notes' }))
    await user.click(screen.getByRole('button', { name: 'preview.zoom_in' }))
    const view = () => (
      <SpreadsheetFilePreview
        sourceId="/tmp/workspace/book.xlsx"
        fileName="book.xlsx"
        document={previewTestDocument(1024, 2, unusedRead, 1)}
      />
    )
    setWorkbookState({ status: 'loading', model })
    rerender(view())
    expect(screen.getByRole('tab', { name: 'Notes' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('125%')).toBeInTheDocument()
    const nextModel = modelWithoutCharts()
    setWorkbookState({ status: 'ready', model: nextModel })
    rerender(view())
    expect(screen.getByRole('tab', { name: 'Notes' })).toHaveAttribute('aria-selected', 'true')
    nextModel.sheets = nextModel.sheets.filter((sheet) => sheet.name !== 'Notes')
    setWorkbookState({ status: 'ready', model: { ...nextModel } })
    rerender(view())
    expect(screen.getByRole('tab', { name: 'Sales' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('125%')).toBeInTheDocument()
  })

  it('falls back to the first sheet when every sheet is hidden', () => {
    const model = modelWithoutCharts()
    for (const sheet of model.sheets) sheet.hidden = true
    setWorkbookState({ status: 'ready', model })

    renderPanel()

    expect(screen.getByTestId('xlsx-grid')).toHaveAttribute('data-sheet-name', 'Sales')
    expect(screen.getByRole('tab', { name: 'Sales' })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: 'Notes' })).not.toBeInTheDocument()
  })

  it('switches sheets via the tabs and clears the selection', () => {
    setWorkbookState({ status: 'ready', model: modelWithoutCharts() })

    renderPanel()

    fireEvent.click(screen.getByTestId('grid-select-b6'))
    expect(screen.getByTestId('xlsx-preview-status-bar')).toHaveTextContent('B6')

    fireEvent.click(screen.getByRole('tab', { name: 'Notes' }))

    expect(screen.getByTestId('xlsx-grid')).toHaveAttribute('data-sheet-name', 'Notes')
    expect(screen.getByRole('tab', { name: 'Notes' })).toHaveAttribute('aria-selected', 'true')
    // Selection was cleared by the sheet switch, so the status text disappears.
    expect(screen.queryByTestId('xlsx-preview-status-bar')).not.toBeInTheDocument()
  })

  it('shows the formula source for a selected formula cell', () => {
    setWorkbookState({ status: 'ready', model: modelWithoutCharts() })

    renderPanel()

    fireEvent.click(screen.getByTestId('grid-select-b6'))

    const statusBar = screen.getByTestId('xlsx-preview-status-bar')
    expect(statusBar).toHaveTextContent('B6 = SUM(B3:B5)')
    expect(screen.queryByText('xlsx_preview.formula_not_evaluated')).not.toBeInTheDocument()
  })

  it('adds the unevaluated hint for a selected unevaluated formula cell', () => {
    setWorkbookState({ status: 'ready', model: modelWithoutCharts() })

    renderPanel()

    fireEvent.click(screen.getByTestId('grid-select-b9'))

    expect(screen.getByTestId('xlsx-preview-status-bar')).toHaveTextContent('B9 = FOOBAR(B3:B5)')
    expect(screen.getByText('xlsx_preview.formula_not_evaluated')).toBeInTheDocument()
  })

  it('shows address plus cell text for a selected plain cell', () => {
    setWorkbookState({ status: 'ready', model: modelWithoutCharts() })

    renderPanel()

    fireEvent.click(screen.getByTestId('grid-select-a3'))

    expect(screen.getByTestId('xlsx-preview-status-bar')).toHaveTextContent('A3 Q1')
  })

  it('creates image object URLs when ready and revokes them on unmount', () => {
    setWorkbookState({ status: 'ready', model: modelWithoutCharts() })

    const { unmount } = renderPanel()

    expect(mocks.createObjectURL).toHaveBeenCalledTimes(1)
    expect(lastGridProps().imageUrls).toEqual({ 1: 'blob:xlsx-image' })
    expect(mocks.revokeObjectURL).not.toHaveBeenCalled()

    unmount()

    expect(mocks.revokeObjectURL).toHaveBeenCalledWith('blob:xlsx-image')
  })

  it('logs and keeps chart rendering disabled when the chart renderer chunk fails', async () => {
    mocks.chartRendererModuleShouldReject = true
    setWorkbookState({ status: 'ready', model: createMockWorkbookModel() })

    renderPanel()

    await waitFor(() =>
      expect(mocks.logger.error).toHaveBeenCalledWith('Failed to load xlsx chart renderer', expect.any(Error))
    )
    expect(screen.getByTestId('xlsx-grid')).toHaveAttribute('data-has-render-chart', 'false')
  })

  it('lazily loads the echarts renderer once a sheet has charts and wires renderChart into the grid', async () => {
    setWorkbookState({ status: 'ready', model: createMockWorkbookModel() })

    renderPanel()

    await waitFor(() => expect(screen.getByTestId('xlsx-grid')).toHaveAttribute('data-has-render-chart', 'true'))

    const container = document.createElement('div')
    const chart = { type: 'bar' } as ChartModel
    lastGridProps().renderChart?.(chart, container)
    expect(mocks.chartRendererRender).toHaveBeenCalledWith(chart, container)
  })

  it('shows the range in the status bar when the selection spans more than one cell', () => {
    setWorkbookState({ status: 'ready', model: modelWithoutCharts() })

    renderPanel()

    fireEvent.click(screen.getByTestId('grid-select-range'))

    expect(screen.getByTestId('xlsx-preview-status-bar')).toHaveTextContent('A2:D4')
  })

  it('never renders the previous sheet selection beside the new sheet tabs', () => {
    setWorkbookState({ status: 'ready', model: modelWithoutCharts() })

    renderPanel()
    fireEvent.click(screen.getByTestId('grid-select-b6'))
    expect(screen.getByTestId('xlsx-preview-status-bar')).toHaveTextContent('B6')
    mocks.commitFrames.length = 0

    fireEvent.click(screen.getByRole('tab', { name: 'Notes' }))

    // selectedCell is cleared by an effect, one commit after the switch. Every committed frame that
    // already shows the new sheet must therefore be free of the old sheet's range, not just the last.
    const framesOnNewSheet = mocks.commitFrames.filter((frame) => frame.sheet === 'Notes')
    expect(framesOnNewSheet.length).toBeGreaterThan(0)
    expect(framesOnNewSheet.map((frame) => frame.statusBar)).toEqual(framesOnNewSheet.map(() => null))
  })
})
