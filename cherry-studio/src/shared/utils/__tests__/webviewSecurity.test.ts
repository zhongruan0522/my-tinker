import { describe, expect, it } from 'vitest'

import { getWebviewPartition, WEBVIEW_SECURITY_PARTITIONS, WebviewSecurityProfile } from '../webviewSecurity'

describe('webview security profiles', () => {
  it('gives each profile a distinct centrally owned partition', () => {
    expect(new Set(Object.values(WEBVIEW_SECURITY_PARTITIONS))).toHaveProperty(
      'size',
      Object.values(WebviewSecurityProfile).length
    )
  })

  it('maps only the site profile to the persistent WebView session', () => {
    expect(getWebviewPartition(WebviewSecurityProfile.Site)).toBe('persist:webview')
    expect(getWebviewPartition(WebviewSecurityProfile.HtmlFile)).not.toMatch(/^persist:/)
    expect(getWebviewPartition(WebviewSecurityProfile.HtmlArtifactPreview)).not.toMatch(/^persist:/)
  })
})
