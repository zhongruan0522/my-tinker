import zhRecords from 'emoji-picker-element-data/zh/cldr/data.json'
import { afterEach, expect, it, vi } from 'vitest'

import { loadEmojiData } from '../emojiData'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('makes emojis searchable by Chinese names and keywords when Chinese is selected', async () => {
  vi.stubGlobal('fetch', async (url: string) => {
    if (!url.includes('/zh/cldr/data.json')) return new Response(null, { status: 404 })
    return Response.json(zhRecords)
  })

  const data = await loadEmojiData('zh-CN')
  const smile = data.emojis.smileys_people.find((emoji) => emoji.u === '1f600')

  expect(smile?.n).toEqual(expect.arrayContaining(['笑脸', '高兴']))
})
