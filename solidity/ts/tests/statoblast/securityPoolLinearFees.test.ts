import { MAX_UINT256 } from '../../testSupport/simulator/utils/constants'
import { loadCompleteSetRedemptionQuote } from '../../../../ui/statoblastShared/ts/protocol/redemptionQuote.js'
import { describe, expect, test } from 'bun:test'
import {
	statoblast_questions_QuestionLedger_QuestionLedger as poolArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_capital_SecurityPoolCapitalFeeStreams_SecurityPoolCapitalFeeStreams as streamArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as settlementArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as servicesArtifact,
	statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as claimLedgerArtifact,
} from '../../types/contractArtifact'
import { loadSecurityPoolCapitalSnapshot, loadSecurityPoolClaimableEarnings } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { redeemCompleteSet } from '../../testSupport/simulator/utils/contracts/questionLedger'
import { balanceOfShares } from '../../testSupport/simulator/utils/contracts/statoblast'
import { getInfraContractAddresses } from '../../testSupport/simulator/utils/contracts/deployStatoblast'
import { getERC20Balance } from '../../testSupport/simulator/utils/utilities'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'
import { settlementOf } from '../../testSupport/securityPoolModules'

describe('Statoblast: central question fees and vested capital earnings', () => {
	const fixture = useSecurityPoolFixture()
	const capital = () => ({ abi: capitalArtifact.abi, address: fixture.underwriterLedger })
	const checkpoint = () => writeContractAndWait(fixture.owner(), () => fixture.owner().writeContract({ ...capital(), functionName: 'checkpoint' }))
	const question = async () => {
		const settlement = await fixture.owner().readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
		const claimLedger = await fixture.owner().readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'claimLedger' })
		const collateralStateId = await fixture.owner().readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'collateralStateIds', args: [fixture.base.genesisUniverse] })
		return (await fixture.owner().readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'question', args: [collateralStateId, fixture.base.questionId] }))[0]
	}

	test('#1706 public fee schedule matches the applied rounded end', async () => {
		await fixture.prepare()
		await fixture.mint(100n * unit)
		const state = await question()
		const services = await fixture.owner().readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
		const [rate, stop] = await fixture.owner().readContract({ abi: servicesArtifact.abi, address: services, functionName: 'feeStream', args: [fixture.poolFor(fixture.base.questionId).questionLedger] })
		expect([rate, stop]).toEqual([state.scaledFeeCashPerSecond, BigInt(state.feeEnd)])
		const settlement = await fixture.owner().readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
		const claimLedger = await fixture.owner().readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'claimLedger' })
		const discarded = await fixture.owner().readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'normalizeFeeStream', args: [1n, 86_999n, 86_400n, 599n] })
		expect([...discarded]).toEqual([0n, 0n])
	})

	test('#1827 the fee stream rounds its rate up instead of rejecting truncated purchases', async () => {
		await fixture.prepare()
		await fixture.mint(100n * unit)
		const client = fixture.owner()
		const settlement = await client.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
		const claimLedger = await client.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'claimLedger' })
		const collateralStateId = await client.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'collateralStateIds', args: [fixture.base.genesisUniverse] })
		const [state] = await client.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'scaledQuestion', args: [collateralStateId, fixture.base.questionId] })
		const annualFeeBps = await client.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'annualFeeBps' })
		const denominator = 10_000n * 365n * 86_400n
		const numerator = state.principalUnits * annualFeeBps
		expect(numerator % denominator).not.toBe(0n)
		expect(state.unitsPerSecond).toBe(numerator / denominator + 1n)
	})

	test('#1246 purchase fee quotes use the minting principal, capped by the cash on a decayed question', async () => {
		await fixture.prepare()
		await fixture.mint(300_000_000n)
		await fixture.base.mockWindow.advanceTime(300n)
		await checkpoint()
		const client = fixture.owner()
		const settlement = await client.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
		const claimLedger = await client.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'claimLedger' })
		const collateralStateId = await client.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'collateralStateIds', args: [fixture.base.genesisUniverse] })
		const [state] = await client.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'scaledQuestion', args: [collateralStateId, fixture.base.questionId] })
		const cash = 10n ** 24n
		const shares = (cash * 1_000_000_000n * state.outcomeSupplyAttoShares) / state.units
		const principalUnits = (state.principalUnits * shares + state.outcomeSupplyAttoShares - 1n) / state.outcomeSupplyAttoShares
		const principal = (principalUnits + 1_000_000_000n - 1n) / 1_000_000_000n
		const denominator = 10_000n * 365n * 86_400n
		const purchaseFeePeriod = BigInt(await client.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'purchaseFeePeriod' }))
		// Holding fees have lowered each share's value, so the minted principal exceeds the cash added
		// and the cash is the fee basis.
		expect(principal).toBeGreaterThan(cash)
		const expected = (cash * 1_000n * purchaseFeePeriod + denominator - 1n) / denominator
		const fee = await client.readContract({ ...(await settlementOf(client, fixture.securityPool)), functionName: 'purchaseQuote', args: [fixture.base.genesisUniverse, fixture.base.questionId, cash] })
		expect(fee).toBe(expected)
	})

	test('#1246 low-decimal-sized principal pays holding fees over elapsed time', async () => {
		await fixture.prepare()
		await fixture.mint(300_000_000n)
		const before = await question()
		await fixture.base.mockWindow.advanceTime(300n)
		await checkpoint()
		const after = await question()
		const paid = before.wholeUnits - after.wholeUnits
		expect(paid).toBeGreaterThanOrEqual(280n)
		expect(paid).toBeLessThanOrEqual(300n)
	})

	test('purchase fees charge the purchase-fee period of holding fee, at least the minimum, and reject insufficient budgets atomically', async () => {
		await fixture.prepare()
		const target = await settlementOf(fixture.owner(), fixture.securityPool)
		const quote = (cash: bigint) => fixture.owner().readContract({ ...target, functionName: 'purchaseQuote', args: [fixture.base.genesisUniverse, fixture.base.questionId, cash] })
		// One day at a 10% annual rate on a fresh question's principal, rounded up.
		const fee = await quote(10n * unit)
		expect(fee).toBe((10n * unit * 1_000n * 86_400n + 10_000n * 365n * 86_400n - 1n) / (10_000n * 365n * 86_400n))
		expect(await quote(2n)).toBe(unit / 1_000n)
		await expect(fixture.mint(10n * unit, fixture.base.questionId, { budget: fee - 1n })).rejects.toThrow('Purchase fee exceeds budget')
		expect(await fixture.owner().readContract({ ...capital(), functionName: 'demandRawCollateral' })).toBe(0n)
		await fixture.mint(10n * unit)
		// Later buyers pay the same period on their own principal.
		expect(await quote(10n * unit)).toBeLessThanOrEqual(fee)
		const streams = await fixture.owner().readContract({ ...capital(), functionName: 'feeStreams' })
		expect(await fixture.owner().readContract({ abi: streamArtifact.abi, address: streams, functionName: 'outstandingRawCollateral', args: [0] })).toBeGreaterThan(0n)
	})

	test('temporary capacity cannot lower a question fee or leave a discounted stream after reducing it', async () => {
		await fixture.prepare()
		await fixture.mint(100n * unit)
		const initial = await question()
		await fixture.deposit(500n * unit, fixture.other())
		await fixture.authorize(200n * unit, fixture.other())
		await writeContractAndWait(fixture.other(), () => fixture.other().writeContract({ abi: poolArtifact.abi, address: fixture.poolFor(fixture.base.questionId).questionLedger, functionName: 'refreshSecurityPoolFees' }))
		expect((await question()).scaledFeeCashPerSecond).toBe(initial.scaledFeeCashPerSecond)
		await writeContractAndWait(fixture.other(), () => fixture.other().writeContract({ ...capital(), functionName: 'setCommitment', args: [0n] }))
		expect((await question()).scaledFeeCashPerSecond).toBe(initial.scaledFeeCashPerSecond)
		// #1827: the stream rounds its claim-unit rate up.
		const denominator = 10_000n * 365n * 86_400n
		expect(initial.scaledFeeCashPerSecond).toBe((initial.feePrincipalCash * 1_000n * 1_000_000_000n + denominator - 1n) / denominator)
		await writeContractAndWait(fixture.other(), () => fixture.other().writeContract({ ...capital(), functionName: 'withdrawPrincipal', args: [500n * unit, fixture.other().account.address] }))
	})

	test('checkpointing does not rebase fee principal, and a round trip preserves the old shares fee basis', async () => {
		await fixture.prepare()
		await fixture.mint(100n * unit)
		const initial = await question()
		expect(initial.feePrincipalCash).toBe(100n * unit)
		expect(initial.scaledFeeCashPerSecond).toBeGreaterThan(0n)
		await fixture.base.mockWindow.advanceTime(30n)
		await checkpoint()
		expect((await question()).feePrincipalCash).toBe(initial.feePrincipalCash)
		await fixture.mint(10n * unit, fixture.base.questionId, { sender: fixture.owner() })
		const pool = fixture.poolFor(fixture.base.questionId)
		const ownShares = await balanceOfShares(fixture.owner(), pool.shareToken, fixture.base.genesisUniverse, fixture.owner().account.address)
		await redeemCompleteSet(fixture.owner(), pool.questionLedger, ownShares[0])
		const after = await question()
		expect(after.outcomeSupplyAttoShares).toBe(initial.outcomeSupplyAttoShares)
		expect(after.feePrincipalCash).toBeGreaterThanOrEqual(initial.feePrincipalCash - 2n)
		expect(after.feePrincipalCash).toBeLessThanOrEqual(initial.feePrincipalCash + 2n)
	})

	test('a read-only checkpoint shows passive earnings the ledger has not credited yet, and claiming pays them', async () => {
		await fixture.prepare()
		await fixture.mint(100n * unit)
		await fixture.base.mockWindow.advanceTime(100n)
		const client = fixture.owner()
		const owner = client.account.address
		const credited = await loadSecurityPoolCapitalSnapshot({ client, owner, securityPool: fixture.securityPool })
		expect(credited.accruedFeesRawCollateral).toBe(0n)
		const claimable = await loadSecurityPoolClaimableEarnings(credited, async (contracts, blockNumber) => await client.multicall({ contracts, allowFailure: false, blockNumber, multicallAddress: getInfraContractAddresses().multicall3 }))
		expect(claimable.feesRawCollateral).toBeGreaterThan(0n)
		const token = await client.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralToken' })
		const collateralBefore = await getERC20Balance(client, token, owner)
		const nativeBefore = await client.getBalance({ address: owner })
		const receipt = await client.waitForTransactionReceipt({ hash: await writeContractAndWait(client, () => client.writeContract({ ...capital(), functionName: 'claimEarnings', args: [client.account.address] })) })
		if (receipt.effectiveGasPrice === undefined) throw new Error('The claim receipt has no gas price.')
		const received = (await getERC20Balance(client, token, owner)) - collateralBefore
		expect(nativeBefore - (await client.getBalance({ address: owner }))).toBe(receipt.gasUsed * receipt.effectiveGasPrice)
		// The claim runs a moment after the preview, so it can only have earned more.
		expect(received).toBeGreaterThanOrEqual(claimable.feesRawCollateral)
		expect((await loadSecurityPoolCapitalSnapshot({ client, owner, securityPool: fixture.securityPool })).accruedFeesRawCollateral).toBe(0n)
	})

	test('#1332 prepaid purchase rewards remain earned by the existing backing after price expiry', async () => {
		await fixture.prepare()
		const cash = 100n * unit
		const fee = await fixture.owner().readContract({ ...(await settlementOf(fixture.owner(), fixture.securityPool)), functionName: 'purchaseQuote', args: [fixture.base.genesisUniverse, fixture.base.questionId, cash] })
		await fixture.mint(cash)
		await fixture.base.mockWindow.advanceTime(2n * 86_400n)
		await checkpoint()
		const owner = await loadSecurityPoolCapitalSnapshot({ client: fixture.owner(), owner: fixture.owner().account.address, securityPool: fixture.securityPool })
		expect(owner.accruedFeesRawCollateral).toBeGreaterThanOrEqual(fee - 1n)
	})

	test('new deposits do not capture old earnings and holding fees continue through price expiry', async () => {
		await fixture.prepare()
		await fixture.mint(100n * unit)
		await fixture.base.mockWindow.advanceTime(100n)
		await checkpoint()
		const owner = await loadSecurityPoolCapitalSnapshot({ client: fixture.owner(), owner: fixture.owner().account.address, securityPool: fixture.securityPool })
		expect(owner.accruedFeesRawCollateral).toBeGreaterThan(0n)
		await fixture.deposit(100n * unit, fixture.other())
		const newcomer = await loadSecurityPoolCapitalSnapshot({ client: fixture.other(), owner: fixture.other().account.address, securityPool: fixture.securityPool })
		expect(newcomer.accruedFeesRawCollateral).toBe(0n)
		await fixture.base.mockWindow.setTime(await fixture.owner().readContract({ ...capital(), functionName: 'priceValidUntil' }))
		await checkpoint()
		const demand = await fixture.owner().readContract({ ...capital(), functionName: 'demandRawCollateral' })
		await fixture.base.mockWindow.advanceTime(100n)
		await checkpoint()
		expect(await fixture.owner().readContract({ ...capital(), functionName: 'demandRawCollateral' })).toBeLessThan(demand)
		await expect(fixture.mint(unit)).rejects.toThrow('Purchase exceeds healthy capacity')
		await fixture.refreshPrice()
		await fixture.mint(unit)
		expect(await fixture.owner().readContract({ ...capital(), functionName: 'demandRawCollateral' })).toBeGreaterThan(demand)
	})

	test.each([false, true])('#1633 native redemption matches accrued holding fees with an explicit zero minimum (expired %s)', async expired => {
		await fixture.prepare()
		const client = fixture.other()
		await fixture.mint(100n * unit)
		const pool = fixture.poolFor(fixture.base.questionId).questionLedger
		const shares = unit
		const reviewedCash = await client.readContract({ abi: poolArtifact.abi, address: pool, functionName: 'attoSharesToRawCollateral', args: [shares] })
		if (expired) await fixture.base.mockWindow.setTime(await client.readContract({ ...capital(), functionName: 'priceValidUntil' }))
		await fixture.base.mockWindow.advanceTime(120n)
		const saved = await fixture.base.mockWindow.anvilSnapshot()
		// The simulator mines a transaction at the parent timestamp plus one, independent of wall time.
		const executionTime = (await client.getBlock()).timestamp + 1n
		await fixture.base.mockWindow.setTime(executionTime)
		const publicQuote = await client.readContract({ abi: poolArtifact.abi, address: pool, functionName: 'attoSharesToRawCollateral', args: [shares] })
		const quote = await loadCompleteSetRedemptionQuote(client, pool, shares, await client.getBlockNumber())
		expect(quote.cash).toBe(publicQuote)
		expect(quote.cash).toBeLessThan(reviewedCash)
		expect(quote.cash).toBeLessThan(shares)
		const token = await client.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralToken' })
		const before = await getERC20Balance(client, token, client.account.address)
		await fixture.base.mockWindow.anvilRevert(saved)
		await writeContractAndWait(client, () => client.writeContract({ abi: poolArtifact.abi, address: pool, functionName: 'redeemCompleteSet', args: [shares, 0n, MAX_UINT256] }))
		expect((await client.getBlock()).timestamp).toBe(executionTime)
		expect((await getERC20Balance(client, token, client.account.address)) - before).toBe(quote.cash)
	})

	test('full complete-set redemption cancels future question fees and preserves nonrefundable vested purchase income', async () => {
		await fixture.prepare()
		await fixture.mint(100n * unit)
		const pool = fixture.poolFor(fixture.base.questionId)
		const balances = await balanceOfShares(fixture.owner(), pool.shareToken, fixture.base.genesisUniverse, fixture.other().account.address)
		await redeemCompleteSet(fixture.other(), pool.questionLedger, balances[0])
		expect(await fixture.owner().readContract({ ...capital(), functionName: 'demandRawCollateral' })).toBe(0n)
		expect((await question()).feePrincipalCash).toBe(0n)
		expect(await fixture.owner().readContract({ abi: poolArtifact.abi, address: pool.questionLedger, functionName: 'shareTokenSupplyAttoShares' })).toBe(0n)
		const streams = await fixture.owner().readContract({ ...capital(), functionName: 'feeStreams' })
		expect(await fixture.owner().readContract({ abi: streamArtifact.abi, address: streams, functionName: 'outstandingRawCollateral', args: [0] })).toBeGreaterThan(0n)
	})
})

