import { expect, it } from 'vitest'

import { normalizeAntigravityModelPath } from '../antigravityModelPath'

it('restores the gateway address of a path whose apiModelId itself contains the Antigravity separator', () => {
  expect(normalizeAntigravityModelPath('provider-a/models/models/gemini-flash')).toBe('provider-a:models/gemini-flash')
})
