import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Combobox, Input } from '@cherrystudio/ui'
import { REPLY_LANGUAGE_PRESETS, validateReplyLanguageInput } from '@renderer/utils/replyLanguage'
import { cn } from '@renderer/utils/style'

// Exceeds REPLY_LANGUAGE_MAX_LENGTH, so it can never equal a valid language.
const FOLLOW_VALUE = '__follow_conversation_language_sentinel__[too-long-to-be-a-language]'

type ReplyLanguageFieldProps = {
  value: string | null
  onChange: (next: string | null) => void
  nullOptionLabel: string
  customPlaceholder: string
  comboLabel: string
  inputLabel: string
  className?: string
}

export function ReplyLanguageField({
  value,
  onChange,
  nullOptionLabel,
  customPlaceholder,
  comboLabel,
  inputLabel,
  className
}: ReplyLanguageFieldProps) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState(value ?? '')
  const [errorKey, setErrorKey] = useState<string | null>(null)
  const errorId = useId()

  useEffect(() => {
    setDraft(value ?? '')
    setErrorKey(null)
  }, [value])

  const customOption = value !== null && !REPLY_LANGUAGE_PRESETS.includes(value) ? [{ value, label: value }] : []
  const comboValue = value === null ? FOLLOW_VALUE : value

  const handleComboChange = (next: string | string[]) => {
    if (Array.isArray(next)) return
    if (next === FOLLOW_VALUE) {
      setDraft('')
      setErrorKey(null)
      onChange(null)
      return
    }
    setDraft(next)
    setErrorKey(null)
    onChange(next)
  }

  const handleInputBlur = () => {
    if (draft.trim() === '') {
      setErrorKey(null)
      if (value !== null) onChange(null)
      return
    }
    const result = validateReplyLanguageInput(draft)
    if (result.ok) {
      setErrorKey(null)
      if (result.value !== value) onChange(result.value)
    } else {
      setErrorKey(result.errorKey)
    }
  }

  return (
    <div className={cn('grid w-full grid-cols-1 gap-2', className)}>
      <Combobox
        className="h-9 min-w-0"
        options={[
          { value: FOLLOW_VALUE, label: nullOptionLabel },
          ...REPLY_LANGUAGE_PRESETS.map((preset) => ({ value: preset, label: preset })),
          ...customOption
        ]}
        value={comboValue}
        onChange={handleComboChange}
        aria-label={comboLabel}
        placeholder={nullOptionLabel}
        emptyText={t('common.no_results')}
        searchPlaceholder={t('common.search')}
      />
      <Input
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value)
          setErrorKey(null)
        }}
        onBlur={handleInputBlur}
        placeholder={customPlaceholder}
        aria-label={inputLabel}
        aria-invalid={errorKey ? true : undefined}
        aria-describedby={errorKey ? errorId : undefined}
        spellCheck={false}
      />
      {errorKey ? (
        <p id={errorId} role="alert" className="col-span-full text-destructive text-xs">
          {t(errorKey)}
        </p>
      ) : null}
    </div>
  )
}
