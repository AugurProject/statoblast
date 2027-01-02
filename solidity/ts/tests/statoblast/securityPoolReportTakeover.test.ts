import { readOwnerCollateral, readRepairAuctionPositions } from '../../testSupport/capitalLens'
import { describe, expect, test } from 'bun:test'
import { ceilDiv } from '@zoltar/core-shared/math/bigint'
import { getOpenOracleGameTuple, getOpenOracleHelperTuple } from '@zoltar/open-oracle-shared/openOracle/openOracle'
import { getInfraContractAddresses } from '../../testSupport/simulator/utils/contracts/deployStatoblast'
import { statoblast_openOracle_OpenOracle_OpenOracle as oracleArtifact } from '../../types/contractArtifact'
import { zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as commitmentArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
} from '../../types/contractArtifact'
import { MAX_UINT256, TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { ReputationToken_ReputationToken as tokenArtifact } from '../../types/contractArtifact'
import { createWriteClient, writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { approveToken } from '../../testSupport/simulator/utils/utilities'
import { loadOpenOracleEventState, openOracleSettle, withdrawSettledReportFunding, wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { prepareSecurityPoolCollateralRepairAuction } from './securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'
import { reportTakeover, reportTakeovers } from '../../testSupport/simulator/utils/contracts/takeover'
import { readLedgerPrice } from '../../testSupport/ledgerPrices'

function attachedTakeover({
	positionId,
	commitment,
	minimumPrice,
	maximumPrice,
	deadline,
	minimumTakeoverReward,
	...limits
}: {
	positionId: bigint
	commitment: bigint
	minimumTakeoverReward: bigint
	maximumOwnAttoRep: bigint
	maximumOwnerPrincipal: bigint
	maximumOwnerCommitment: bigint
	minimumHealthBps: bigint
	minimumPrice: bigint
	maximumPrice: bigint
	deadline: bigint
}) {
	return reportTakeovers({ positionId, commitment, minimumPrice, maximumPrice, deadline }, { minimumReward: minimumTakeoverReward, ...limits })
}

describe('Statoblast: report sponsor takeover priority', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	const capital = () => ({ abi: capitalArtifact.abi, address: fixture.underwriterLedger })
	const prepare = async (alreadyDistressed = true) => {
		await fixture.prepare(400n * unit, 100n * unit)
		await fixture.mint(100n * unit)
		if (alreadyDistressed) await fixture.refreshPrice(fixture.base.questionId, 4n * unit)
		await fixture.base.mockWindow.advanceTime(7201n)
		const sponsor = fixture.other()
		await fixture.deposit(3_000n * unit, sponsor)
		const owner = await sponsor.readContract({ ...capital(), functionName: 'ownerAccount', args: [fixture.owner().account.address] })
		const address = await sponsor.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'priceFeed', args: [fixture.base.genesisUniverse] })
		const feed = { abi: feedArtifact.abi, address }
		const weth = await sponsor.readContract({ ...feed, functionName: 'weth' })
		const rep = await sponsor.readContract({ ...feed, functionName: 'reputationToken' })
		await wrapWeth(sponsor, 10n * unit)
		await approveToken(sponsor, weth, address)
		await approveToken(sponsor, rep, address)
		const timestamp = (await sponsor.getBlock()).timestamp
		return {
			sponsor,
			feed,
			intent: {
				positionId: owner.positionId,
				commitment: 100n * unit,
				minimumTakeoverReward: 0n,
				maximumOwnAttoRep: 3_000n * unit,
				maximumOwnerPrincipal: 4_000n * unit,
				maximumOwnerCommitment: 100n * unit,
				minimumHealthBps: 10_000n,
				minimumPrice: 4n * unit,
				maximumPrice: 4n * unit,
				deadline: timestamp + 1000n,
			},
		}
	}
	test('the commitment index derives the same price limits as the feed and the ledger', async () => {
		const { sponsor, feed, intent } = await prepare()
		const index = await sponsor.readContract({ ...capital(), functionName: 'commitmentIndex' })
		const [liquidation, conservative] = await sponsor.readContract({ abi: commitmentArtifact.abi, address: index, functionName: 'liquidationTerms', args: [intent.positionId] })
		expect(liquidation).toBeLessThan(4n * unit)
		expect(conservative).toBeGreaterThan(4n * unit)
		expect(await sponsor.readContract({ ...feed, functionName: 'liquidationPrice' })).toBe(liquidation)
		expect(await sponsor.readContract({ ...feed, functionName: 'conservativePrice' })).toBe(conservative)
		expect(await readLedgerPrice(sponsor, capital().address, 'liquidation')).toBe(liquidation)
		expect(await readLedgerPrice(sponsor, capital().address, 'conservative')).toBe(conservative)
	})
	test('a competing settler executes the funded sponsor takeover before they can take it', async () => {
		const { sponsor, feed, intent } = await prepare()
		const bounty = 3n * (await sponsor.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' }))
		await writeContractAndWait(sponsor, () => sponsor.writeContract({ ...feed, functionName: 'requestSecurityPoolPriceWithTakeovers', args: [4n * unit, 10n * unit, bounty, MAX_UINT256, attachedTakeover(intent)], value: bounty }))
		const report = await sponsor.readContract({ ...feed, functionName: 'pendingReportId' })
		await fixture.base.mockWindow.advanceTime(481n)
		await openOracleSettle(fixture.owner(), report)
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(1n)
		const receiver = await readOwnerCollateral(sponsor, capital().address, sponsor.account.address)
		expect(receiver.commitment).toBeGreaterThan(0n)
		expect(receiver.commitment).toBe(100n * unit)
		const source = await readOwnerCollateral(sponsor, capital().address, fixture.owner().account.address)
		expect(source.principal + receiver.principal).toBe(3400n * unit)
		expect(receiver.principal).toBe(3400n * unit)
		expect(source.commitment + receiver.commitment).toBe(100n * unit)
	})
	test.each([
		{ shortage: 'a small', severe: false, price: (22n * unit) / 10n },
		{ shortage: 'a severe', severe: true, price: 4n * unit },
	])('a takeover attached to the report that starts $shortage shortage earns the reporter fee at once', async ({ price, severe }) => {
		const { sponsor, feed, intent } = await prepare(false)
		const multiplier = await sponsor.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'statoblastSecurityMultiplierBps' })
		Object.assign(intent, { minimumPrice: price, maximumPrice: price, minimumTakeoverReward: 1n })
		const bounty = 3n * (await sponsor.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' }))
		await writeContractAndWait(sponsor, () => sponsor.writeContract({ ...feed, functionName: 'requestSecurityPoolPriceWithTakeovers', args: [price, 10n * unit, bounty, MAX_UINT256, attachedTakeover(intent)], value: bounty }))
		const report = await sponsor.readContract({ ...feed, functionName: 'pendingReportId' })
		await fixture.base.mockWindow.advanceTime(481n)
		await openOracleSettle(fixture.owner(), report)
		const receiver = await readOwnerCollateral(sponsor, capital().address, sponsor.account.address)
		const pledge = 400n * unit
		const conservativePrice = await readLedgerPrice(sponsor, capital().address, 'conservative')
		const required = ceilDiv(ceilDiv(100n * unit * conservativePrice, unit) * multiplier, 10_000n)
		const maximumReward = 2n * (required - pledge) < pledge ? 2n * (required - pledge) : pledge
		expect(maximumReward === pledge).toBe(severe)
		// The report's budget is a tenth of the smallest report it could have posted, so it binds here.
		const minimumReport = await sponsor.readContract({ ...feed, functionName: 'minimumToken1ReportRawCollateral' })
		const budget = ((minimumReport / 10n) * price) / unit
		expect(budget).toBeLessThan(maximumReward / 50n)
		expect(receiver.principal).toBe(3_000n * unit + budget)
		expect(receiver.commitment).toBeGreaterThan(0n)
	})
	test('a takeover attached to a new decline succeeds after a partial repair and a price recovery', async () => {
		const { sponsor, feed, intent } = await prepare(false)
		const { positionId } = intent
		const commitments = await sponsor.readContract({ ...capital(), functionName: 'commitmentIndex' })
		const isShort = () => sponsor.readContract({ abi: commitmentArtifact.abi, address: commitments, functionName: 'isShort', args: [positionId] })
		const healthPrice = async () => (await sponsor.readContract({ abi: commitmentArtifact.abi, address: commitments, functionName: 'accountOf', args: [positionId] })).maxHealthyPrice
		const firstHealthPrice = await healthPrice()
		await fixture.refreshPrice(fixture.base.questionId, 4n * unit)
		await fixture.deposit(200n * unit)
		expect(await isShort()).toBe(true)
		await fixture.refreshPrice(fixture.base.questionId, (firstHealthPrice + (await healthPrice())) / 2n)
		// The price alone restores the repaired vault, yet it stays above what the vault could bear before the repair.
		expect(await isShort()).toBe(false)
		expect(await readLedgerPrice(sponsor, capital().address, 'liquidation')).toBeGreaterThan(firstHealthPrice)
		await fixture.base.mockWindow.advanceTime(7201n)
		const deadline = (await sponsor.getBlock()).timestamp + 1000n
		const bounty = 3n * (await sponsor.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' }))
		const takeover = attachedTakeover({ ...intent, deadline })
		await writeContractAndWait(sponsor, () => sponsor.writeContract({ ...feed, functionName: 'requestSecurityPoolPriceWithTakeovers', args: [4n * unit, 10n * unit, bounty, MAX_UINT256, takeover], value: bounty }))
		const report = await sponsor.readContract({ ...feed, functionName: 'pendingReportId' })
		await fixture.base.mockWindow.advanceTime(481n)
		await openOracleSettle(fixture.owner(), report)
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(1n)
		expect((await readOwnerCollateral(sponsor, capital().address, sponsor.account.address)).commitment).toBeGreaterThan(0n)
		expect(await isShort()).toBe(false)
	})
	test('a dispute that corrects the price leaves the reporter fee and bounty refund with the original sponsor', async () => {
		const { sponsor, feed } = await prepare(false)
		const disputer = fixture.owner()
		const bounty = await sponsor.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' })
		await writeContractAndWait(sponsor, () => sponsor.writeContract({ ...feed, functionName: 'requestSecurityPoolPrice', args: [2n * unit, 10n * unit, bounty, MAX_UINT256], value: bounty }))
		const report = await sponsor.readContract({ ...feed, functionName: 'pendingReportId' })
		const { game, helper } = (await loadOpenOracleEventState(sponsor, report)).latest
		const oracle = { abi: oracleArtifact.abi, address: getInfraContractAddresses().openOracle }
		await wrapWeth(disputer, game.currentAmount1 * 3n)
		await approveToken(disputer, game.token1, oracle.address)
		await approveToken(disputer, game.token2, oracle.address)
		const amount1 = (game.currentAmount1 * game.multiplier) / 100n
		await fixture.base.mockWindow.advanceTime(100n)
		await writeContractAndWait(disputer, () => disputer.writeContract({ ...oracle, functionName: 'dispute', args: [report, amount1, 4n * amount1, disputer.account.address, false, false, getOpenOracleGameTuple(game), getOpenOracleHelperTuple(helper), [0n, 0n, 0n, 0n]] }))
		const disputed = (await loadOpenOracleEventState(sponsor, report)).latest
		expect(disputed.game.currentReporter).toBe(disputer.account.address)
		await fixture.base.mockWindow.advanceTime(481n)
		const ethCredit = (holder: `0x${string}`) => sponsor.readContract({ ...oracle, functionName: 'tokenHolder', args: [holder, zeroAddress] })
		const disputerCredit = await ethCredit(disputer.account.address)
		// A direct settlement pays nothing, so the whole bounty shows who is refunded.
		await openOracleSettle(disputer, report)
		expect(await sponsor.readContract({ ...feed, functionName: 'lastPrice' })).toBe(4n * unit)
		expect(await ethCredit(disputer.account.address)).toBe(disputerCredit)
		expect(await ethCredit(sponsor.account.address)).toBeGreaterThanOrEqual(bounty)
		const { positionId } = await sponsor.readContract({ ...capital(), functionName: 'ownerAccount', args: [fixture.owner().account.address] })
		const commitments = await sponsor.readContract({ ...capital(), functionName: 'commitmentIndex' })
		const terms = await sponsor.readContract({ abi: commitmentArtifact.abi, address: commitments, functionName: 'liquidationTerms', args: [positionId] })
		expect(terms.reporter).toBe(sponsor.account.address)
		expect(terms.reporterBudgetAttoRep).toBeGreaterThan(0n)
	})

	/** Health of the sponsor after the takeover that `prepare` describes: 3,400 REP behind 100 ETH of commitment. */
	const highestHealth = async (sponsor: ReturnType<typeof fixture.other>) => (3_400n * unit * 10_000n) / (await sponsor.readContract({ ...capital(), functionName: 'requiredRep', args: [100n * unit, 10_000n] }))
	test('a takeover attached to a report runs at exactly its minimum health', async () => {
		const { sponsor, feed, intent } = await prepare()
		const minimumHealthBps = await highestHealth(sponsor)
		const bounty = 3n * (await sponsor.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' }))
		await writeContractAndWait(sponsor, () => sponsor.writeContract({ ...feed, functionName: 'requestSecurityPoolPriceWithTakeovers', args: [4n * unit, 10n * unit, bounty, MAX_UINT256, attachedTakeover({ ...intent, minimumHealthBps })], value: bounty }))
		const report = await sponsor.readContract({ ...feed, functionName: 'pendingReportId' })
		await fixture.base.mockWindow.advanceTime(481n)
		await openOracleSettle(fixture.owner(), report)
		expect(await readOwnerCollateral(sponsor, capital().address, sponsor.account.address)).toMatchObject({ principal: 3_400n * unit, commitment: 100n * unit })
	})

	for (const failure of ['expiry', 'price', 'takeover reward', 'funding', 'minimum health', 'health below 100%'] as const) {
		test(`a failed ${failure} bound preserves accepted price and both owners' funds`, async () => {
			const { sponsor, feed, intent } = await prepare()
			if (failure === 'expiry') {
				const challenge = await sponsor.readContract({ ...feed, functionName: 'settlementTime' })
				intent.deadline = (await sponsor.getBlock()).timestamp + challenge + 60n
			}
			if (failure === 'price') intent.maximumPrice--
			if (failure === 'takeover reward') intent.minimumTakeoverReward = 1_000n * unit
			if (failure === 'funding') intent.maximumOwnAttoRep = 0n
			if (failure === 'minimum health') intent.minimumHealthBps = (await highestHealth(sponsor)) + 1n
			if (failure === 'health below 100%') intent.minimumHealthBps = 9_999n
			// Expiry and price must be valid at submission, then become invalid before acceptance.
			if (failure === 'price') intent.minimumPrice = 0n
			const bounty = 3n * (await sponsor.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' }))
			await writeContractAndWait(sponsor, () => sponsor.writeContract({ ...feed, functionName: 'requestSecurityPoolPriceWithTakeovers', args: [4n * unit, 10n * unit, bounty, MAX_UINT256, attachedTakeover(intent)], value: bounty }))
			const report = await sponsor.readContract({ ...feed, functionName: 'pendingReportId' })
			const before = await sponsor.readContract({ ...capital(), functionName: 'ownerAccount', args: [sponsor.account.address] })
			if (failure === 'expiry') {
				const { game } = (await loadOpenOracleEventState(sponsor, report)).latest
				expect(game.reportTimestamp + game.settlementTime).toBeLessThanOrEqual(intent.deadline)
				await fixture.base.mockWindow.setTime(intent.deadline + 1n)
			} else await fixture.base.mockWindow.advanceTime(481n)
			await openOracleSettle(fixture.owner(), report)
			expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(1n)
			expect(await sponsor.readContract({ ...capital(), functionName: 'isPriceValid' })).toBe(true)
			expect(await sponsor.readContract({ ...capital(), functionName: 'ownerAccount', args: [sponsor.account.address] })).toEqual(before)
			expect((await readOwnerCollateral(sponsor, capital().address, fixture.owner().account.address)).commitment).toBe(100n * unit)
		})
	}
	test('ordinary bounded takeovers require an exact epoch even after a sponsored report', async () => {
		const context = await prepare()
		const { sponsor, feed, intent } = context
		const bounds = {
			maximumOwnerPrincipal: intent.maximumOwnerPrincipal,
			maximumOwnerCommitment: intent.maximumOwnerCommitment,
			minimumHealthBps: intent.minimumHealthBps,
			expectedAcceptedPriceEpoch: 0n,
		}
		const args = [intent.positionId, intent.commitment, intent.minimumTakeoverReward, intent.maximumOwnAttoRep, bounds] as const
		await expect(sponsor.writeContract({ ...capital(), functionName: 'takeOverWithBounds', args })).rejects.toThrow('Takeover price epoch changed')
		const bounty = 3n * (await sponsor.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' }))
		// The report grants no lasting epoch permission. Its own takeover asks for too much reward, so the position stays open.
		const takeover = attachedTakeover({ ...intent, minimumTakeoverReward: 1_000n * unit })
		await writeContractAndWait(sponsor, () => sponsor.writeContract({ ...feed, functionName: 'requestSecurityPoolPriceWithTakeovers', args: [4n * unit, 10n * unit, bounty, MAX_UINT256, takeover], value: bounty }))
		const report = await sponsor.readContract({ ...feed, functionName: 'pendingReportId' })
		await fixture.base.mockWindow.advanceTime(481n)
		await openOracleSettle(fixture.owner(), report)
		await expect(sponsor.writeContract({ ...capital(), functionName: 'takeOverWithBounds', args })).rejects.toThrow('Takeover price epoch changed')
		const epoch = await readLedgerPrice(sponsor, capital().address, 'epoch')
		await writeContractAndWait(sponsor, () => sponsor.writeContract({ ...capital(), functionName: 'takeOverWithBounds', args: [intent.positionId, intent.commitment, intent.minimumTakeoverReward, intent.maximumOwnAttoRep, { ...bounds, expectedAcceptedPriceEpoch: epoch }] }))
		expect((await readOwnerCollateral(sponsor, capital().address, sponsor.account.address)).commitment).toBe(intent.commitment)
	})

	test('only the canonical feed can execute a sponsor intent', async () => {
		const { sponsor, intent } = await prepare()
		await expect(sponsor.writeContract({ ...capital(), functionName: 'executeReportTakeover', args: [sponsor.account.address, intent.positionId, reportTakeover(intent.positionId, intent.commitment).request] })).rejects.toThrow('Only canonical shared feed')
	})

	test.each(['claimed bid', 'failed reward bound', 'unclaimed bids'] as const)('a report can take over a claimed auction bid but never the unclaimed ones: %s', async source => {
		const failure = source === 'failed reward bound'
		// Claims on the fork question are already final in the child, so live demand needs the second question.
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture, 10n * unit, fixture.secondQuestionId)
		await context.bid(context.owner, 2n, 5n * unit)
		const winner = await context.bid(context.other, 3n, 5n * unit)
		await context.finalize()
		const ledger = { abi: capitalArtifact.abi, address: context.capital }
		// A first report at the old price lets the owner's reduction clear before the adverse report.
		await withdrawSettledReportFunding(context.owner, await context.report())
		await writeContractAndWait(context.owner, () => context.owner.writeContract({ ...ledger, functionName: 'setCommitment', args: [5n * unit] }))
		expect((await readOwnerCollateral(context.owner, ledger.address, context.owner.account.address)).commitment).toBe(5n * unit)
		const reportId = await context.report(5n * unit)
		await withdrawSettledReportFunding(context.owner, reportId)
		await context.mock.advanceTime(7201n)
		const sponsor = createWriteClient(context.mock, TEST_ADDRESSES[2])
		await writeContractAndWait(context.owner, () => context.owner.writeContract({ abi: tokenArtifact.abi, address: context.token, functionName: 'transfer', args: [sponsor.account.address, 150n * unit] }))
		await approveToken(sponsor, context.token, context.capital)
		await writeContractAndWait(sponsor, () => sponsor.writeContract({ ...ledger, functionName: 'deposit', args: [60n * unit] }))
		await approveToken(sponsor, context.token, context.feed)
		const weth = await sponsor.readContract({ abi: feedArtifact.abi, address: context.feed, functionName: 'weth' })
		await wrapWeth(sponsor, 10n * unit)
		await approveToken(sponsor, weth, context.feed)
		const timestamp = (await context.owner.getBlock()).timestamp
		const bounty = 3n * (await context.owner.readContract({ abi: feedArtifact.abi, address: context.feed, functionName: 'getRequestPriceCostAttoEth' }))
		const unclaimed = await sponsor.readContract({ ...ledger, functionName: 'unclaimedAuctionPosition' })
		// The lots are in liquidation, so the sponsor can claim them for the winner before it opens the report.
		const claimWinner = async () => {
			await writeContractAndWait(sponsor, () => sponsor.writeContract({ ...ledger, functionName: 'claimRepairAuctionBids', args: [[winner.id]] }))
			return (await sponsor.readContract({ ...ledger, functionName: 'ownerAccount', args: [context.other.account.address] })).positionId
		}
		const intent = {
			positionId: source === 'unclaimed bids' ? unclaimed.positionId : await claimWinner(),
			commitment: 3n * unit,
			minimumTakeoverReward: failure ? 10_000n * unit : 0n,
			maximumOwnAttoRep: 10_000n * unit,
			maximumOwnerPrincipal: 20_000n * unit,
			maximumOwnerCommitment: 10n * unit,
			minimumHealthBps: 10_000n,
			minimumPrice: 5n * unit,
			maximumPrice: 5n * unit,
			deadline: timestamp + 1000n,
		}
		await writeContractAndWait(sponsor, () => sponsor.writeContract({ abi: feedArtifact.abi, address: context.feed, functionName: 'requestSecurityPoolPriceWithTakeovers', args: [5n * unit, 10n * unit, bounty, MAX_UINT256, attachedTakeover(intent)], value: bounty }))
		const id = await context.owner.readContract({ abi: feedArtifact.abi, address: context.feed, functionName: 'pendingReportId' })
		await context.mock.advanceTime(481n)
		await openOracleSettle(context.other, id)
		expect(await context.owner.readContract({ abi: feedArtifact.abi, address: context.feed, functionName: 'reportOutcome', args: [id] })).toBe(1n)
		const taken = async () => (await readOwnerCollateral(context.owner, ledger.address, sponsor.account.address)).commitment
		expect((await readRepairAuctionPositions(context.owner, ledger.address, [winner.id]))[0]?.claimed).toBe(source !== 'unclaimed bids')
		expect(await taken()).toBe(source === 'claimed bid' ? 3n * unit : 0n)
		if (source !== 'unclaimed bids') return
		// Once the price is accepted, an ordinary transaction can claim the bid and take it over.
		const bounds = { maximumOwnerPrincipal: intent.maximumOwnerPrincipal, maximumOwnerCommitment: intent.maximumOwnerCommitment, minimumHealthBps: 10_000n, expectedAcceptedPriceEpoch: await readLedgerPrice(sponsor, ledger.address, 'epoch') }
		await writeContractAndWait(sponsor, () => sponsor.writeContract({ ...ledger, functionName: 'takeOverRepairAuctionBid', args: [winner.id, intent.commitment, 0n, intent.maximumOwnAttoRep, bounds] }))
		expect(await taken()).toBe(3n * unit)
	})
	test('a starved takeover callback remains recoverable with sponsor priority', async () => {
		const { sponsor, feed, intent } = await prepare()
		const bounty = 3n * (await sponsor.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' }))
		await writeContractAndWait(sponsor, () => sponsor.writeContract({ ...feed, functionName: 'requestSecurityPoolPriceWithTakeovers', args: [4n * unit, 10n * unit, bounty, MAX_UINT256, attachedTakeover(intent)], value: bounty }))
		const report = await sponsor.readContract({ ...feed, functionName: 'pendingReportId' })
		const epoch = await sponsor.readContract({ ...feed, functionName: 'acceptedEpoch' })
		const preimage = (await loadOpenOracleEventState(sponsor, report)).latest
		await fixture.base.mockWindow.advanceTime(481n)
		const attacker = fixture.owner()
		// The callback relay burns an under-funded callback's gas, so OpenOracle rejects the whole settlement (InvalidGasLimit).
		await expect(writeContractAndWait(attacker, () => attacker.writeContract({ abi: oracleArtifact.abi, address: getInfraContractAddresses().openOracle, functionName: 'settle', args: [report, getOpenOracleGameTuple(preimage.game), getOpenOracleHelperTuple(preimage.helper)], gas: 1_500_000n }))).rejects.toThrow(
			'0x98bdb2e0',
		)
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(0n)
		expect(await sponsor.readContract({ ...feed, functionName: 'acceptedEpoch' })).toBe(epoch)
		expect(await sponsor.readContract({ ...capital(), functionName: 'isPriceValid' })).toBe(false)
		// The report is still unsettled, so it cannot be recovered as failed; a funded settlement accepts it and runs the takeover.
		await expect(sponsor.writeContract({ ...feed, functionName: 'recoverReport', args: [report] })).rejects.toThrow('Report not settled')
		await openOracleSettle(attacker, report)
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(1n)
		expect(await sponsor.readContract({ ...feed, functionName: 'acceptedEpoch' })).toBe(epoch + 1n)
		const repaired = await readOwnerCollateral(sponsor, capital().address, sponsor.account.address)
		expect(repaired.commitment).toBeGreaterThan(0n)
		expect(repaired.commitment).toBe(100n * unit)
		expect(repaired.principal).toBe(3400n * unit)
		const remaining = await readOwnerCollateral(sponsor, capital().address, fixture.owner().account.address)
		expect(remaining.principal + repaired.principal).toBe(3400n * unit)
	})
})
