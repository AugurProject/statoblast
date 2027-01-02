import { collateralBalance, expectBurnThenSettlement, traceCalls } from './burnEvidence'
import { readQuestionSnapshot, redeemCompleteSet } from '../../testSupport/simulator/utils/contracts/questionLedger'
import { decodeEventLog, keccak256 } from '@zoltar/core-shared/evm/ethereum'
import { describe, expect, test } from 'bun:test'
import {
	statoblast_questions_QuestionLedger_QuestionLedger as poolArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as claimLedgerArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as settlementArtifact,
} from '../../types/contractArtifact'
import { createWriteClient, writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { DAY } from '../../testSupport/simulator/utils/constants'
import { useSecurityPoolFixture, unit } from './securityPoolFixture'

describe('#1507 question settlement checkpoint semantics', () => {
	const fixture = useSecurityPoolFixture()
	test('mint settles old weights, reserves demand, updates the collateral state and funds fees before delivering shares', async () => {
		await fixture.prepare()
		const client = fixture.owner()
		const settlement = await client.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
		const claimLedger = await client.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'claimLedger' })
		const ledger = fixture.poolFor(fixture.base.questionId).questionLedger
		const capital = fixture.underwriterLedger
		const hash = await fixture.mint()
		const trace = await fixture.base.mockWindow.request({ method: 'debug_traceTransaction', params: [hash, { tracer: 'callTracer' }] })
		const calls = traceCalls(trace)
		expect(calls).not.toContain(settlement.toLowerCase() + keccak256('checkpointCapitalFees(uint256)').slice(0, 10))
		const expected = [
			[settlement, 'mintCompleteSets(address,address,uint256,address,uint256,uint256)'],
			[claimLedger, 'freezeMatured(uint64,uint48)'],
			[capital, 'checkpointFromSettlement((bool,uint256,uint256))'],
			[capital, 'setDemandForPurchase(uint256)'],
			[claimLedger, 'mint(uint64,uint256,uint256,uint48)'],
			[capital, 'applySettlement(uint256,uint256)'],
			[claimLedger, 'replaceFeeStream(uint64,uint256,uint128,uint48,uint48)'],
			[capital, 'applySettlement(uint256,uint256)'],
			[ledger, 'applyCompleteSetMint(uint256,uint256,(uint256,uint256,uint48))'],
			[capital, 'fundFees(uint8,uint256)'],
			[ledger, 'mintCompleteSetShares(address,uint256)'],
		] as const
		expect(calls.filter(call => call === capital.toLowerCase() + keccak256('checkpointFromSettlement((bool,uint256,uint256))').slice(0, 10))).toHaveLength(1)
		let cursor = 0
		for (const [address, signature] of expected) {
			const index = calls.indexOf(address.toLowerCase() + keccak256(signature).slice(0, 10), cursor)
			expect(index, signature).toBeGreaterThanOrEqual(cursor)
			cursor = index + 1
		}
	})

	test('complete-set redemption burns, settles once and pays before demand sync', async () => {
		await fixture.prepare()
		await fixture.mint(10n * unit)
		const client = fixture.other()
		// Pin the interval since mint. Wall-clock drift can turn redemption dust into
		// a whole fee unit and legitimately add a second collectFees to the trace.
		await fixture.base.mockWindow.setTime((await client.getBlock()).timestamp + 60n)
		const root = { abi: securityPoolArtifact.abi, address: fixture.securityPool }
		const question = fixture.poolFor(fixture.base.questionId).questionLedger
		const token = await client.readContract({ abi: poolArtifact.abi, address: question, functionName: 'shareToken' })
		const collateral = await client.readContract({ ...root, functionName: 'collateralToken' })
		const settlement = await client.readContract({ ...root, functionName: 'collateralCustody' })
		const claimLedger = await client.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'claimLedger' })
		const hash = await redeemCompleteSet(client, question, 4n * unit)
		const trace = await fixture.base.mockWindow.request({ method: 'debug_traceTransaction', params: [hash, { tracer: 'callTracer' }] })
		const calls = traceCalls(trace)
		expect(calls).not.toContain(settlement.toLowerCase() + keccak256('checkpointCapitalFees(uint256)').slice(0, 10))
		expectBurnThenSettlement(calls, question, token, settlement, 'burnCompleteSets(uint256,address,uint256)')
		const capital = fixture.underwriterLedger
		const expected = [
			[token, 'burnCompleteSets(uint256,address,uint256)'],
			[settlement, 'redeemQuestionSettlement(address,uint256)'],
			[claimLedger, 'redeem(uint64,uint256,uint256,uint48)'],
			[claimLedger, 'collectFees(uint64,uint256)'],
			[collateral, 'transfer(address,uint256)'],
			[capital, 'applySettlement(uint256,uint256)'],
		] as const
		// These would each be another settlement round.
		const repeats = [
			[settlement, 'checkpointQuestionSettlement(uint8)'],
			[claimLedger, 'checkpointFees(uint64,uint48)'],
			[claimLedger, 'finalizeQuestion(uint64,uint256,uint48)'],
			[claimLedger, 'replaceFeeStream(uint64,uint256,uint128,uint48,uint48)'],
			[capital, 'checkpointFromSettlement((bool,uint256,uint256))'],
		] as const
		// Compare all occurrences, including repeats. An extra callback between
		// burning shares and paying their owner would otherwise go unnoticed.
		const signatures = new Map([...expected, ...repeats].map(([address, signature]) => [address.toLowerCase() + keccak256(signature).slice(0, 10), signature]))
		expect(calls.flatMap(call => signatures.get(call) ?? [])).toEqual(expected.map(([, signature]) => signature))
	})

	test('#2015 a redemption charges every fee through price expiry without an earlier checkpoint', async () => {
		await fixture.prepare()
		await fixture.mint(10n * unit)
		const mock = fixture.base.mockWindow
		const client = fixture.owner()
		const ledger = fixture.poolFor(fixture.base.questionId).questionLedger
		const settlement = { abi: settlementArtifact.abi, address: await client.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' }) }
		const expiry = await client.readContract({ abi: capitalArtifact.abi, address: fixture.underwriterLedger, functionName: 'priceValidUntil' })
		await mock.setTime(BigInt(expiry) + 30n * 86_400n)
		const { poolTime, questionCash } = await client.readContract({ ...settlement, functionName: 'snapshotQuestion', args: [ledger] })
		expect(BigInt(poolTime)).toBeLessThan(BigInt(expiry))
		const caller = createWriteClient(mock, BigInt(ledger))
		const { result } = await caller.simulateContract({ ...settlement, functionName: 'redeemQuestionSettlement', args: [client.account.address, 10n * unit] })
		const [paid, remaining] = result
		expect(paid).toBeLessThan(questionCash)
		expect(paid).toBe(await client.readContract({ ...settlement, functionName: 'previewRedemptionNow', args: [ledger, 10n * unit] }))
		expect(BigInt(remaining.poolTime)).toBeGreaterThan(BigInt(expiry))
		await redeemCompleteSet(fixture.other(), ledger, unit)
	})

	const feeCollections = [
		{ name: 'a redemption', call: undefined },
		{ name: 'a fee checkpoint', call: 'updateSettlementCollateral' },
		{ name: 'a fee refresh', call: 'refreshSecurityPoolFees' },
	] as const
	for (const { name, call } of feeCollections) {
		test(`providers can claim every holding fee that ${name} charges`, async () => {
			await fixture.prepare()
			await fixture.mint(10n * unit)
			const client = fixture.owner()
			const ledger = fixture.poolFor(fixture.base.questionId).questionLedger
			const settlement = { abi: settlementArtifact.abi, address: await client.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' }) }
			const owedCapitalFees = async () => (await client.readContract({ ...settlement, functionName: 'universes', args: [fixture.base.genesisUniverse] })).owedCapitalFees
			const purchaseFee = await owedCapitalFees()
			await fixture.base.mockWindow.advanceTime(180n * DAY)
			if (call !== undefined) await writeContractAndWait(fixture.other(), () => fixture.other().writeContract({ abi: poolArtifact.abi, address: ledger, functionName: call }))
			await redeemCompleteSet(fixture.other(), ledger, 10n * unit)
			// The holding fee dwarfs the purchase fee, so losing it cannot hide in the bound below.
			expect(await owedCapitalFees()).toBeGreaterThan(10n * purchaseFee)
			await writeContractAndWait(client, () => client.writeContract({ abi: capitalArtifact.abi, address: fixture.underwriterLedger, functionName: 'claimEarnings', args: [client.account.address] }))
			// Every fee has vested by now, so only rounding dust may remain once the sole provider has claimed.
			expect(await owedCapitalFees()).toBeLessThan(10n)
		})
	}

	test('a redemption reports the fee stream left on the remaining shares', async () => {
		await fixture.prepare()
		await fixture.mint(10n * unit)
		const client = fixture.owner()
		const ledger = fixture.poolFor(fixture.base.questionId).questionLedger
		const settlement = { abi: settlementArtifact.abi, address: await client.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' }) }
		const claimLedger = { abi: claimLedgerArtifact.abi, address: await client.readContract({ ...settlement, functionName: 'claimLedger' }) }
		const collateralStateId = await client.readContract({ ...settlement, functionName: 'collateralStateIds', args: [fixture.base.genesisUniverse] })
		const stream = async () => (await client.readContract({ ...claimLedger, functionName: 'scaledQuestion', args: [collateralStateId, fixture.base.questionId] }))[0]
		const redeem = async (shares: bigint) => {
			const hash = await redeemCompleteSet(fixture.other(), ledger, shares)
			const receipt = await client.getTransactionReceipt({ hash })
			return receipt.logs.flatMap(log => {
				if (log.address.toLowerCase() !== claimLedger.address.toLowerCase()) return []
				const event = decodeEventLog({ abi: claimLedger.abi, topics: log.topics, data: log.data })
				return event.eventName === 'FeeStreamReplaced' ? [event.args] : []
			})
		}
		const before = await stream()
		expect(before.unitsPerSecond).toBeGreaterThan(0n)
		const partial = await redeem(4n * unit)
		const after = await stream()
		expect(after.unitsPerSecond).toBe((before.unitsPerSecond * 6n) / 10n)
		expect(after.feeEnd).toBe(before.feeEnd)
		expect(partial).toEqual([{ collateralStateId, questionId: fixture.base.questionId, claimUnitsPerSecond: after.unitsPerSecond, end: after.feeEnd }])
		expect(await redeem(6n * unit)).toEqual([{ collateralStateId, questionId: fixture.base.questionId, claimUnitsPerSecond: 0n, end: after.feeEnd }])
	})

	test('a stale checkpoint advances finality and credits ongoing fees once without callbacks', async () => {
		await fixture.prepare()
		await fixture.mint(10n * unit)
		const client = fixture.owner()
		const capital = { abi: capitalArtifact.abi, address: fixture.underwriterLedger }
		const settlement = { abi: settlementArtifact.abi, address: await client.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' }) }
		const claimLedger = { abi: claimLedgerArtifact.abi, address: await client.readContract({ ...settlement, functionName: 'claimLedger' }) }
		const purchaseFee = (await client.readContract({ ...settlement, functionName: 'universes', args: [fixture.base.genesisUniverse] })).owedCapitalFees
		const expiry = BigInt(await client.readContract({ ...capital, functionName: 'priceValidUntil' }))
		await fixture.base.mockWindow.setTime(expiry + 60n)
		const checkpoint = () => writeContractAndWait(client, () => client.writeContract({ ...capital, functionName: 'checkpoint' }))
		const hash = await checkpoint()
		const trace = await fixture.base.mockWindow.request({ method: 'debug_traceTransaction', params: [hash, { tracer: 'callTracer' }] })
		const call = (address: string, signature: string) => address.toLowerCase() + keccak256(signature).slice(0, 10)
		const pause = call(claimLedger.address, 'setFeeAccrualEnabled(uint64,bool,uint48)')
		const accrue = call(claimLedger.address, 'checkpointFees(uint64,uint48)')
		const credit = call(capital.address, 'applySettlement(uint256,uint256)')
		const sync = call(capital.address, 'reduceDemandTo(uint256)')
		const index = await client.readContract({ ...capital, functionName: 'commitmentIndex' })
		const allocate = call(index, 'creditProportionalFees(uint256)')
		const collect = call(claimLedger.address, 'collectFees(uint64,uint256)')
		const observed = [pause, accrue, collect, credit, sync, allocate]
		// The ledger receives one result and applies the credit locally. Neither
		// external credit nor external demand synchronization may reenter it.
		expect(
			traceCalls(trace)
				.filter(entry => observed.includes(entry))
				.slice(0, 3),
		).toEqual([accrue, collect, allocate])
		expect(traceCalls(trace)).not.toContain(pause)
		expect(traceCalls(trace)).not.toContain(credit)
		expect(traceCalls(trace)).not.toContain(sync)

		const balances = () => client.readContract({ ...settlement, functionName: 'universes', args: [fixture.base.genesisUniverse] })
		const [collateralStateId, , owed] = await balances()
		const [cash, , escrow, clock, , enabled] = await client.readContract({ ...claimLedger, functionName: 'totals', args: [collateralStateId] })
		expect(enabled).toBe(true)
		expect(BigInt(clock)).toBeGreaterThan(expiry)
		expect(escrow).toBe(0n)
		expect(owed).toBeGreaterThan(purchaseFee)
		expect(cash + owed).toBe(10n * unit + purchaseFee)
		await fixture.base.mockWindow.advanceTime(60n)
		await checkpoint()
		const nextOwed = (await balances()).owedCapitalFees
		expect(nextOwed).toBeGreaterThan(owed)
		expect(await client.readContract({ ...capital, functionName: 'demandRawCollateral' })).toBe(cash + owed - nextOwed)
	})

	test.each([{ siblingShares: 0n }, { siblingShares: 7n * unit }])('reconciles custody, demand and claim weights through the last burn with $siblingShares sibling shares', async ({ siblingShares }) => {
		await fixture.prepare()
		const client = fixture.owner()
		const { genesisUniverse, questionId } = fixture.base
		const question = fixture.poolFor(questionId).questionLedger
		const settlement = { abi: settlementArtifact.abi, address: await client.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' }) }
		const claimLedger = { abi: claimLedgerArtifact.abi, address: await client.readContract({ ...settlement, functionName: 'claimLedger' }) }
		const capital = { abi: capitalArtifact.abi, address: fixture.underwriterLedger }
		const reconcile = async (shares: bigint, remainingSiblingShares = siblingShares) => {
			const [collateralStateId, unassigned, owed] = await client.readContract({ ...settlement, functionName: 'universes', args: [genesisUniverse] })
			const [cash, , escrow] = await client.readContract({ ...claimLedger, functionName: 'totals', args: [collateralStateId] })
			const [weights] = await client.readContract({ ...claimLedger, functionName: 'scaledQuestion', args: [collateralStateId, questionId] })
			const [sibling] = await client.readContract({ ...claimLedger, functionName: 'scaledQuestion', args: [collateralStateId, fixture.secondQuestionId] })
			const demand = await client.readContract({ ...capital, functionName: 'demandRawCollateral' })
			expect(unassigned).toBe(0n)
			expect(escrow).toBe(0n)
			expect(demand).toBe(cash)
			expect(await collateralBalance(client, fixture.securityPool, settlement.address)).toBe(cash + owed)
			expect(weights.outcomeSupplyAttoShares).toBe(shares)
			expect(sibling.outcomeSupplyAttoShares).toBe(remainingSiblingShares)
			expect(weights.units + sibling.units).toBe((await client.readContract({ ...claimLedger, functionName: 'collateralStates', args: [collateralStateId] })).units)
			return { cash, owed }
		}

		await fixture.mint(10n * unit)
		const initial = await reconcile(10n * unit, 0n)
		expect(initial.cash).toBe(10n * unit)
		const siblingFee = siblingShares > 0n ? await client.readContract({ ...settlement, functionName: 'purchaseQuote', args: [genesisUniverse, fixture.secondQuestionId, siblingShares] }) : 0n
		if (siblingShares > 0n) await fixture.mint(siblingShares, fixture.secondQuestionId)
		const funded = await reconcile(10n * unit)
		expect(funded.cash + funded.owed).toBe(initial.cash + initial.owed + siblingShares + siblingFee)
		await fixture.base.mockWindow.advanceTime(60n)
		await writeContractAndWait(client, () => client.writeContract({ ...capital, functionName: 'checkpoint' }))
		const accrued = await reconcile(10n * unit)
		expect(accrued.owed).toBeGreaterThan(funded.owed)
		expect(funded.cash - accrued.cash).toBe(accrued.owed - funded.owed)
		await redeemCompleteSet(fixture.other(), question, 4n * unit)
		await reconcile(6n * unit)
		await redeemCompleteSet(fixture.other(), question, 6n * unit)
		if (siblingShares > 0n) {
			expect((await reconcile(0n)).cash).toBeGreaterThan(0n)
			await redeemCompleteSet(fixture.other(), fixture.poolFor(fixture.secondQuestionId).questionLedger, siblingShares)
		}
		expect((await reconcile(0n, 0n)).cash).toBe(0n)
	})

	test('a pool checkpoint updates the figures of every question without a call to its ledger', async () => {
		await fixture.prepare()
		await fixture.mint(10n * unit)
		const client = fixture.owner()
		const ledger = fixture.poolFor(fixture.base.questionId).questionLedger
		const before = await readQuestionSnapshot(client, ledger)
		await fixture.base.mockWindow.advanceTime(60n)
		await writeContractAndWait(client, () => client.writeContract({ abi: capitalArtifact.abi, address: fixture.underwriterLedger, functionName: 'checkpoint' }))
		const current = await readQuestionSnapshot(client, ledger)
		expect(current.poolTime).toBeGreaterThan(before.poolTime)
		expect(current.questionCash).toBeLessThan(before.questionCash)
		expect(current.outcomeSupplyAttoShares).toBe(before.outcomeSupplyAttoShares)
	})
})
