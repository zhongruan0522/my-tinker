import { memo } from 'react'

import { useGlobalSearchTopicContext } from '@renderer/hooks/useGlobalSearchEntryContext'

export const GlobalSearchTopicContext = memo(function GlobalSearchTopicContext({ topicId }: { topicId: string }) {
  const { name } = useGlobalSearchTopicContext(topicId)
  if (!name) return null

  return <span className="ml-2 max-w-[40%] shrink-0 truncate text-muted-foreground text-xs leading-4">{name}</span>
})
