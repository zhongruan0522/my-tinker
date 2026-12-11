import { createInstance, type i18n } from 'i18next'

import enUS from './locales/en-us.json'
import zhCN from './locales/zh-cn.json'

const catalogs = {
  'en-us': enUS,
  'zh-cn': zhCN
}

export function createPreviewI18n(locale: string): i18n {
  const instance = createInstance()
  void instance.init({
    lng: locale.toLowerCase(),
    fallbackLng: 'en-us',
    supportedLngs: Object.keys(catalogs),
    lowerCaseLng: true,
    load: 'currentOnly',
    initImmediate: false,
    defaultNS: 'file-preview',
    resources: Object.fromEntries(
      Object.entries(catalogs).map(([language, catalog]) => [language, { 'file-preview': catalog }])
    ),
    interpolation: { escapeValue: false }
  })
  return instance
}
