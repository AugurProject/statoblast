import { describe, expect, test } from 'bun:test'
import { getShareId } from '@zoltar/statoblast-shared/statoblast/shareToken'
import { ReputationToken_ReputationToken as tokenArtifact, statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as ledgerArtifact, statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact } from '../../types/contractArtifact'
import { leftoverRepOf } from '../../testSupport/leftoverRep'
import { writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { DAY, MAX_UINT256 } from '../../testSupport/simulator/utils/constants'
import { wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { getRepTokenAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { approveToken } from '../../testSupport/simulator/utils/utilities'
import { readOwnerCollateral } from '../../testSupport/capitalLens'
import { BRANCH_GAS, createE2E, NO, YES } from '../forkLifecycleHarness'
import { backedAsk } from '../statoblast/securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from '../statoblast/securityPoolFixture'

type Case = { absent: bigint; fallBps: bigint; net: number; trueChoice: number; holdersPaid: number }
const inEth = (value: bigint) => Number(value / 10n ** 12n) / 1e6

/** An ask that a bidder needs to keep 10% of the REP's value when one REP is worth one ETH. */
const MARKET_ASK = (unit * 10n) / 9n

/**
 * A known and accepted risk of the design, one fork after the repair. This is a record of its size, not a guarantee.
 *
 * Bids have no lower limit, so competition can leave a winner with only a little more REP than its lots cost. Here a buyer
 * wins every lot of the first auction at such an ask and buys every No share of a second question. REP then falls, the
 * branch forks on that question before any price report could liquidate the buyer, and it chooses No. It gives up little
 * REP and takes collateral with it. Nobody bids in the second repair auction.
 *
 * `net` is the buyer's wealth change in the second fork, with REP at the price after the fall. `trueChoice` is that change if
 * it chooses Yes instead: it keeps its REP and shares the REP of owners who chose no branch. The cost of causing the fork
 * and of buying the shares is not deducted. If a change moves a result, update
 * docs/explanation/collateral-repair-auctions.html with it.
 */
const suite = (multiplierBps: bigint, cases: readonly Case[]) =>
	describe(`known risk: a thinly backed auction winner chooses falsely in the next fork, at ${Number(multiplierBps) / 10_000}x`, () => {
		const fixture = useSecurityPoolFixture({ annualFeeBps: 0n }, multiplierBps)
		const e2e = createE2E(fixture)
		test.each(cases)('$absent absent, $fallBps bps fall after the first auction', async ({ absent, fallBps, ...expected }) => {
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
			const buyAll = async (parent: bigint, forkTime: bigint, client: WriteClient | undefined) => {
				const child = await e2e.startBranch(parent, YES)
				const address = await owner.readContract({ ...coordinator, functionName: 'repairAuctions', args: [child] })
				const auction = { abi: auctionArtifact.abi, address }
				if (client !== undefined) {
					await approveToken(client, await owner.readContract({ ...auction, functionName: 'collateralToken' }), address)
					const lots = await owner.readContract({ ...auction, functionName: 'targetLots' })
					const ask = await backedAsk(owner, address, MARKET_ASK)
					await writeContractAndWait(client, () => client.writeContract({ ...auction, functionName: 'submitBid', args: [lots, ask, MAX_UINT256, MAX_UINT256] }))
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
			const first = await buyAll(genesis, firstFork, buyer)
			await e2e.migrateWalletRep(forker, genesis, 700_000n * unit, [YES])
			await e2e.materialize(fixture.poolFor(q2).questionLedger, first.child)
			for (const outcome of [YES, NO]) await e2e.migrateShares(holder, genesis, outcome, [YES], q2)
			const falseShares = await e2e.shareBalance(holder.account.address, first.child, NO, q2)
			await writeContractAndWait(holder, () => holder.writeContract({ ...e2e.shares(q2), functionName: 'safeTransferFrom', args: [holder.account.address, buyer.account.address, getShareId(first.child, NO), falseShares, '0x'] }))
			const pledged = (await readOwnerCollateral(owner, first.ledger, buyer.account.address)).principal
			const cashBefore = await e2e.cash(buyer.account.address)
			const repValue = (attoRep: bigint) => inEth((attoRep * (10_000n - fallBps)) / 10_000n)

			await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime + 365n * DAY + 1n)
			const secondFork = await e2e.forkOn(forker, first.child, q2)
			await e2e.choose(owner, first.child, YES)
			const beforeChoice = await fixture.base.mockWindow.anvilSnapshot()
			await e2e.choose(buyer, first.child, YES)
			const honest = await buyAll(first.child, secondFork, undefined)
			const trueChoice = repValue(await leftoverRepOf(owner, honest.ledger, buyer.account.address))
			await fixture.base.mockWindow.anvilRevert(beforeChoice)
			await e2e.choose(buyer, first.child, NO)
			const second = await buyAll(first.child, secondFork, undefined)
			const no = await e2e.startAndActivateBranch(first.child, NO)
			const pool = await e2e.poolOf(q2, first.child)
			await e2e.migrateShares(buyer, first.child, NO, [NO], q2)
			await e2e.redeemShares(buyer, (await e2e.materialize(pool, no)).pool)
			await e2e.migrateShares(holder, first.child, YES, [YES], q2)
			const paid = (await e2e.redeemShares(holder, (await e2e.materialize(pool, second.child)).pool)).cash
			const net = inEth((await e2e.cash(buyer.account.address)) - cashBefore) - repValue(pledged)
			expect({ net: net.toFixed(1), trueChoice: trueChoice.toFixed(1), holdersPaid: inEth(paid).toFixed(1) }).toEqual({ net: expected.net.toFixed(1), trueChoice: expected.trueChoice.toFixed(1), holdersPaid: expected.holdersPaid.toFixed(1) })
		})
	})

suite(20_000n, [
	{ absent: 0n, fallBps: 0n, net: -165.3, trueChoice: 0, holdersPaid: 697.9 },
	{ absent: 0n, fallBps: 2_000n, net: -112, trueChoice: 0, holdersPaid: 697.9 },
	{ absent: 0n, fallBps: 4_000n, net: -58.7, trueChoice: 0, holdersPaid: 697.9 },
	{ absent: 300n, fallBps: 0n, net: -104.8, trueChoice: 295.3, holdersPaid: 480 },
	{ absent: 300n, fallBps: 2_000n, net: -51.5, trueChoice: 236.2, holdersPaid: 480 },
	{ absent: 300n, fallBps: 4_000n, net: 1.8, trueChoice: 177.2, holdersPaid: 480 },
])
suite(13_000n, [
	{ absent: 300n, fallBps: 0n, net: -79.4, trueChoice: 177, holdersPaid: 367.7 },
	{ absent: 300n, fallBps: 2_000n, net: -26.1, trueChoice: 141.6, holdersPaid: 367.7 },
	{ absent: 300n, fallBps: 4_000n, net: 27.2, trueChoice: 106.2, holdersPaid: 367.7 },
])
