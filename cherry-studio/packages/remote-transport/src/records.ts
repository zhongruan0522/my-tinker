import { remoteLimits } from '@cherrystudio/remote-protocol'

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
/** Bytes one connection may have queued per direction, framing included. */
export const connectionBufferBytes = 4 * 1024 * 1024

export function encodeRecord(value: unknown): Uint8Array {
  const bytes = encoder.encode(JSON.stringify(value))
  if (bytes.length > remoteLimits.recordBytes) throw new Error('Remote record budget exceeded')
  return bytes
}

export function decodeRecord(bytes: Uint8Array): unknown {
  if (bytes.length > remoteLimits.recordBytes) throw new Error('Remote record budget exceeded')
  return JSON.parse(decoder.decode(bytes))
}
