import * as native from 'node:crypto'

import { pureJsCrypto } from '@libp2p/noise'
import { expect, it } from 'vitest'

import { createNativeNoiseCrypto } from '../src/crypto'
import { decodeRecord, encodeRecord } from '../src/records'

it('bounds each record and round trips JSON unchanged', () => {
  expect(() => encodeRecord({ text: 'x'.repeat(65536) })).toThrow()
  const json = encodeRecord({ hello: '世界' })
  expect(JSON.parse(new TextDecoder().decode(json))).toEqual({ hello: '世界' })
  expect(decodeRecord(json)).toEqual({ hello: '世界' })
})

it('native Noise crypto interoperates with the existing implementation and rejects altered ciphertext', () => {
  const crypto = createNativeNoiseCrypto(native)
  const bytes = native.randomBytes(65500)
  const key = native.randomBytes(32)
  const nonce = native.randomBytes(12)
  const ad = native.randomBytes(32)
  const encrypted = crypto.chaCha20Poly1305Encrypt(bytes, nonce, ad, key)
  expect(Buffer.from(encrypted).equals(Buffer.from(pureJsCrypto.chaCha20Poly1305Encrypt(bytes, nonce, ad, key)))).toBe(
    true
  )
  expect(Buffer.from(crypto.chaCha20Poly1305Decrypt(encrypted, nonce, ad, key)).equals(bytes)).toBe(true)
  expect(Buffer.from(pureJsCrypto.chaCha20Poly1305Decrypt(encrypted, nonce, ad, key)).equals(bytes)).toBe(true)
  expect(Buffer.from(crypto.hashSHA256(bytes)).equals(Buffer.from(pureJsCrypto.hashSHA256(bytes)))).toBe(true)
  encrypted[12] ^= 1
  expect(() => crypto.chaCha20Poly1305Decrypt(encrypted, nonce, ad, key)).toThrow()
})
