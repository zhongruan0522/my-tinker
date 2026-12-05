import * as z from 'zod'

import { opaqueId } from './values'

export const remoteCapabilitySchema = z.enum(['configuration'])
export const remoteCapabilitiesSchema = z.array(remoteCapabilitySchema).min(1)
export const remoteGrantSchema = z.strictObject({ domain: remoteCapabilitySchema, grantId: opaqueId })
export const remoteAuthorizationSchema = z.strictObject({ grants: z.array(remoteGrantSchema).min(1) })
export type RemoteCapability = z.infer<typeof remoteCapabilitySchema>
export type RemoteAuthorization = z.infer<typeof remoteAuthorizationSchema>
