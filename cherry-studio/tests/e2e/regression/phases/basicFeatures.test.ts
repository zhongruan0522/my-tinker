import { caseDefinition } from '../../../../scripts/e2e/regression/cases'
import { test } from '../fixture'
import { marketplaceNavigation } from '../scenarios/marketplaceNavigation'

test(...caseDefinition('MARKET-01'), async ({ mainWindow: page }) => {
  await marketplaceNavigation(page)
})
