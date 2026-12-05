import { defangSystemReminderTags } from './untrustedContent'

/**
 * Wrap a steer message — one the user sent while the assistant was already working — so the model
 * treats it as a mid-task redirect rather than a fresh prompt (invariant 7). Mirrors opencode's
 * `insertReminders`. Chat wraps it into the rebuilt model history.
 */
const SYSTEM_REMINDER_OPEN = '<system-reminder>'
const SYSTEM_REMINDER_CLOSE = '</system-reminder>'

export function wrapSteerReminder(text: string): string {
  // Defang any literal <system-reminder> open/close tags in the user text by escaping their `<`, so a
  // steer containing `</system-reminder>` can't terminate the wrapper and forge reminder-priority
  // instructions. Only the exact delimiter is touched; ordinary `<`/`>` in the message are preserved.
  const safe = defangSystemReminderTags(text)
  return [
    SYSTEM_REMINDER_OPEN,
    'The user sent the following message:',
    safe,
    'This message arrived while you were already working. It is a new instruction from the user, not a continuation of the current task.',
    'Finish the step already in flight if it cannot be interrupted. Before any further work and before ending this turn, you must write one short user-visible sentence that restates what the user asked for.',
    'Then either act on the message or state when it will be handled. Do not silently defer it to a later turn.',
    "Where it conflicts with the remainder of your current plan, the user's message takes priority.",
    SYSTEM_REMINDER_CLOSE
  ].join('\n')
}
