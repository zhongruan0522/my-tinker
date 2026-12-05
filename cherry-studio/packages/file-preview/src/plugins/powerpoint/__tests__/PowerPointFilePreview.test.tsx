// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type React from 'react'
import type { PropsWithChildren } from 'react'
import { Activity } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { previewTestDocument } from '../../../__tests__/previewTestDocument'

interface MockViewerOptions {
  onSlideChange?: (index: number) => void
  onSlideError?: (index: number, error: Error) => void
  zoomPercent?: number
}

const mocks = vi.hoisted(() => {
  const shapeNode = (id: string, paragraphs: string[]) => ({
    id,
    nodeType: 'shape',
    textBody: { paragraphs: paragraphs.map((text) => ({ runs: [{ text }] })) }
  })

  /** Slide 1 has one shape, slide 2 has two, slide 3 none. */
  const createMockPresentation = () => ({
    slides: [
      {
        nodes: [shapeNode('cover', ['Cover'])],
        nodesMaterialized: true,
        rels: new Map([
          [
            'rEmbeddedImage',
            {
              type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
              target: '../media/image1.png'
            }
          ],
          [
            'rExternalImage',
            {
              type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
              target: 'https://example.com/image.png',
              targetMode: 'External'
            }
          ],
          [
            'rExternalHyperlink',
            {
              type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
              target: 'https://example.com',
              targetMode: 'External'
            }
          ]
        ])
      },
      {
        nodes: [shapeNode('title', ['Roadmap']), shapeNode('body', ['Q3 goals'])],
        nodesMaterialized: true,
        rels: new Map()
      },
      { nodes: [], nodesMaterialized: true, rels: new Map() }
    ],
    layouts: new Map(),
    masters: new Map()
  })

  const state = {
    buildPresentation: vi.fn(),
    destroy: vi.fn(),
    fsRead: vi.fn(),
    goToSlide: vi.fn(),
    load: vi.fn(),
    logger: { error: vi.fn(), warn: vi.fn() },
    failDocument: vi.fn(),
    requestOpen: vi.fn(),
    mockFiles: { slides: new Map() },
    parseZipLazyMedia: vi.fn(),
    renderList: vi.fn(),
    slideError: null as Error | null,
    setZoom: vi.fn()
  }

  class MockPptxViewer {
    currentSlideIndex = 0
    slideCount = 3
    zoomPercent = 100

    constructor(
      private container: HTMLElement,
      private options: MockViewerOptions
    ) {
      this.zoomPercent = options.zoomPercent ?? 100
    }

    load(presentation: unknown) {
      state.load(presentation)
    }

    async renderList(options: unknown) {
      await state.renderList(options)
      if (state.slideError) this.options.onSlideError?.(0, state.slideError)
      this.container.replaceChildren(
        ...Array.from({ length: this.slideCount }, (_, index) => {
          const slide = document.createElement('div')
          slide.dataset.slideIndex = String(index)
          Object.defineProperties(slide, {
            offsetHeight: { value: 1000 },
            offsetWidth: { value: 1000 }
          })
          return slide
        })
      )
      this.options.onSlideChange?.(0)
    }

    async goToSlide(index: number) {
      state.goToSlide(index)
      this.currentSlideIndex = index
      this.options.onSlideChange?.(index)
    }

    async setZoom(percent: number) {
      state.setZoom(percent)
      this.zoomPercent = percent
    }

    destroy() {
      state.destroy()
    }
  }

  return Object.assign(state, { createMockPresentation, MockPptxViewer })
})

vi.mock('@aiden0z/pptx-renderer', () => ({
  buildPresentation: mocks.buildPresentation,
  parseZipLazyMedia: mocks.parseZipLazyMedia,
  PptxViewer: mocks.MockPptxViewer,
  RECOMMENDED_ZIP_LIMITS: {}
}))

vi.mock('../../../previewContext', () => ({
  usePreviewLogger: () => mocks.logger,
  usePreviewHost: () => ({ failDocument: mocks.failDocument, onRequestOpen: mocks.requestOpen })
}))

