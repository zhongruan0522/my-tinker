import { describe, expect, it } from 'vitest'

import { configurationAuthorizationSchema } from '../src/configuration'
import { connectionMethods, jsonRpcNotificationSchema, jsonRpcRequestSchema, negotiateProtocol } from '../src/index'

describe('remote contracts', () => {
  it('keeps old hello replies compatible and bounds address handoff to approved domains and valid endpoints', () => {
    const methods = connectionMethods(configurationAuthorizationSchema)
    expect(
      methods['connection.hello'].result.parse({ protocolVersion: 1, limits: {}, heartbeatMs: 20000 })
        .connectionEndpointsVersion
    ).toBeUndefined()
    const handoff = methods['connection.endpoints']
    expect(handoff.params.safeParse({ domain: 'admin' }).success).toBe(false)
    const endpoint = { host: 'desktop.example.com', port: 23333, security: 'ws' }
    expect(handoff.result.parse({ desktopIdentity: 'desktop', endpoints: [endpoint] }).endpoints).toEqual([endpoint])
    expect(handoff.result.safeParse({ desktopIdentity: 'desktop', endpoints: Array(33).fill(endpoint) }).success).toBe(
      false
    )
    expect(
      handoff.result.safeParse({
        desktopIdentity: 'desktop',
        endpoints: [{ ...endpoint, host: 'user:secret@desktop.example.com' }]
      }).success
    ).toBe(false)
  })
  it('preserves null request IDs without treating a missing ID as a request', () => {
    const envelope = { jsonrpc: '2.0', method: 'connection.ping', params: { nonce: 'a' } }
    expect(jsonRpcRequestSchema.safeParse(envelope).success).toBe(false)
    expect(jsonRpcNotificationSchema.safeParse(envelope).success).toBe(true)
    expect(jsonRpcRequestSchema.parse({ ...envelope, id: null }).id).toBeNull()
    expect(jsonRpcNotificationSchema.safeParse({ ...envelope, id: null }).success).toBe(false)
  })

  it('selects only an explicitly offered and implemented whole protocol', () => {
    expect(negotiateProtocol({ protocolVersions: [1, 3] }, { protocolVersions: [1, 2] })).toEqual({
      ok: true,
      selection: { protocolVersion: 1 }
    })
    expect(negotiateProtocol({ protocolVersions: [3] }, { protocolVersions: [1, 2] }).ok).toBe(false)
    expect(() => negotiateProtocol({ protocolVersions: [] }, { protocolVersions: [1] })).toThrow()
  })

  it('validates authorization results instead of accepting an arbitrary peer object', () => {
    const methods = connectionMethods(configurationAuthorizationSchema)
    expect(
      methods['connection.authenticate'].result.safeParse({
        deviceId: 'd1',
        authorization: { domain: 'configuration' },
        accessToken: 't',
        expiresAt: '2026-09-21T08:00:00Z'
      }).success
    ).toBe(false)
  })
})
