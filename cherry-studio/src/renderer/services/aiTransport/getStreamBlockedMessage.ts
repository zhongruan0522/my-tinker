import i18n from '@renderer/i18n/resolver'

/** Shown when a stream open is refused because message generation is paused. */
export function getStreamBlockedMessage(): string {
  return i18n.t('restore.messages_paused')
}
