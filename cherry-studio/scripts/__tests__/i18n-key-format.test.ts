import { expect, it } from 'vitest'

import { checkTranslationKeyFormat } from '../i18n-key-format'

it.each(['import_missing_file', 'title', '', '.title', 'settings.', 'settings..title', 'settings. title'])(
  'rejects the non-namespaced or malformed catalog key %j',
  (key) => {
    expect(() => checkTranslationKeyFormat([key])).toThrow('dot-separated')
  }
)

it('allows dotted keys with underscores, camel case, and locale plural suffixes', () => {
  expect(() =>
    checkTranslationKeyFormat(['settings.import.missing_file', 'apiGateway.docs.title', 'message.citation_other'])
  ).not.toThrow()
})