vi.mock('@cherrystudio/ui', () => ({
  Button: ({ children, ...props }: PropsWithChildren<React.ComponentPropsWithoutRef<'button'>>) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  Tooltip: ({ children }: PropsWithChildren<{ content: string }>) => <>{children}</>,
  EmptyState: ({
    title,
    description,
    actionLabel,
    onAction
  }: {
    title?: string
    description?: string
    actionLabel?: string
    onAction?: () => void
  }) => (
    <div data-testid="empty-state">
      <span>{title}</span>
      <span>{description}</span>
      {actionLabel && onAction ? (
        <button type="button" onClick={onAction}>
          {actionLabel}
        </button>
      ) : null}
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
  )
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

import PowerPointFilePreview from '../PowerPointFilePreview'

const filePath = '/tmp/presentations/roadmap.pptx'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.fsRead.mockResolvedValue(new Uint8Array([80, 75, 3, 4]))
  mocks.parseZipLazyMedia.mockResolvedValue(mocks.mockFiles)
  mocks.buildPresentation.mockImplementation(() => mocks.createMockPresentation())
  mocks.slideError = null
})

afterEach(cleanup)

describe('PowerPointFilePreview', () => {
  function renderPreview() {
    return render(
      <PowerPointFilePreview
        sourceId={filePath}
        fileName="roadmap.pptx"
        document={previewTestDocument(4, 9, mocks.fsRead, 0)}
      />
    )
  }

  it('loads and renders PPTX slides', async () => {
    render(
      <PowerPointFilePreview
        sourceId={filePath}
        fileName="roadmap.pptx"
        document={previewTestDocument(4, 1, mocks.fsRead, 0)}
      />
    )

    expect(screen.getByRole('status')).toHaveTextContent('file_preview.loading')
    await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(1))

    expect(new Uint8Array(mocks.parseZipLazyMedia.mock.calls[0][0])).toEqual(new Uint8Array([80, 75, 3, 4]))
    expect(mocks.buildPresentation).toHaveBeenCalledWith(mocks.mockFiles, { lazySlides: true })

    expect(screen.getByTestId('pptx-preview-page-indicator')).toHaveTextContent('1 / 3')

    fireEvent.click(screen.getByRole('button', { name: 'common.next' }))
    await waitFor(() => expect(mocks.goToSlide).toHaveBeenCalledWith(1))
    await waitFor(() => expect(screen.getByTestId('pptx-preview-page-indicator')).toHaveTextContent('2 / 3'))

    fireEvent.click(screen.getByRole('button', { name: 'preview.zoom_in' }))
    await waitFor(() => expect(mocks.setZoom).toHaveBeenCalledWith(110))
    expect(screen.getByTestId('pptx-preview-zoom-value')).toHaveTextContent('110%')
  })

  it('removes external media relationships before loading the viewer', async () => {
    render(
      <PowerPointFilePreview
        sourceId={filePath}
        fileName="roadmap.pptx"
        document={previewTestDocument(4, 1, mocks.fsRead, 0)}
      />
    )

    await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(1))

    const presentation = mocks.load.mock.calls[0][0]
    expect(presentation.slides[0].rels.has('rEmbeddedImage')).toBe(true)
    expect(presentation.slides[0].rels.has('rExternalHyperlink')).toBe(true)
    expect(presentation.slides[0].rels.has('rExternalImage')).toBe(false)
  })

  it('reports an empty deck as a preview error instead of showing 0 / 0', async () => {
    mocks.buildPresentation.mockReturnValueOnce({ ...mocks.createMockPresentation(), slides: [] })

    renderPreview()

    expect(await screen.findByRole('alert')).toHaveTextContent('file_preview.load_error.title')
    expect(mocks.failDocument).toHaveBeenCalledWith(expect.objectContaining({ code: 'load_error' }))
  })

  it('shows the source-size fallback for a PPTX larger than 25 MiB without reading it', async () => {
    const read = vi.fn().mockRejectedValue(new Error('Oversized files must not be read'))

    render(
      <PowerPointFilePreview
        sourceId={filePath}
        fileName="roadmap.pptx"
        document={previewTestDocument(25 * 1024 * 1024 + 1, 1, read, 0)}
      />
    )

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('file_preview.too_large.title')
    expect(alert).toHaveTextContent('file_preview.too_large.description')
    expect(alert).not.toHaveTextContent('file_preview.powerpoint.zip_limit.title')
    expect(read).not.toHaveBeenCalled()
    expect(mocks.parseZipLazyMedia).not.toHaveBeenCalled()
    expect(mocks.destroy).not.toHaveBeenCalled()
    expect(mocks.failDocument).toHaveBeenCalledTimes(1)
    const reported = mocks.failDocument.mock.calls[0][0] as { code?: string }
    expect(reported).toMatchObject({ code: 'too_large' })

    fireEvent.click(screen.getByRole('button', { name: 'file_preview.too_large.action' }))
    expect(mocks.requestOpen).toHaveBeenCalledExactlyOnceWith('too_large')
  })

  it('reports a ZIP safety failure separately from a source larger than 25 MiB', async () => {
    const cause = new Error('PPTX zip limit exceeded: uncompressed size')
    mocks.renderList.mockImplementationOnce(() => {
      throw cause
    })

    render(
      <PowerPointFilePreview
        sourceId={filePath}
        fileName="roadmap.pptx"
        document={previewTestDocument(4, 1, mocks.fsRead, 0)}
      />
    )

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('file_preview.powerpoint.zip_limit.title')
    expect(alert).toHaveTextContent('file_preview.powerpoint.zip_limit.description')
    expect(alert).not.toHaveTextContent('file_preview.too_large.title')
    expect(alert).not.toHaveTextContent('file_preview.too_large.description')
    expect(mocks.fsRead).toHaveBeenCalled()
    expect(mocks.destroy).toHaveBeenCalledTimes(1)
    expect(mocks.failDocument).toHaveBeenCalledTimes(1)
    const reported = mocks.failDocument.mock.calls[0][0] as { code?: string; cause?: unknown }
    expect(reported).toMatchObject({ code: 'too_large' })
    expect(reported.cause).toBe(cause)

    fireEvent.click(screen.getByRole('button', { name: 'file_preview.too_large.action' }))
    expect(mocks.requestOpen).toHaveBeenCalledExactlyOnceWith('too_large')
  })

  it('keeps the deck readable and navigable when one lazy slide fails', async () => {
    const error = new Error('Failed to parse PPTX XML')
    mocks.slideError = error

    renderPreview()

    await waitFor(() => expect(screen.getByTestId('pptx-preview-page-indicator')).toHaveTextContent('1 / 3'))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(mocks.failDocument).not.toHaveBeenCalled()
    expect(mocks.logger.error).toHaveBeenCalledWith(`Failed to render PPTX preview slide 1: ${filePath}`, error)
    fireEvent.click(screen.getByRole('button', { name: 'common.next' }))
    await waitFor(() => expect(screen.getByTestId('pptx-preview-page-indicator')).toHaveTextContent('2 / 3'))
  })

  it('contains read failures inside the preview and reports the cause to the host', async () => {
    const error = new Error('corrupt pptx')
    mocks.fsRead.mockRejectedValueOnce(error)

    render(
      <PowerPointFilePreview
        sourceId={filePath}
        fileName="roadmap.pptx"
        document={previewTestDocument(4, 1, mocks.fsRead, 0)}
      />
    )

    expect(await screen.findByRole('alert')).toHaveTextContent('file_preview.load_error.title')
    expect(screen.getByRole('alert')).toHaveTextContent('file_preview.load_error.description')
    expect(mocks.failDocument).toHaveBeenCalledWith(error)
  })

  it('rebuilds the viewer on refresh while retaining zoom, slide and scroll', async () => {
    const user = userEvent.setup()
    const view = render(
      <PowerPointFilePreview
        sourceId={filePath}
        fileName="roadmap.pptx"
        document={previewTestDocument(4, 1, mocks.fsRead, 0)}
      />
    )
    await waitFor(() => expect(mocks.fsRead).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(1))
    await user.click(screen.getByRole('button', { name: 'preview.zoom_in' }))
    await user.click(screen.getByRole('button', { name: 'common.next' }))
    const region = screen.getByRole('region', { name: 'roadmap.pptx' })
    Object.defineProperty(region, 'clientHeight', { configurable: true, value: 500 })
    region.scrollTop = 250

    view.rerender(
      <PowerPointFilePreview
        sourceId={filePath}
        fileName="roadmap.pptx"
        document={previewTestDocument(4, 1, mocks.fsRead, 1)}
      />
    )

    await waitFor(() => expect(mocks.fsRead).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(2))
    expect(mocks.destroy).toHaveBeenCalledTimes(1)
    expect(screen.getByText('110%')).toBeInTheDocument()
    expect(screen.getByText('2 / 3')).toBeInTheDocument()
    expect(region.scrollTop).toBe(250)
  })

  it('keeps the last restored slide when Activity hides a pending viewer rebuild', async () => {
    const user = userEvent.setup()
    const first = previewTestDocument(4, 1, mocks.fsRead, 0)
    const second = previewTestDocument(4, 1, mocks.fsRead, 1)
    const content = (mode: 'visible' | 'hidden', document: typeof first) => (
      <Activity mode={mode}>
        <PowerPointFilePreview sourceId={filePath} fileName="roadmap.pptx" document={document} />
      </Activity>
    )
    const view = render(content('visible', first))
    await waitFor(() => expect(screen.getByTestId('pptx-preview-page-indicator')).toHaveTextContent('1 / 3'))
    await user.click(screen.getByRole('button', { name: 'common.next' }))
    await waitFor(() => expect(screen.getByTestId('pptx-preview-page-indicator')).toHaveTextContent('2 / 3'))
    const region = screen.getByRole('region', { name: 'roadmap.pptx' })
    Object.defineProperty(region, 'clientHeight', { configurable: true, value: 500 })
    region.scrollTop = 250
    let finishRender!: () => void
    const pendingRender = new Promise<void>((resolve) => {
      finishRender = resolve
    })
    mocks.renderList.mockReturnValueOnce(pendingRender)
    view.rerender(content('visible', second))
    await waitFor(() => expect(mocks.renderList).toHaveBeenCalledTimes(2))
    region.scrollTop = 0
    view.rerender(content('hidden', second))
    view.rerender(content('visible', second))
    await waitFor(() => expect(screen.getByTestId('pptx-preview-page-indicator')).toHaveTextContent('2 / 3'))
    expect(region.scrollTop).toBe(250)
    await act(async () => {
      finishRender()
      await pendingRender
    })
  })
})
