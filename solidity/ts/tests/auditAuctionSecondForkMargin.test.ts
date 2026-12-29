import { describe, expect, test } from 'bun:test'
import { getShareId } from '@zoltar/statoblast-shared/statoblast/shareToken'
import { ReputationToken_ReputationToken as tokenArtifact, statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as ledgerArtifact, statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact } from '../types/contractArtifact'
import { writeContractAndWait, type WriteClient } from '../testSupport/simulator/utils/clients'
import { DAY, MAX_UINT256 } from '../testSupport/simulator/utils/constants'
import { wrapWeth } from '../testSupport/simulator/utils/contracts/statoblast'
import { getRepTokenAddress } from '../testSupport/simulator/utils/contracts/zoltar'
import { approveToken } from '../testSupport/simulator/utils/utilities'
import { readOwnerCollateral } from '../testSupport/capitalLens'
import { BRANCH_GAS, createE2E, NO, YES } from './auditE2EHarness'
import { unit, useSecurityPoolFixture } from './statoblast/securityPoolFixture'

type Case = { name: string; absent?: bigint; ask: 'most' | 'least'; fallBps: bigint; buysBack: boolean; net: number; holdersPaid: number }
const inEth = (value: bigint) => Number(value / 10n ** 12n) / 1e6

/**
 * Issue #2125, one fork later. The buyer wins every lot of the first repair auction, so its commitment is backed by the
 * REP that auction gave it, and holds every No share of a second question. It chooses No when that question forks the
 * repaired branch. `net` is its wealth change in the second fork, with REP at the price after the fall.
 *
 * This is why a bid cannot ask for less than the previous owners pledged. Without that limit a lone buyer backs its lots
 * with as little REP as it likes, and a branch that forks before its first liquidation freezes that backing.
 */
