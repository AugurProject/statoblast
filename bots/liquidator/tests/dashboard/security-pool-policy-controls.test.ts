import { expect, test } from 'bun:test'
import { settingsPageMarkup } from '../../src/dashboard/settings-page.tsx'
import { decodeConfiguration } from '../../src/dashboard/api-validation.ts'
import { enabledAutomaticActions } from '../../src/dashboard/strategy-form.ts'
import { serializedSettings } from '../../src/config/settings.ts'
import { securityPoolSettings } from '../support/security-pool-observation.ts'

test('settings expose the funded security pool policy used by execution', () => {
	for (const name of ['allowFundedTakeovers', 'maximumPrincipalRep', 'maximumTotalPrincipalRep', 'maximumCommitmentCollateral', 'maximumOwnFundingRep', 'maximumReportCollateral', 'minimumNetRewardEth', 'walletReserveEth', 'targetHealthFactorBps']) expect(settingsPageMarkup).toContain(`name="${name}"`)
	for (const name of ['allowAutomaticDeposits', 'allowAutomaticWithdrawals', 'vaultTopUpHealthBps', 'maximumLiquidationDebtEth']) expect(settingsPageMarkup).not.toContain(`name="${name}"`)
})

test('resume consent describes the actual saved security pool automation switch', () => {
	const settings = securityPoolSettings()
	expect(enabledAutomaticActions(decodeConfiguration(serializedSettings(settings)))).toEqual(['funded takeovers', 'earnings claims'])
	settings.securityPoolPolicy.maximumReportRawCollateral = 1n
	expect(enabledAutomaticActions(decodeConfiguration(serializedSettings(settings)))).toEqual(['funded takeovers', 'earnings claims', 'price reports'])
	settings.securityPoolPolicy.allowFundedTakeovers = false
	expect(enabledAutomaticActions(decodeConfiguration(serializedSettings(settings)))).toEqual([])
})
