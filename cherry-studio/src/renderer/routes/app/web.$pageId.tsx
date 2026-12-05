import { createFileRoute } from '@tanstack/react-router'

import TransientWebPage from '@renderer/components/webPage/TransientWebPage'

export const Route = createFileRoute('/app/web/$pageId')({
  component: WebPageRoute
})

function WebPageRoute() {
  const { pageId } = Route.useParams()
  return <TransientWebPage pageId={pageId} />
}
