import { expect, test } from 'bun:test'
import { parseSettings, serializedSettings } from '../../src/config/settings.ts'
import { parseSecurityPoolPolicy, parseSecurityPoolSelections } from '../../src/config/security-pool-policy.ts'
import example from '../../config/operator.example.json'
import { securityPoolAddress } from '../support/security-pool-observation.ts'

test('security pool execution starts disabled with zero exposure caps, no selections and no approvals', () => {
	const settings = parseSettings(example)
	expect(settings.selectedSecurityPools).toEqual([])
	expect(settings.approvedUniverses).toEqual([])
	expect(settings.securityPoolPolicy.allowFundedTakeovers).toBe(false)
	expect(settings.securityPoolPolicy.takeoverIncomeHorizonSeconds).toBe(0)
	expect(settings.securityPoolPolicy.maximumPrincipalAttoRep).toBe(0n)
	expect(settings.runtime.execute).toBe(false)
	expect(settings.paused).toBe(true)
	expect(parseSettings(serializedSettings(settings))).toEqual(settings)
})

test('explicit security pool selections are bounded, unique and independent of universe approval', () => {
	const selection = { address: securityPoolAddress, universeId: '0' }
	expect(parseSecurityPoolSelections([selection])).toEqual([{ address: securityPoolAddress, universeId: 0n }])
	expect(() => parseSecurityPoolSelections([selection, selection])).toThrow('Duplicate')
	expect(() => parseSecurityPoolSelections([{ ...selection, universeId: (2n ** 256n).toString() }])).toThrow('uint256')
	expect(() => parseSecurityPoolPolicy({ allowFundedTakeovers: true })).toThrow('positive')
	expect(() => parseSecurityPoolPolicy({ maximumPositionsPerScan: 257 })).toThrow('maximumPositionsPerScan must be an integer from 1 through 256')
	expect(() => parseSecurityPoolPolicy({ maximumPrincipalRep: '2', maximumTotalPrincipalRep: '1' })).toThrow('total')
})

test('price reports are off by default, and their limit survives a settings round trip', () => {
	expect(parseSettings(example).securityPoolPolicy.maximumReportRawCollateral).toBe(0n)
	const settings = parseSettings({ ...example, securityPoolPolicy: { ...example.securityPoolPolicy, maximumReportCollateral: '2.5' } })
	expect(settings.securityPoolPolicy.maximumReportRawCollateral).toBe(25n * 10n ** 17n)
	expect(parseSettings(serializedSettings(settings))).toEqual(settings)
})

test('settings reject the fields of the former report sponsorship path', () => {
	expect(Object.keys(serializedSettings(parseSettings(example)).securityPoolPolicy)).not.toContain('maximumReportFundingEth')
	for (const field of ['maximumReportFundingEth', 'reportOperationGasLimit', 'reportOperationsGasLimit']) {
		expect(() => parseSettings({ ...example, securityPoolPolicy: { ...example.securityPoolPolicy, [field]: field === 'maximumReportFundingEth' ? '0.25' : 3_000_000 } })).toThrow(`unsupported field ${field}`)
	}
})

test('repair income horizons are bounded and survive settings round trips', () => {
	const settings = parseSettings({ ...example, securityPoolPolicy: { ...example.securityPoolPolicy, takeoverIncomeHorizonSeconds: 86400 } })
	expect(parseSettings(serializedSettings(settings)).securityPoolPolicy.takeoverIncomeHorizonSeconds).toBe(86400)
	expect(() => parseSecurityPoolPolicy({ takeoverIncomeHorizonSeconds: -1 })).toThrow('takeoverIncomeHorizonSeconds must be an integer from 0 through 31536000')
	expect(() => parseSecurityPoolPolicy({ takeoverIncomeHorizonSeconds: 31_536_001 })).toThrow('takeoverIncomeHorizonSeconds must be an integer from 0 through 31536000')
})

test('#1493: the protocol default health target is configurable', () => {
	expect(parseSecurityPoolPolicy({ targetHealthFactorBps: 10_000 }).targetHealthFactorBps).toBe(10_000n)
	expect(() => parseSecurityPoolPolicy({ targetHealthFactorBps: 9_999 })).toThrow('targetHealthFactorBps must be an integer from 10000 through 1000000')
})