describe('Statoblast: security pool holding fee backing floor', () => {
	// The highest floor pool creation accepts: a 10% annual fee keeps seven days in reserve for the resolution fee
	// and leaves just over one day for the holding fee.
	const minimumOutcomeRate = unit - (unit * 8n) / 3_650n - 2n
	const fixture = useSecurityPoolFixture({ minimumOutcomeRate })
	test('capital checkpoints stop fees at the floor and close purchases while preserving redemption', async () => {
		await fixture.prepare()
		// The budget above this floor and the reserve lasts just over a day, and stream ends round down to the collateral state's
		// one-day granularity. Buying half an hour before a boundary ends the stream there with less than a day of budget
		// left, so a purchase just after the boundary cannot start another stream.
		const settlement = await fixture.owner().readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
		const claimLedger = await fixture.owner().readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'claimLedger' })
		const granularity = await fixture.owner().readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'feeEndGranularity' })
		const boundary = ((await fixture.base.mockWindow.getTime()) / granularity + 1n) * granularity + granularity
		await fixture.base.mockWindow.setTime(boundary - 2_500n)
		await fixture.refreshPrice()
		await fixture.base.mockWindow.setTime(boundary - 1_800n)
		await fixture.mint(100n * unit)
		const capital = { abi: capitalArtifact.abi, address: fixture.underwriterLedger }
		const checkpoint = () => writeContractAndWait(fixture.owner(), () => fixture.owner().writeContract({ ...capital, functionName: 'checkpoint' }))
		const demand = () => fixture.owner().readContract({ ...capital, functionName: 'demandRawCollateral' })
		await fixture.base.mockWindow.advanceTime(1_900n)
		await checkpoint()
		const remaining = await demand()
		expect(remaining).toBeGreaterThanOrEqual(100n * minimumOutcomeRate)
		expect(remaining).toBeLessThan(100n * unit)
		await fixture.base.mockWindow.advanceTime(100n)
		await checkpoint()
		expect(await demand()).toBe(remaining)
		await expect(fixture.mint(unit)).rejects.toThrow('Holding fee budget exhausted')
		expect(await demand()).toBe(remaining)
		const pool = fixture.poolFor(fixture.base.questionId)
		const ownShares = await balanceOfShares(fixture.other(), pool.shareToken, fixture.base.genesisUniverse, fixture.other().account.address)
		await redeemCompleteSet(fixture.other(), pool.questionLedger, ownShares[0])
		expect(await demand()).toBe(0n)
	})
})

