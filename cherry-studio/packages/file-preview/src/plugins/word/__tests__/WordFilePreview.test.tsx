// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type React from 'react'
import type { PropsWithChildren } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { previewTestDocument } from '../../../__tests__/previewTestDocument'
import { dispatchTouch } from '../../../__tests__/touchEvents'
import type { PreviewOptions } from '../../../types'

const mocks = vi.hoisted(() => {
  const createValidDocxBytes = () => {
    const bytes = new Uint8Array(22)
    new DataView(bytes.buffer).setUint32(0, 0x06054b50, true)
    return bytes
  }

  class MockIntersectionObserver {
    constructor() {}
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return []
    }
  }

  return {
    createValidDocxBytes,
    fsRead: vi.fn(),
    failDocument: vi.fn(),
    renderAsync: vi.fn(),
    options: undefined as PreviewOptions | undefined,
    MockIntersectionObserver
  }
})

vi.mock('docx-preview', () => ({
  renderAsync: mocks.renderAsync
}))

vi.mock('../../../previewContext', () => ({
  usePreviewHost: () => ({ failDocument: mocks.failDocument, options: mocks.options })
}))

vi.mock('@cherrystudio/ui', () => ({
  Button: ({ children, ...props }: PropsWithChildren<React.ComponentPropsWithoutRef<'button'>>) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  Tooltip: ({ children }: PropsWithChildren<{ content: string }>) => <>{children}</>,
  EmptyState: ({ title, description }: { title?: string; description?: string }) => (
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
  )
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

import WordFilePreview from '../WordFilePreview'

const filePath = '/tmp/documents/report.docx'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.options = undefined
  mocks.fsRead.mockResolvedValue(mocks.createValidDocxBytes())
  mocks.renderAsync.mockImplementation(async (_data: Uint8Array, body: HTMLElement) => {
    body.innerHTML = '<section>Page 1</section><section>Page 2</section>'
  })
  HTMLElement.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal('IntersectionObserver', mocks.MockIntersectionObserver)
})

afterEach(() => {
  document.getSelection()?.removeAllRanges()
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('WordFilePreview', () => {
  function renderPreview() {
    return render(
      <WordFilePreview
        sourceId={filePath}
        fileName="report.docx"
        document={previewTestDocument(22, 7, mocks.fsRead, 0)}
      />
    )
  }

  it('samples font compatibility on refresh without reparsing for an options-only update', async () => {
    let document = previewTestDocument(22, 7, mocks.fsRead, 0)
    const content = () => <WordFilePreview sourceId={filePath} fileName="report.docx" document={document} />
    const view = render(content())
    await screen.findByText('Page 2')
    expect(mocks.renderAsync).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ normalizeSymbolBullets: false })
    )
    for (const [generation, normalizeSymbolBullets] of [
      [1, true],
      [2, false]
    ] as const) {
      mocks.options = { docx: { normalizeSymbolBullets } }
      view.rerender(content())
      await act(async () => {})
      expect(mocks.renderAsync).toHaveBeenCalledTimes(generation)
      document = previewTestDocument(22, 7, mocks.fsRead, generation)
      view.rerender(content())
      await waitFor(() => expect(mocks.renderAsync).toHaveBeenCalledTimes(generation + 1))
      expect(mocks.renderAsync).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ normalizeSymbolBullets })
      )
      await screen.findByText('Page 2')
    }
  })

  it('drops the grey mat docx-preview paints around the page', async () => {
    mocks.renderAsync.mockImplementationOnce(
      async (_data: Uint8Array, body: HTMLElement, _style: unknown, options: { className: string }) => {
        body.innerHTML = `<div class="${options.className}-wrapper"><section>Mat page</section></div>`
      }
    )
    render(
      <WordFilePreview
        sourceId={filePath}
        fileName="report.docx"
        document={previewTestDocument(22, 7, mocks.fsRead, 9)}
      />
    )
    await screen.findByText('Mat page')
    const wrapper = screen.getByTestId('docx-preview-content').querySelector<HTMLElement>('.docx-preview-wrapper')
    expect(wrapper?.style.background).toBe('transparent')
    expect(wrapper?.style.padding).toBe('0px')
  })

  it('retains zoom, page and scroll on replacement and clamps a shorter document', async () => {
    const user = userEvent.setup()
    const view = (generation: number) => (
      <WordFilePreview
        sourceId={filePath}
        fileName="report.docx"
        document={previewTestDocument(22, 7, mocks.fsRead, generation)}
      />
    )
    const { rerender } = render(view(0))
    await screen.findByText('Page 2')
    await user.click(screen.getByRole('button', { name: 'preview.zoom_in' }))
    await user.click(screen.getByRole('button', { name: 'common.next' }))
    const region = screen.getByRole('region', { name: 'report.docx' })
    region.scrollTop = 450
    mocks.renderAsync.mockImplementation(async (_data: Uint8Array, body: HTMLElement) => {
      body.innerHTML = '<section>Updated page 1</section><section>Updated page 2</section>'
    })
    rerender(view(1))
    await screen.findByText('Updated page 2')
    expect(screen.getByText('110%')).toBeInTheDocument()
    expect(screen.getByText('2 / 2')).toBeInTheDocument()
    expect(region.scrollTop).toBe(450)
    mocks.renderAsync.mockImplementation(async (_data: Uint8Array, body: HTMLElement) => {
      body.innerHTML = '<section>Shortened document</section>'
    })
    rerender(view(2))
    await screen.findByText('Shortened document')
    expect(screen.getByText('1 / 1')).toBeInTheDocument()
    expect(screen.getByText('110%')).toBeInTheDocument()
  })

  it('loads and renders DOCX pages', async () => {
    render(
      <WordFilePreview
        sourceId={filePath}
        fileName="report.docx"
        document={previewTestDocument(22, 1, mocks.fsRead, 0)}
      />
    )

    expect(screen.getByRole('status')).toHaveTextContent('file_preview.loading')
    await waitFor(() => expect(mocks.renderAsync).toHaveBeenCalledTimes(1))

    expect(mocks.renderAsync).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      expect.any(HTMLElement),
      expect.any(HTMLElement),
      expect.objectContaining({
        breakPages: true,
        renderHeaders: true,
        renderFooters: true,
        renderAltChunks: false,
        useBase64URL: true
      })
    )

    await waitFor(() => expect(screen.getByTestId('docx-preview-page-indicator')).toHaveTextContent('1 / 2'))

    fireEvent.click(screen.getByRole('button', { name: 'common.next' }))
    await waitFor(() => expect(screen.getByTestId('docx-preview-page-indicator')).toHaveTextContent('2 / 2'))

    fireEvent.click(screen.getByRole('button', { name: 'preview.zoom_in' }))
    expect(screen.getByTestId('docx-preview-zoom-value')).toHaveTextContent('110%')
    expect(screen.getByTestId('docx-preview-content')).toHaveAttribute('data-zoom', '1.1')
  })

  it('pinch-zooms the document within its zoom bounds', async () => {
    render(
      <WordFilePreview
        sourceId={filePath}
        fileName="report.docx"
        document={previewTestDocument(22, 1, mocks.fsRead, 0)}
      />
    )
    await waitFor(() => expect(screen.getByTestId('docx-preview-page-indicator')).toHaveTextContent('1 / 2'))
    const region = screen.getByRole('region', { name: 'report.docx' })
    const content = screen.getByTestId('docx-preview-content')

    dispatchTouch(region, 'touchstart', [
      [0, 0],
      [100, 0]
    ])
    const pinch = dispatchTouch(region, 'touchmove', [
      [0, 0],
      [150, 0]
    ])
    await waitFor(() => expect(content).toHaveAttribute('data-zoom', '1.5'))
    expect(pinch.defaultPrevented).toBe(true)

    dispatchTouch(region, 'touchmove', [
      [0, 0],
      [600, 0]
    ])
    await waitFor(() => expect(content).toHaveAttribute('data-zoom', '2'))
    expect(screen.getByTestId('docx-preview-zoom-value')).toHaveTextContent('200%')
  })

  it('keeps the same long-document content beneath the fingers when centered pages zoom and reach the limit', async () => {
    renderPreview()
    await waitFor(() => expect(screen.getByTestId('docx-preview-page-indicator')).toHaveTextContent('1 / 2'))
    const region = screen.getByRole('region', { name: 'report.docx' })
    const content = screen.getByTestId('docx-preview-content')
    region.scrollTop = 10000
    // jsdom has no layout; provide the geometry of a centered 1000px document in a 1200px viewport.
    vi.spyOn(content, 'getBoundingClientRect').mockImplementation(() => {
      const scale = Number(content.style.zoom)
      return DOMRect.fromRect({
        x: 50 + Math.max(0, (1200 - 1000 * scale) / 2) - region.scrollLeft,
        y: 70 - region.scrollTop,
        width: 1000 * scale,
        height: 30000 * scale
      })
    })
    const contentUnderFingers = () => {
      const rect = content.getBoundingClientRect()
      const scale = Number(content.style.zoom)
      return [(950 - rect.left) / scale, (270 - rect.top) / scale]
    }
    expect(contentUnderFingers()).toEqual([800, 10200])
    dispatchTouch(region, 'touchstart', [
      [900, 270],
      [1000, 270]
    ])
    act(() => {
      dispatchTouch(region, 'touchmove', [
        [850, 270],
        [1050, 270]
      ])
    })
    expect(content).toHaveAttribute('data-zoom', '2')
    expect(contentUnderFingers()).toEqual([800, 10200])
    act(() => {
      dispatchTouch(region, 'touchmove', [
        [550, 270],
        [1350, 270]
      ])
    })
    expect(content).toHaveAttribute('data-zoom', '2')
    expect(contentUnderFingers()).toEqual([800, 10200])
  })

  it('sanitizes unsafe hyperlinks rendered by docx-preview', async () => {
    mocks.renderAsync.mockImplementationOnce(async (_data: Uint8Array, body: HTMLElement) => {
      body.innerHTML =
        '<section><a href="javascript:alert(1)">unsafe</a><a href="https://example.com">safe</a></section>'
    })

    render(
      <WordFilePreview
        sourceId={filePath}
        fileName="report.docx"
        document={previewTestDocument(22, 1, mocks.fsRead, 0)}
      />
    )

    const unsafeLink = await screen.findByText('unsafe')
    expect(unsafeLink).not.toHaveAttribute('href')
    expect(unsafeLink).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.getByText('safe')).toHaveAttribute('href', 'https://example.com')
  })

  it('contains read failures inside the preview and reports the cause to the host', async () => {
    const error = new Error('corrupt docx')
    mocks.fsRead.mockRejectedValueOnce(error)

    render(
      <WordFilePreview
        sourceId={filePath}
        fileName="report.docx"
        document={previewTestDocument(22, 1, mocks.fsRead, 0)}
      />
    )

    expect(await screen.findByRole('alert')).toHaveTextContent('file_preview.load_error.title')
    expect(screen.getByRole('alert')).toHaveTextContent('file_preview.load_error.description')
    expect(mocks.failDocument).toHaveBeenCalledWith(error)
  })

  it('reloads the file when refreshKey changes', async () => {
    const view = render(
      <WordFilePreview
        sourceId={filePath}
        fileName="report.docx"
        document={previewTestDocument(22, 1, mocks.fsRead, 0)}
      />
    )
    await waitFor(() => expect(mocks.fsRead).toHaveBeenCalledTimes(1))

    view.rerender(
      <WordFilePreview
        sourceId={filePath}
        fileName="report.docx"
        document={previewTestDocument(22, 1, mocks.fsRead, 1)}
      />
    )

    await waitFor(() => expect(mocks.fsRead).toHaveBeenCalledTimes(2))
  })
})
