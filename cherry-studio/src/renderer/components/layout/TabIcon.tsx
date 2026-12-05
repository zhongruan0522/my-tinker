import { Globe } from 'lucide-react'
import { type FC, useState } from 'react'

import { Avatar, AvatarFallback, AvatarImage, EmojiIcon } from '@cherrystudio/ui'
import { LocalAgentIcon } from '@renderer/components/icons/LocalAgentIcon'
import { cn } from '@renderer/utils/style'
import { TAB_ICON_CLI_PREFIX, TAB_ICON_EMOJI_PREFIX } from '@renderer/utils/tabIcons'
import { TRANSIENT_WEB_PAGE_ROUTE_PREFIX } from '@renderer/utils/transientWebPage'

import type { Tab } from '../../hooks/tab'
import { getTabIcon } from './tabIcons'

/**
 * Renders a tab's icon: a per-entity emoji, a CLI avatar, an image url, or —
 * when no icon is set — the route's default glyph.
 * Shared by the main tab strip (AppShellTabBar) and the sub-window title bar.
 */
export const TabIcon: FC<{ tab: Tab; size: number; className?: string }> = ({ tab, size, className }) => {
  const [failedIcon, setFailedIcon] = useState<string>()
  // A broken uploaded avatar falls back to the saved emoji, like the chat header.
  const icon = tab.icon && tab.icon === failedIcon ? tab.iconFallback : tab.icon
  // A page opened for the session only shows the icon its opener supplied, as a round mark.
  const isWebPage = tab.url.startsWith(TRANSIENT_WEB_PAGE_ROUTE_PREFIX)
  if (tab.url === '/app/browser' || tab.url.startsWith('/app/browser?')) {
    return (
      <Avatar className={cn('rounded-[3px]', className)} style={{ width: size, height: size }}>
        <AvatarImage src={tab.icon} alt="" referrerPolicy="no-referrer" />
        <AvatarFallback className="rounded-none bg-transparent">
          <Globe size={size} strokeWidth={1.6} />
        </AvatarFallback>
      </Avatar>
    )
  }
  if (icon?.startsWith(TAB_ICON_CLI_PREFIX)) {
    return <LocalAgentIcon cliId={icon.slice(TAB_ICON_CLI_PREFIX.length)} size={size} className={className} />
  }
  if (icon) {
    // Per-entity emoji (the chat assistant's avatar), stored as `emoji:<glyph>`.
    if (icon.startsWith(TAB_ICON_EMOJI_PREFIX)) {
      return <EmojiIcon emoji={icon.slice(TAB_ICON_EMOJI_PREFIX.length)} size={size} className={className} />
    }
    if (isWebPage) {
      return (
        <img
          src={icon}
          alt=""
          draggable={false}
          className={cn('shrink-0 select-none rounded-full object-cover', className)}
          style={{ width: size, height: size }}
        />
      )
    }
    return (
      <img
        src={icon}
        alt=""
        draggable={false}
        className={cn('rounded-[3px] object-cover select-none', className)}
        style={{ width: size, height: size }}
        onError={() => setFailedIcon(icon)}
      />
    )
  }
  const Icon = getTabIcon(tab)
  return <Icon size={size} strokeWidth={1.6} className={className} />
}