describe('Statoblast: low-rate residual exits', () => {
	// A full backing floor leaves no holding-fee budget, including for the final share.
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n, minimumOutcomeRate: unit })
	test('a zero-fee pool allows purchases and final residual redemption at the full backing floor', async () => {
		await fixture.prepare()
		await fixture.mint(unit)
		const buyer = fixture.other()
		const pool = fixture.poolFor(fixture.base.questionId)
		const [shares] = await balanceOfShares(buyer, pool.shareToken, fixture.base.genesisUniverse, buyer.account.address)
		await redeemCompleteSet(buyer, pool.questionLedger, shares - 1n)
		const settlement = await buyer.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
		const claimLedger = await buyer.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'claimLedger' })
		const collateralStateId = await buyer.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'collateralStateIds', args: [fixture.base.genesisUniverse] })
		const [residual] = await buyer.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'question', args: [collateralStateId, fixture.base.questionId] })
		expect(residual.outcomeSupplyAttoShares).toBe(1n)
		expect(residual.scaledFeeCashPerSecond).toBe(0n)
		expect(await buyer.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'scaledAvailableFeeBudget', args: [collateralStateId, fixture.base.questionId] })).toBe(0n)
		await redeemCompleteSet(buyer, pool.questionLedger, 1n)
		const [closed] = await buyer.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'question', args: [collateralStateId, fixture.base.questionId] })
		expect(closed.outcomeSupplyAttoShares).toBe(0n)
		expect((await buyer.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'totals', args: [collateralStateId] })).slice(0, 2)).toEqual([0n, 0n])
	})
})
