import { describe, expect, test } from 'bun:test'
import { encodeFunctionData, parseAbi } from '@zoltar/core-shared/evm/ethereum'
import { loadSecurityPoolCapitalSnapshot, securityPoolTakeoverSource } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { getQuestionId } from '@zoltar/zoltar-shared/questions/questionId'
import {
	statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact,
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact,
	ReputationToken_ReputationToken as tokenArtifact,
} from '../../types/contractArtifact'
import { settlementOf } from '../../testSupport/securityPoolModules'
import { writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { DAY, MAX_UINT256 } from '../../testSupport/simulator/utils/constants'
import { openOracleSettle, withdrawSettledReportFunding, wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { getRepTokenAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { createQuestion, makeQuestion } from '../../testSupport/simulator/utils/contracts/zoltarQuestionData'
import { approveToken } from '../../testSupport/simulator/utils/utilities'
import { createE2E, YES } from '../auditE2EHarness'
import { prepareSecurityPoolCollateralRepairAuction } from './securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'

const requestAbi = parseAbi(['function requestSecurityPoolPriceWithOperations(uint256 price,uint256 weth,uint256 bounty,(uint32 gasLimit,uint256 minimumPrice,uint256 maximumPrice,uint48 deadline,(uint32 gasLimit,bytes data)[] operations) batch) payable returns(uint256)'])
const removedDonationAbi = parseAbi(['function topUp(uint248 universeId,uint256 maximumCash) returns (uint256)'])

// Spare commitment is total commitment minus demand. Accepting a price fixes how much of it takeovers may use to
// remove unbacked commitment without a reward, so a question that is already final must not shrink it.
describe('Statoblast: takeover demand excludes matured claims', () => {
	const fixture = useSecurityPoolFixture()
	const e2e = createE2E(fixture)
	const capitalAt = (address: `0x${string}`) => ({ abi: capitalArtifact.abi, address })
	const principalOf = async (capital: ReturnType<typeof capitalAt>, who: WriteClient) => {
		const account = await who.readContract({ ...capital, functionName: 'ownerAccount', args: [who.account.address] })
		const index = await who.readContract({ ...capital, functionName: 'commitmentIndex' })
		const position = await who.readContract({ abi: indexArtifact.abi, address: index, functionName: 'accountOf', args: [account.positionId] })
		return { positionId: account.positionId, rep: account.freeAttoRep + position.rep + position.releasedRep, commitment: position.commitment }
	}
	const bounds = (epoch: bigint) => ({ maximumOwnerPrincipal: MAX_UINT256, maximumOwnerCommitment: MAX_UINT256, expectedTargetHealthFactorBps: 10_000n, expectedAcceptedPriceEpoch: epoch, expectedSourceBatch: 0n })

	for (const { price, secondCash, laterCash, maturedQuestions } of [
		{ price: (16n * unit) / 10n, secondCash: 90n * unit, laterCash: 0n, maturedQuestions: 1 },
		{ price: (12n * unit) / 10n, secondCash: 99n * unit, laterCash: 18n * unit, maturedQuestions: 2 },
	])
		test(`#2078 ${maturedQuestions} resolved question(s) cannot cost a provider its pledge at price ${price}`, async () => {
			const universe = fixture.base.genesisUniverse
			const [admin, victim, keeper, reporter] = [fixture.owner(), fixture.other(), e2e.account(2), e2e.account(3)]
			const resolved = [fixture.base.questionId]
			if (maturedQuestions === 2) {
				const data = makeQuestion('Second resolved question', fixture.base.questionData.endTime)
				const questionId = getQuestionId(data, fixture.base.outcomes)
				await createQuestion(admin, data, fixture.base.outcomes)
				await fixture.register(questionId)
				resolved.push(questionId)
			}
			for (const to of [victim, keeper]) await writeContractAndWait(admin, () => admin.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(universe), functionName: 'transfer', args: [to.account.address, 1_000n * unit] }))
			await fixture.prepare(2_000n * unit, 100n * unit)
			const capital = capitalAt(fixture.underwriterLedger)
			const pledged = await admin.readContract({ ...capital, functionName: 'requiredRep', args: [100n * unit, 10_000n] })
			await fixture.deposit(pledged, victim)
			await fixture.authorize(100n * unit, victim)
			await fixture.deposit(1_000n * unit, keeper)
			for (const questionId of resolved) await fixture.mint((100n * unit) / BigInt(resolved.length), questionId)
			await fixture.mint(secondCash, fixture.secondQuestionId)
			// Holding fees shrink demand, then later buyers use that capacity again.
			await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime - 10n * DAY)
			await fixture.refreshPrice(fixture.secondQuestionId)
			await writeContractAndWait(admin, () => admin.writeContract({ ...capital, functionName: 'checkpoint', args: [] }))
			if (laterCash !== 0n) await fixture.mint(laterCash, fixture.secondQuestionId)
			await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime + 10n)
			for (const questionId of resolved) await e2e.deposit(reporter, await e2e.poolOf(questionId, universe), YES, 10n * unit)
			await fixture.base.mockWindow.advanceTime(60n * DAY)
			const beforeReport = await loadSecurityPoolCapitalSnapshot({ client: victim, securityPool: fixture.securityPool, owner: victim.account.address })
			expect(beforeReport.maturedDemandRawCollateral).toBeGreaterThan(0n)
			await fixture.refreshPrice(fixture.secondQuestionId, price)
			await fixture.base.mockWindow.advanceTime(3_601n)
			await fixture.refreshPrice(fixture.secondQuestionId, price)

			const services = await settlementOf(admin, fixture.securityPool)
			const redemption = (questionId: bigint) => admin.readContract({ ...services, functionName: 'previewRedemptionNow', args: [fixture.poolFor(questionId).questionLedger, unit] })
			const payouts = await Promise.all(resolved.map(redemption))
			const before = await principalOf(capital, victim)
			// Accepting the price reserved every final claim, and the UI and the bots quote the same free removal.
			const snapshot = await loadSecurityPoolCapitalSnapshot({ client: victim, securityPool: fixture.securityPool, owner: victim.account.address })
			const [target] = snapshot.positions
			if (target === undefined) throw new Error('Missing takeover target')
			const quoted = securityPoolTakeoverSource(snapshot, target)
			expect(quoted).toMatchObject({ healthy: true, maximumTakeoverReward: 0n })
			expect(snapshot.maturedDemandRawCollateral).toBe(0n)
			const epoch = await admin.readContract({ ...capital, functionName: 'acceptedPriceEpoch' })
			const hash = await writeContractAndWait(keeper, () => keeper.writeContract({ ...capital, functionName: 'takeOverWithBounds', args: [before.positionId, before.commitment, 0n, 1_000n * unit, bounds(epoch)] }))
			if (process.env['COMMITMENT_REPORT_GAS'] === '1') console.log({ maturedQuestions, takeoverGas: (await keeper.getTransactionReceipt({ hash })).gasUsed })

			const after = await principalOf(capital, victim)
			expect(after.rep).toBe(pledged)
			expect(after.commitment).toBe(quoted.commitment)
			expect(after.commitment).toBeGreaterThan(0n)
			expect(after.commitment).toBeLessThan(before.commitment)
			expect((await principalOf(capital, keeper)).rep).toBe(1_000n * unit)
			const demand = () => admin.readContract({ ...capital, functionName: 'demandRawCollateral' })
			const [liveCash] = await e2e.collateralStateTotals(universe)
			expect(await demand()).toBe(liveCash)
			expect(liveCash).toBeGreaterThan(0n)
			// Accepting the price reserved the winners in full, and finalizing afterwards changes nothing.
			expect(await Promise.all(resolved.map(redemption))).toEqual(payouts)
			for (const questionId of resolved) {
				const reserve = (await e2e.collateralStateQuestion(universe, questionId))[1]
				expect(reserve).not.toBe(0n)
				await writeContractAndWait(reporter, () => reporter.writeContract({ ...services, functionName: 'finalizeQuestion', args: [universe, questionId] }))
				expect((await e2e.collateralStateQuestion(universe, questionId))[1]).toBe(reserve)
			}
			expect(await demand()).toBe((await e2e.collateralStateTotals(universe))[0])
		})

	// The fork question is final from activation, so its inherited claims are the matured demand.
	for (const funded of [true, false])
		for (const path of ['position', 'auction bid', 'reported position', 'reported auction bid'] as const)
			test(`#2078 a ${path} takeover in ${funded ? 'a funded' : 'an underfunded'} child removes commitment for free because acceptance reserved the fork question`, async () => {
				const context = await prepareSecurityPoolCollateralRepairAuction(fixture)
				const { owner, other } = context
				await context.report()
				await context.open()
				const winner = await context.bid(other, 3n, (35n * unit) / 10n)
				if (funded) await context.bid(owner, 2n, (35n * unit) / 10n)
				await context.closingQuote()
				await context.finalize()
				const capital = capitalAt(context.capital)
				const settlement = await settlementOf(owner, fixture.securityPool)
				const ledger = await e2e.claimLedger()
				const payout = async (universe = context.child) => (await owner.readContract({ ...ledger, functionName: 'redemptionValueAtCheckpoint', args: [await e2e.collateralStateId(universe), fixture.base.questionId, 10n * unit] }))[0]
				const payoutBefore = await payout()
				if (funded) expect(payoutBefore).toBe(await payout(context.source))
				else expect(payoutBefore).toBeLessThan(await payout(context.source))
				await writeContractAndWait(owner, () => owner.writeContract({ ...capital, functionName: 'setCommitment', args: [5n * unit] }))
				// The winner's REP still backs more than the minimum commitment at this price.
				const price = 4n * unit
				await withdrawSettledReportFunding(owner, await context.report(price))
				await context.mock.advanceTime(3_601n)
				const reported = path.startsWith('reported')
				const byBid = path.endsWith('auction bid')
				if (!byBid) await writeContractAndWait(other, () => other.writeContract({ ...capital, functionName: 'claimRepairAuctionBids', args: [[winner.id]] }))
				const { positionId } = await owner.readContract({ ...capital, functionName: 'ownerAccount', args: [other.account.address] })
				const pledged = 3n * (await owner.readContract({ ...capital, functionName: 'unclaimedAuctionPosition' }))[3]

				const keeper = e2e.account(2)
				await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: context.token, functionName: 'transfer', args: [keeper.account.address, 150n * unit] }))
				await approveToken(keeper, context.token, context.capital)
				await writeContractAndWait(keeper, () => keeper.writeContract({ ...capital, functionName: 'deposit', args: [60n * unit] }))
				const epoch = reported ? 0n : await owner.readContract({ ...capital, functionName: 'acceptedPriceEpoch' })
				const data = byBid
					? encodeFunctionData({ abi: capitalArtifact.abi, functionName: 'takeOverRepairAuctionBid', args: [winner.id, 3n * unit, 0n, MAX_UINT256, bounds(epoch)] })
					: encodeFunctionData({ abi: capitalArtifact.abi, functionName: 'takeOverWithBounds', args: [positionId, 3n * unit, 0n, MAX_UINT256, bounds(epoch)] })
				if (reported) {
					const feed = { abi: feedArtifact.abi, address: context.feed }
					await approveToken(keeper, context.token, context.feed)
					await wrapWeth(keeper, 10n * unit)
					await approveToken(keeper, await keeper.readContract({ ...feed, functionName: 'weth' }), context.feed)
					const bounty = 3n * (await keeper.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' }))
					const deadline = (await keeper.getBlock()).timestamp + 1_000n
					await writeContractAndWait(keeper, () =>
						keeper.writeContract({ abi: requestAbi, address: context.feed, functionName: 'requestSecurityPoolPriceWithOperations', args: [price, 10n * unit, bounty, { gasLimit: 3_100_000n, minimumPrice: price, maximumPrice: price, deadline, operations: [{ gasLimit: 3_000_000n, data }] }], value: bounty }),
					)
					const reportId = await keeper.readContract({ ...feed, functionName: 'pendingReportId' })
					await context.mock.advanceTime(481n)
					await openOracleSettle(other, reportId)
				} else await writeContractAndWait(keeper, () => keeper.sendTransaction({ to: context.capital, data }))

				const source = await principalOf(capital, other)
				expect(source.rep).toBe(pledged)
				expect(source.commitment).toBeGreaterThan(0n)
				expect(source.commitment).toBeLessThan(3n * unit)
				expect(await principalOf(capital, keeper)).toEqual({ positionId: 0n, rep: 60n * unit, commitment: 0n })
				expect(await owner.readContract({ ...capital, functionName: 'demandRawCollateral' })).toBe(0n)
				// Reserving the inherited claims keeps their proportional value, whole or impaired.
				expect(await payout()).toBe(payoutBefore)
				const { pool } = await e2e.materialize(fixture.poolFor(fixture.base.questionId).questionLedger, context.child)
				await e2e.migrateShares(other, context.source, YES, [YES])
				expect((await e2e.redeemShares(other, pool)).cash).toBe(payoutBefore)
				expect(settlement.address).toBe(await e2e.settlement())
			})

	// A price accepted while the branch prepares becomes the child's first observation at activation.
	for (const funded of [true, false])
		test(`#2078 ${funded ? 'a funded' : 'an underfunded'} child activated at an adverse price does not count the fork question as demand`, async () => {
			const context = await prepareSecurityPoolCollateralRepairAuction(fixture, 180n * unit)
			const { owner, other } = context
			const capital = capitalAt(context.capital)
			const price = 4n * unit
			await context.report(price)
			await context.open()
			if (funded) {
				const auction = { abi: auctionArtifact.abi, address: context.auction }
				const [shortfall, lot] = await Promise.all([owner.readContract({ ...auction, functionName: 'shortfallRawCollateral' }), owner.readContract({ ...auction, functionName: 'lotRawCollateral' })])
				await context.bid(other, (shortfall + lot - 1n) / lot, 11n * unit)
			}
			await context.closingQuote(price)
			await context.finalize()

			const ledger = await e2e.claimLedger()
			const payout = async (universe: bigint) => (await owner.readContract({ ...ledger, functionName: 'redemptionValueAtCheckpoint', args: [await e2e.collateralStateId(universe), fixture.base.questionId, 10n * unit] }))[0]
			const [childPayout, sourcePayout] = [await payout(context.child), await payout(context.source)]
			if (funded) expect(childPayout).toBe(sourcePayout)
			else expect(childPayout).toBeLessThan(sourcePayout)
			const before = await principalOf(capital, owner)
			const [, totalCommitment] = await owner.readContract({ ...capital, functionName: 'totals' })
			const [, , freeAllowance] = await owner.readContract({ abi: indexArtifact.abi, address: context.index, functionName: 'liquidationTerms', args: [before.positionId] })
			// Every claim is on the fork question, so nothing uses the commitment.
			expect(freeAllowance).toBe(totalCommitment)
			expect(await owner.readContract({ ...capital, functionName: 'demandRawCollateral' })).toBe(0n)
			const { pool } = await e2e.materialize(fixture.poolFor(fixture.base.questionId).questionLedger, context.child)
			await context.mock.advanceTime(3_601n)
			const keeper = e2e.account(2)
			const epoch = await owner.readContract({ ...capital, functionName: 'acceptedPriceEpoch' })
			await writeContractAndWait(keeper, () => keeper.writeContract({ ...capital, functionName: 'takeOverWithBounds', args: [before.positionId, before.commitment, 0n, 0n, bounds(epoch)] }))
			const after = await principalOf(capital, owner)
			expect(after.rep).toBe(before.rep)
			expect(after.commitment).toBeGreaterThan(0n)
			expect(after.commitment).toBeLessThan(before.commitment)
			await e2e.migrateShares(other, context.source, YES, [YES])
			expect((await e2e.redeemShares(other, pool)).cash).toBeGreaterThan(0n)
		})

	// Acceptance cannot reserve a claim that is not final yet, so the takeover has to.
	for (const path of ['position', 'auction bid'] as const)
		test(`#2078 a ${path} takeover reserves claims that became final after the adverse price`, async () => {
			const context = await prepareSecurityPoolCollateralRepairAuction(fixture, 10n * unit, fixture.secondQuestionId)
			const { owner, other, child, mock } = context
			await withdrawSettledReportFunding(owner, await context.report())
			await context.open()
			const winner = await context.bid(other, 5n, (35n * unit) / 10n)
			await context.closingQuote()
			await context.finalize()
			const capital = capitalAt(context.capital)
			const keeper = e2e.account(2)
			await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: context.token, functionName: 'transfer', args: [keeper.account.address, 60n * unit] }))
			await approveToken(keeper, context.token, context.capital)
			await writeContractAndWait(keeper, () => keeper.writeContract({ ...capital, functionName: 'deposit', args: [60n * unit] }))
			const { pool } = await e2e.materialize(fixture.poolFor(fixture.secondQuestionId).questionLedger, child)
			await mock.setTime(fixture.secondEndTime + 10n * DAY)
			await e2e.deposit(owner, pool, YES, 10n * unit)
			const price = 4n * unit
			await context.report(price)
			const matured = async () => (await loadSecurityPoolCapitalSnapshot({ client: owner, securityPool: fixture.securityPool, owner: owner.account.address, universeId: child })).maturedDemandRawCollateral
			const demand = () => owner.readContract({ ...capital, functionName: 'demandRawCollateral' })
			expect(await matured()).toBe(0n)
			await mock.advanceTime(60n * DAY)
			expect(await matured()).toBeGreaterThan(0n)
			expect(await demand()).toBeGreaterThan(0n)

			if (path === 'position') await writeContractAndWait(other, () => other.writeContract({ ...capital, functionName: 'claimRepairAuctionBids', args: [[winner.id]] }))
			const { positionId } = await owner.readContract({ ...capital, functionName: 'ownerAccount', args: [other.account.address] })
			const epoch = await owner.readContract({ ...capital, functionName: 'acceptedPriceEpoch' })
			const args = [3n * unit, 0n, MAX_UINT256, bounds(epoch)] as const
			expect(await demand()).toBeGreaterThan(0n)
			await writeContractAndWait(keeper, () => (path === 'position' ? keeper.writeContract({ ...capital, functionName: 'takeOverWithBounds', args: [positionId, ...args] }) : keeper.writeContract({ ...capital, functionName: 'takeOverRepairAuctionBid', args: [winner.id, ...args] })))
			expect(await demand()).toBe(0n)
			expect(await matured()).toBe(0n)
			expect((await e2e.collateralStateTotals(child))[0]).toBe(0n)
			expect((await e2e.collateralStateQuestionClaim(child, fixture.secondQuestionId))[1]).toBeGreaterThan(0n)
		})

	test('#2073 nobody can raise the demand of an underfunded child by sending it collateral', async () => {
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture, 10n * unit, fixture.secondQuestionId)
		const { owner, other } = context
		await context.report()
		await context.open()
		await context.closingQuote()
		await context.finalize()
		const capital = capitalAt(context.capital)
		const settlement = await settlementOf(owner, fixture.securityPool)
		const ledger = await e2e.claimLedger()
		const stateId = await e2e.collateralStateId(context.child)
		await writeContractAndWait(owner, () => owner.writeContract({ ...capital, functionName: 'checkpoint', args: [] }))
		const state = async () => ({
			demand: await owner.readContract({ ...capital, functionName: 'demandRawCollateral' }),
			cash: (await e2e.collateralStateTotals(context.child))[0],
			funded: await owner.readContract({ ...ledger, functionName: 'isCashFunded', args: [stateId] }),
			mintCapacity: await owner.readContract({ ...settlement, functionName: 'availableMintCapacity', args: [context.child] }),
			payout: await owner.readContract({ ...ledger, functionName: 'redemptionValueAtCheckpoint', args: [stateId, fixture.secondQuestionId, 10n * unit] }),
		})
		const before = await state()
		expect(before.funded).toBe(false)
		expect(before.demand).toBe(before.cash)
		const collateral = await e2e.collateral()
		await approveToken(other, collateral, settlement.address)
		await expect(writeContractAndWait(other, () => other.writeContract({ abi: removedDonationAbi, address: settlement.address, functionName: 'topUp', args: [context.child, 10n * unit] }))).rejects.toThrow()
		for (const recipient of [settlement.address, context.capital, ledger.address]) await writeContractAndWait(other, () => other.writeContract({ abi: tokenArtifact.abi, address: collateral, functionName: 'transfer', args: [recipient, 10n * unit] }))
		await writeContractAndWait(owner, () => owner.writeContract({ ...capital, functionName: 'checkpoint', args: [] }))
		await writeContractAndWait(owner, () => owner.writeContract({ ...settlement, functionName: 'finalizeQuestion', args: [context.child, fixture.secondQuestionId] }))
		expect(await state()).toEqual(before)
	})
})
