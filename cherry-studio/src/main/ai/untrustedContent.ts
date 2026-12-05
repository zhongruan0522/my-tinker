export function defangSystemReminderTags(text: string): string {
  return text.replace(/<(\/?\s*system-reminder\b[^>]*)>/gi, '&lt;$1>')
}
