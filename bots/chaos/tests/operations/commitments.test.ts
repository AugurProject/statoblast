import { decodeFunctionData, parseAbi } from '@zoltar/core-shared/evm/ethereum'
import { describe, expect, test } from 'bun:test'
import { completeSetDefinition } from '../../src/operations/statoblast/complete-sets.ts'
import { snapshotFixture } from './fixture.ts'

const options = { seed: 1, maximumBlockIntervalSeconds: 15 }

function fixture() {
	const snapshot = snapshotFixture()
	const pool = snapshot.pools[0]
	if (pool === undefined) throw new Error('Missing pool fixture')
	pool.escalationGame = '0x0000000000000000000000000000000000000000'
	pool.settlementRawCollateral = '1'
	pool.projectedSettlementRawCollateral = '1'
	pool.additionalMintCapacityRawCollateral = '0'
	return { snapshot, pool }
}

describe('standing commitment keeper planning', () => {
	for (const kind of ['redeem', 'winning'] as const) {
		test(`native ${kind} requires a positive payout before expiry`, () => {
			const { snapshot, pool } = fixture()
			pool.projectedSettlementRawCollateral = pool.shareTokenSupplyAttoShares
			if (kind === 'winning') pool.questionOutcome = 1
			const plan = completeSetDefinition(kind).buildPlan(snapshot, options)
			const step = plan?.steps[0]
			if (step === undefined) throw new Error('Expected native redemption plan')
			const decoded = decodeFunctionData({ abi: parseAbi(['function redeemCompleteSet(uint256,uint256,uint256)', 'function redeemShares(uint256,uint256)']), data: step.data })
			expect(decoded.functionName).toBe(kind === 'redeem' ? 'redeemCompleteSet' : 'redeemShares')
			expect(decoded.args?.slice(-2)).toEqual([1n, BigInt(snapshot.anchor.timestamp) + 1200n])
		})
	}

	test('complete-set issuance closes at question maturity while complete-set redemption remains available', () => {
		const { snapshot, pool } = fixture()
		const question = snapshot.questions[0]
		if (question === undefined) throw new Error('Missing question fixture')
		pool.additionalMintCapacityRawCollateral = '10000000000000000000'
		question.endTime = (BigInt(snapshot.anchor.timestamp) + 1_000n).toString()
		pool.purchaseQuote = { spender: pool.coordinator, mintRawCollateral: 1000n.toString(), feeRawCollateral: 100n.toString(), minimumShares: '1000' }
		const mint = completeSetDefinition('create')
		expect(mint.buildPlan(snapshot, options)?.deadlineTimestamp).toBe((BigInt(question.endTime) - 1n).toString())
		question.endTime = (BigInt(snapshot.anchor.timestamp) + 1n).toString()
		expect(mint.buildPlan(snapshot, options)).toBeUndefined()
		question.endTime = snapshot.anchor.timestamp
		expect(mint.buildPlan(snapshot, options)).toBeUndefined()
		expect(mint.evaluate(snapshot, options).eligible).toBe(false)
		pool.projectedSettlementRawCollateral = pool.shareTokenSupplyAttoShares
		expect(completeSetDefinition('redeem').buildPlan(snapshot, options)?.steps).toHaveLength(1)
	})
})
