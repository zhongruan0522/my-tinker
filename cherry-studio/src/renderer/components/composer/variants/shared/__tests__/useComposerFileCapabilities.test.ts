import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { type Model, MODEL_CAPABILITY, type ModelCapability } from '@shared/data/types/model'
import { audioExts, videoExts } from '@shared/utils/file'

import { useComposerFileCapabilities } from '../useComposerFileCapabilities'

const model = (id: string, capabilities: ModelCapability[] = []) => ({ id, capabilities }) as unknown as Model
const containsAll = (haystack: string[], needles: readonly string[]) => needles.every((n) => haystack.includes(n))

describe('useComposerFileCapabilities', () => {
  describe('mentioned models + fallback', () => {
    it('allows code / script / configuration text files on any model', () => {
      const { result } = renderHook(() => useComposerFileCapabilities({ models: [], fallbackModel: model('m1') }))

      expect(containsAll(result.current.supportedExts, ['.cs', '.css', '.sh', '.bash'])).toBe(true)
      expect(containsAll(result.current.supportedExts, ['.conf', '.config', '.yaml', '.toml', '.ini'])).toBe(true)
    })

    it('gates audio/video on the model capability (no fallback for them)', () => {
      const { result } = renderHook(() => useComposerFileCapabilities({ models: [], fallbackModel: model('m1') }))

      expect(containsAll(result.current.supportedExts, audioExts)).toBe(false)
      expect(containsAll(result.current.supportedExts, videoExts)).toBe(false)
    })

    it('adds audio exts only when every mentioned model supports audio input', () => {
      const audio = MODEL_CAPABILITY.AUDIO_RECOGNITION
      const models = [model('a', [audio]), model('b', [audio])]

      const { result } = renderHook(() => useComposerFileCapabilities({ models, fallbackModel: undefined }))

      expect(containsAll(result.current.supportedExts, audioExts)).toBe(true)
      expect(containsAll(result.current.supportedExts, videoExts)).toBe(false)

      const mixed = [model('a', [audio]), model('b')]
      const { result: mixedResult } = renderHook(() =>
        useComposerFileCapabilities({ models: mixed, fallbackModel: undefined })
      )

      expect(containsAll(mixedResult.current.supportedExts, audioExts)).toBe(false)
    })

    it('falls back to the assistant model for audio when nothing is mentioned', () => {
      const fallbackModel = model('assistant', [MODEL_CAPABILITY.AUDIO_RECOGNITION])

      const { result } = renderHook(() => useComposerFileCapabilities({ models: [], fallbackModel }))

      expect(containsAll(result.current.supportedExts, audioExts)).toBe(true)
    })
  })
})