const suite = (multiplierBps: bigint, cases: readonly Case[]) =>
	describe(`the winner of a repair auction chooses falsely in the next fork, at ${Number(multiplierBps) / 10_000}x`, () => {
		const fixture = useSecurityPoolFixture({ annualFeeBps: 0n }, multiplierBps)
		const e2e = createE2E(fixture)
		test.each(cases)('$name', async ({ absent = 0n, ask, fallBps, buysBack, net: expectedNet, holdersPaid }) => {
			const genesis = fixture.base.genesisUniverse
			const q2 = fixture.secondQuestionId
			const [owner, holder] = [fixture.owner(), fixture.other()]
			const [other, buyer, forker] = [e2e.account(2), e2e.account(4), e2e.account(6)]
			const sleeper = e2e.account(5)
			await wrapWeth(buyer, 5_000n * unit)
			await fixture.refreshPrice(fixture.base.questionId, unit, fixture.securityPool, 400n * unit)
			const requiredRep = (commitment: bigint) => owner.readContract({ abi: ledgerArtifact.abi, address: fixture.underwriterLedger, functionName: 'requiredRep', args: [commitment, 10_000n] })
			for (const [provider, commitment] of [
				[owner, 700n - absent],
				[other, 300n],
				[sleeper, absent],
			] as const) {
				if (commitment === 0n) continue
				const pledge = await requiredRep(commitment * unit)
				if (provider !== owner) await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(genesis), functionName: 'transfer', args: [provider.account.address, pledge] }))
				await fixture.deposit(pledge, provider)
				await fixture.authorize(commitment * unit, provider)
			}
			await fixture.mint(799n * unit, q2)
			const coordinator = await e2e.coordinator()
			const buyAll = async (parent: bigint, forkTime: bigint, client: WriteClient | undefined, wanted: Case['ask']) => {
				const child = await e2e.startBranch(parent, YES)
				const address = await owner.readContract({ ...coordinator, functionName: 'repairAuctions', args: [child] })
				const auction = { abi: auctionArtifact.abi, address }
				if (client !== undefined) {
					const read = (functionName: 'targetLots' | 'minimumBidAttoRepPerLot' | 'maximumBidAttoRepPerLot') => owner.readContract({ ...auction, functionName })
					await approveToken(client, await owner.readContract({ ...auction, functionName: 'collateralToken' }), address)
					const lots = await read('targetLots')
					const price = await read(wanted === 'most' ? 'maximumBidAttoRepPerLot' : 'minimumBidAttoRepPerLot')
					await writeContractAndWait(client, () => client.writeContract({ ...auction, functionName: 'submitBid', args: [lots, price, MAX_UINT256, MAX_UINT256] }))
				}
				await fixture.base.mockWindow.setTime(forkTime + 63n * DAY)
				await e2e.activateBranch(parent, YES)
				const ledger = await e2e.capital(child)
				if (client !== undefined) await writeContractAndWait(client, () => client.writeContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'claimRepairAuctionBids', args: [[1n]], gas: BRANCH_GAS }))
				return { child, ledger }
			}

			await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime + 1n)
			const firstFork = await e2e.forkOn(forker, genesis, fixture.base.questionId)
			await e2e.choose(owner, genesis, YES)
			if (absent !== 0n) await e2e.choose(sleeper, genesis, YES)
			await e2e.choose(other, genesis, NO)
			const first = await buyAll(genesis, firstFork, buyer, ask)
			await e2e.migrateWalletRep(forker, genesis, 700_000n * unit, [YES])
			await e2e.materialize(fixture.poolFor(q2).questionLedger, first.child)
			for (const outcome of [YES, NO]) await e2e.migrateShares(holder, genesis, outcome, [YES], q2)
			const falseShares = await e2e.shareBalance(holder.account.address, first.child, NO, q2)
			await writeContractAndWait(holder, () => holder.writeContract({ ...e2e.shares(q2), functionName: 'safeTransferFrom', args: [holder.account.address, buyer.account.address, getShareId(first.child, NO), falseShares, '0x'] }))
			const pledged = (await readOwnerCollateral(owner, first.ledger, buyer.account.address)).principal
			const cashBefore = await e2e.cash(buyer.account.address)

			await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime + 365n * DAY + 1n)
			const secondFork = await e2e.forkOn(forker, first.child, q2)
			await e2e.choose(owner, first.child, YES)
			await e2e.choose(buyer, first.child, NO)
			const second = await buyAll(first.child, secondFork, buysBack ? buyer : undefined, 'most')
			const no = await e2e.startAndActivateBranch(first.child, NO)
			const pool = await e2e.poolOf(q2, first.child)
			await e2e.migrateShares(buyer, first.child, NO, [NO], q2)
			await e2e.redeemShares(buyer, (await e2e.materialize(pool, no)).pool)
			await e2e.migrateShares(holder, first.child, YES, [YES], q2)
			const paid = (await e2e.redeemShares(holder, (await e2e.materialize(pool, second.child)).pool)).cash
			const bought = (await readOwnerCollateral(owner, second.ledger, buyer.account.address)).principal
			const net = inEth((await e2e.cash(buyer.account.address)) - cashBefore) + inEth(((bought - pledged) * (10_000n - fallBps)) / 10_000n)
			expect({ net: net.toFixed(1), holdersPaid: inEth(paid).toFixed(1) }).toEqual({ net: expectedNet.toFixed(1), holdersPaid: holdersPaid.toFixed(1) })
		})
	})

suite(20_000n, [
	{ name: 'loses without a fall', ask: 'least', fallBps: 0n, buysBack: false, net: -300.8, holdersPaid: 595.2 },
	{ name: 'loses at a 50% fall', ask: 'least', fallBps: 5_000n, buysBack: false, net: -48.5, holdersPaid: 595.2 },
	{ name: 'gains nothing at a 50% fall when it alone buys the REP back', ask: 'least', fallBps: 5_000n, buysBack: true, net: 0, holdersPaid: 799 },
	{ name: 'loses more when it paid the lowest price in the first auction', ask: 'most', fallBps: 3_000n, buysBack: false, net: -238.3, holdersPaid: 595.2 },
	{ name: 'loses at a 40% fall although owners of 30% stay absent in the second fork', absent: 300n, ask: 'least', fallBps: 4_000n, buysBack: false, net: -15.1, holdersPaid: 480 },
])
suite(13_000n, [
	{ name: 'loses at a 20% fall', ask: 'least', fallBps: 2_000n, buysBack: false, net: -58.6, holdersPaid: 595.2 },
	{ name: 'gains at a 40% fall, when the pledge is worth less than the collateral', ask: 'least', fallBps: 4_000n, buysBack: false, net: 7, holdersPaid: 595.2 },
])
suite(30_000n, [{ name: 'loses at a 40% fall although owners of 30% stay absent in the second fork', absent: 300n, ask: 'least', fallBps: 4_000n, buysBack: false, net: -154.8, holdersPaid: 499.6 }])
