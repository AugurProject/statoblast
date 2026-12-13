import { keccak256 } from '@zoltar/core-shared/evm/ethereum'
import { describe, expect, test } from 'bun:test'
import {
	statoblast_questions_QuestionLedger_QuestionLedger as poolArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_capital_SecurityPoolCapitalLedger_SecurityPoolCapitalLedger as capitalArtifact,
	statoblast_securityPool_settlement_SecurityPoolSettlement_SecurityPoolSettlement as settlementArtifact,
} from '../../types/contractArtifact'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { useSecurityPoolFixture, unit } from './securityPoolFixture'

// Follow external calls in execution order, skipping the delegatecall that repeats each clone's calldata.
function traceCalls(frame: unknown): string[] {
	if (typeof frame !== 'object' || frame === null) return []
	const calls: unknown = Reflect.get(frame, 'calls')
	const input: unknown = Reflect.get(frame, 'input')
	const to: unknown = Reflect.get(frame, 'to')
	const result = Reflect.get(frame, 'type') === 'CALL' && typeof input === 'string' && typeof to === 'string' ? [to.toLowerCase() + input.slice(0, 10)] : []
	if (Array.isArray(calls)) result.push(...calls.flatMap(traceCalls))
	return result
}

describe('#1507 question settlement checkpoint semantics', () => {
	const fixture = useSecurityPoolFixture()
	test('mint settles old weights, reserves demand, updates the book and funds fees before delivering shares', async () => {
		await fixture.prepare()
		const client = fixture.owner()
		const settlement = await client.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'settlement' })
		const book = await client.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'ledger' })
		const ledger = fixture.poolFor(fixture.base.questionId).questionLedger
		const capital = fixture.capitalLedger
		const hash = await fixture.mint()
		const trace = await fixture.base.mockWindow.request({ method: 'debug_traceTransaction', params: [hash, { tracer: 'callTracer' }] })
		const calls = traceCalls(trace)
		const expected = [
			[capital, 'checkpoint()'],
			[settlement, 'checkpointCapitalFees(uint248,uint48)'],
			[capital, 'setDemand(uint256)'],
			[settlement, 'checkpointCapitalFees(uint248,uint48)'],
			[book, 'mint(uint64,uint256,uint256,uint48)'],
			[capital, 'synchronizeDemand(uint256)'],
			[capital, 'checkpoint()'],
			[settlement, 'checkpointCapitalFees(uint248,uint48)'],
			[book, 'replaceFeeStream(uint64,uint256,uint128,uint48,uint48)'],
			[ledger, 'applyCompleteSetMint(uint256,uint256,uint256,uint256,uint48)'],
			[capital, 'fundVestedFees(uint256)'],
			[ledger, 'mintCompleteSetShares(address,uint256)'],
		] as const
		let cursor = 0
		for (const [address, signature] of expected) {
			const index = calls.indexOf(address.toLowerCase() + keccak256(signature).slice(0, 10), cursor)
			expect(index, signature).toBeGreaterThanOrEqual(cursor)
			cursor = index + 1
		}
	})

	test('keeps checkpoint evidence stable between writes while quotes use current central accounting', async () => {
		await fixture.prepare()
		await fixture.mint(10n * unit)
		const client = fixture.owner()
		const pool = { abi: poolArtifact.abi, address: fixture.poolFor(fixture.base.questionId).questionLedger }
		const settlement = await client.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'settlement' })
		const evidence = async () => Promise.all([client.readContract({ ...pool, functionName: 'shareTokenSupplyAttoShares' }), client.readContract({ ...pool, functionName: 'settlementCollateralAttoEth' }), client.readContract({ ...pool, functionName: 'lastSettlementSecurityPoolTime' })])
		const before = await evidence()
		await fixture.base.mockWindow.advanceTime(60n)
		await writeContractAndWait(client, () => client.writeContract({ abi: capitalArtifact.abi, address: fixture.capitalLedger, functionName: 'checkpoint' }))
		const current = await client.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'snapshotQuestion', args: [pool.address] })
		expect(current.timestamp).toBeGreaterThan(before[2] ?? 0n)
		expect(await evidence()).toEqual(before)
		await writeContractAndWait(client, () => client.writeContract({ ...pool, functionName: 'updateSettlementCollateral' }))
		const after = await evidence()
		const synchronized = await client.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'snapshotQuestion', args: [pool.address] })
		expect(after).toEqual([synchronized.outcomeSupplyAttoShares, synchronized.questionCashAttoEth, synchronized.timestamp])
	})
})
