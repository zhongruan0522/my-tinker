import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { MINI_APP_METHODS } from '@shared/types/miniAppManifest'

const PRELOAD = fs.readFileSync(path.join(process.cwd(), 'src/preload/miniAppBridge.ts'), 'utf8')

describe('the guest bridge and the routing table are the same surface', () => {
  it('routes exactly the methods in the routing table', () => {
    /*
     * The routing table is a list of names a developer edits in one sitting, while the
     * thing an author actually calls is the preload object. `app.getPermissions` and
     * `network.fetch` were gated, quota-ed and documented while no preload function
     * called either.
     */
    const called = [...PRELOAD.matchAll(/call(?:Streaming)?\('([\w.]+)'/g)].map((m) => m[1])
    expect([...new Set(called)].sort()).toEqual(Object.keys(MINI_APP_METHODS).sort())
  })
})
