import { expect, test } from 'bun:test'
import * as commonCopy from '@zoltar/ui-core-shared/copy/common.js'
import * as openOracleCopy from '@zoltar/ui-statoblast-shared/copy/openOracle.js'
import * as reportingCopy from '@zoltar/ui-statoblast-shared/copy/reporting.js'
import * as zoltarCopy from '@zoltar/ui-zoltar-shared/copy/zoltar.js'

test('market and OpenOracle values own their complete spacing and units', () => {
	expect(openOracleCopy.formatTimingValue(12n, openOracleCopy.secondsAbbreviation)).toBe('12\u00a0s')
	expect(openOracleCopy.formatTimingValue(12n, openOracleCopy.blocks)).toBe('12\u00a0blocks')
})

test('dynamic value and unit copy uses nonbreaking separators', () => {
	expect(commonCopy.formatApproveTokenAmount('12', 'ETH')).toBe('Approve 12\u00a0ETH')
	expect(reportingCopy.claimDeposits('Yes', '2')).toBe('Claim 2\u00a0REP from Yes')
	expect(zoltarCopy.formatUseAllRep('12')).toBe('Use all 12\u00a0REP')
	expect(zoltarCopy.formatMigrationAmountExceeded('12')).toContain('12\u00a0REP')
	expect(zoltarCopy.formatMigrationApprovalRequired('12')).toContain('12\u00a0REP')
	expect(zoltarCopy.formatMigrationSummary('12')).toBe('Migrate 12\u00a0REP to:')
})
