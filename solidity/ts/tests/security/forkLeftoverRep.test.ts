import { describe, expect, test } from 'bun:test'
import { zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import {
	ReputationToken_ReputationToken as tokenArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as ledgerArtifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact,
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact,
} from '../../types/contractArtifact'
import { leftoverRepOf, sharedLeftoverRep } from '../../testSupport/leftoverRep'
import { writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { MAX_UINT256 } from '../../testSupport/simulator/utils/constants'
import { getRepTokenAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { takeoverRequest } from '../../testSupport/simulator/utils/contracts/takeover'
import { approveToken } from '../../testSupport/simulator/utils/utilities'
import { readOwnerCollateral } from '../../testSupport/capitalLens'
import { BRANCH_GAS, createE2E, NO, YES } from '../forkLifecycleHarness'
import { backedAsk, branchPriceReports } from '../statoblast/securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from '../statoblast/securityPoolFixture'

type Provider = { pledged: bigint; commitment: bigint; choice?: typeof YES | typeof NO }

// REP of owners who did not choose a branch is sold there, as far as the shortfall needs it. All other REP belongs to the owners who did choose it, by the commitment each brought.
// It joins their positions when the branch activates, and nobody collects anything.
describe('leftover REP of a fork goes to the owners who chose the branch', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n }, 20_000n)
	const e2e = createE2E(fixture)
	const ledgerOf = async (universe: bigint) => ({ abi: ledgerArtifact.abi, address: await e2e.capital(universe) })
	const sum = (values: readonly bigint[]) => values.reduce((total, value) => total + value, 0n)

	/** Pledges and choices of accounts 0 and up. `sold` is the share of the lots that an outside bidder buys at a fully backed ask. */
	const forkInto = async (providers: readonly Provider[], minted: bigint, sold: 'none' | 'half' | 'all' = 'none') => {
		const genesis = fixture.base.genesisUniverse
		const owner = fixture.owner()
		await fixture.refreshPrice(fixture.base.questionId, unit, fixture.securityPool, 400n * unit)
		for (const [index, { pledged, commitment }] of providers.entries()) {
			const client = e2e.account(index)
			if (index !== 0) await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(genesis), functionName: 'transfer', args: [client.account.address, pledged] }))
			await fixture.deposit(pledged, client)
			await fixture.authorize(commitment, client)
		}
		if (minted !== 0n) await fixture.mint(minted, fixture.secondQuestionId, { sender: fixture.other() })
		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime + 1n)
		await e2e.forkOn(e2e.account(6), genesis, fixture.base.questionId)
		for (const [index, { choice }] of providers.entries()) if (choice !== undefined) await e2e.choose(e2e.account(index), genesis, choice)
		const child = await e2e.startBranch(genesis, YES)
		const supply = await e2e.supply(child)
		const coordinator = await e2e.coordinator()
		const auction = await owner.readContract({ ...coordinator, functionName: 'repairAuctions', args: [child] })
		const buyer = e2e.account(5)
		if (sold !== 'none') {
			const lots = await owner.readContract({ abi: auctionArtifact.abi, address: auction, functionName: 'targetLots' })
			await wrapWeth(buyer, 1_000n * unit)
			await approveToken(buyer, await e2e.collateral(), auction)
			const ask = await backedAsk(owner, auction, (22n * unit) / 10n)
			await writeContractAndWait(buyer, () => buyer.writeContract({ abi: auctionArtifact.abi, address: auction, functionName: 'submitBid', args: [sold === 'all' ? lots : lots / 2n, ask, MAX_UINT256, MAX_UINT256] }))
		}
		await e2e.activateBranch(genesis, YES)
		const ledger = await ledgerOf(child)
		const [repPerLot, filledLots] = auction === zeroAddress ? [0n, 0n] : await owner.readContract({ abi: auctionArtifact.abi, address: auction, functionName: 'clearing' })
		const soldRep = filledLots * repPerLot
		/** Accepts a first branch price, which opens withdrawals and takeovers. */
		const report = async (price: bigint) => {
			await e2e.migrateWalletRep(owner, genesis, 5_000n * unit, [YES])
			await (await branchPriceReports(fixture, genesis, YES)).report(price, 90n * unit)
		}
		return { owner, genesis, child, supply, ledger, auction, buyer, soldRep, report }
	}
	const shareOf = (ledger: Awaited<ReturnType<typeof ledgerOf>>, holder: WriteClient) => leftoverRepOf(fixture.owner(), ledger.address, holder.account.address)
	/** REP in the owner's own position. */
	const pledgeOf = async (ledger: Awaited<ReturnType<typeof ledgerOf>>, holder: WriteClient) => {
		const { positionId } = await fixture.owner().readContract({ ...ledger, functionName: 'ownerAccount', args: [holder.account.address] })
		const index = await fixture.owner().readContract({ ...ledger, functionName: 'commitmentIndex' })
		return (await fixture.owner().readContract({ abi: indexArtifact.abi, address: index, functionName: 'accountOf', args: [positionId] })).rep
	}

	const uneven: readonly Provider[] = [
		{ pledged: 700n * unit + 1n, commitment: 300n * unit, choice: YES },
		{ pledged: 333n * unit + 7n, commitment: 100n * unit, choice: YES },
		{ pledged: 211n * unit + 13n, commitment: 100n * unit, choice: YES },
		{ pledged: 700n * unit + 3n, commitment: 300n * unit, choice: NO },
		{ pledged: 450n * unit + 5n, commitment: 200n * unit },
	]
	test.each(['none', 'half', 'all'] as const)('with %s of the lots sold, every unit of REP is sold or shared by commitment', async sold => {
		const { owner, child, supply, ledger, soldRep, buyer } = await forkInto(uneven, 799n * unit, sold)
		const choosers = uneven.filter(provider => provider.choice === YES)
		const pledges = choosers.map(provider => provider.pledged)
		const leftover = sum(uneven.map(provider => provider.pledged)) - sum(pledges) - soldRep
		// A single raw unit converts to no backing at 2x, so it stays in the ledger without an owner.
		const shared = sharedLeftoverRep(leftover, 20_000n)
		expect(soldRep === 0n).toBe(sold === 'none')
		// Nothing is burned, and the ledger holds all of it.
		expect(await e2e.supply(child)).toBe(supply)
		expect(await e2e.rep(child, ledger.address)).toBe(sum(pledges) + soldRep + leftover)
		expect(await e2e.rep(child, (await e2e.coordinator()).address)).toBe(0n)
		expect((await owner.readContract({ ...ledger, functionName: 'totals' }))[0]).toBe(sum(pledges) + soldRep + shared)
		let received = 0n
		for (const [index, { pledged, commitment }] of choosers.entries()) {
			const share = await shareOf(ledger, e2e.account(index))
			const exact = (shared * commitment) / sum(choosers.map(provider => provider.commitment))
			// Rounding moves a few raw units at most, because REP is shared in steps of two of them.
			expect(share - exact < 5n && exact - share < 5n).toBe(true)
			expect(await pledgeOf(ledger, e2e.account(index))).toBe(pledged + share)
			expect((await readOwnerCollateral(owner, ledger.address, e2e.account(index).account.address)).principal).toBe(pledged + share)
			received += share
		}
		expect(received).toBe(shared)
		// The auction's winner, the absent owner and the owner who chose another branch get nothing.
		for (const outsider of [buyer, e2e.account(3), e2e.account(4)]) expect(await shareOf(ledger, outsider)).toBe(0n)
	})

	test('a branch that is short of nothing shares the REP of absent owners without an auction', async () => {
		const { child, supply, ledger, auction } = await forkInto(
			[
				{ pledged: 1_500n * unit, commitment: 700n * unit, choice: YES },
				{ pledged: 700n * unit, commitment: 300n * unit },
			],
			700n * unit,
		)
		expect(auction).toBe(zeroAddress)
		expect(await e2e.supply(child)).toBe(supply)
		expect(await shareOf(ledger, e2e.account(0))).toBe(700n * unit)
	})

	test('a branch without claims shares it as well', async () => {
		const { ledger, auction } = await forkInto(
			[
				{ pledged: 1_500n * unit, commitment: 700n * unit, choice: YES },
				{ pledged: 700n * unit, commitment: 300n * unit, choice: NO },
			],
			0n,
		)
		expect(auction).toBe(zeroAddress)
		expect(await shareOf(ledger, e2e.account(0))).toBe(700n * unit)
	})

	test('a branch that nobody chose burns what its auction does not sell', async () => {
		const { child, supply, ledger, soldRep } = await forkInto(
			[
				{ pledged: 1_500n * unit, commitment: 700n * unit, choice: NO },
				{ pledged: 700n * unit, commitment: 300n * unit },
			],
			799n * unit,
			'half',
		)
		expect(soldRep).toBeGreaterThan(0n)
		expect(supply - (await e2e.supply(child))).toBe(2_200n * unit - soldRep)
		expect(await e2e.rep(child, ledger.address)).toBe(soldRep)
	})

	// Intended: choosing in time is what earns this REP, however small the owner is.
	test('a small owner who alone chose the branch receives all of it', async () => {
		const { owner, ledger } = await forkInto(
			[
				{ pledged: 3n * unit, commitment: unit, choice: YES },
				{ pledged: 2_200n * unit, commitment: 999n * unit },
			],
			799n * unit,
		)
		expect((await readOwnerCollateral(owner, ledger.address, e2e.account(0).account.address)).principal).toBe(2_203n * unit)
	})

	test('the share follows commitment, so neither more REP nor more accounts raise it', async () => {
		const { ledger } = await forkInto(
			[
				{ pledged: 700n * unit, commitment: 300n * unit, choice: YES },
				{ pledged: 1_900n * unit, commitment: 100n * unit, choice: YES },
				{ pledged: 440n * unit, commitment: 200n * unit, choice: YES },
				{ pledged: 850n * unit, commitment: 400n * unit, choice: NO },
			],
			600n * unit,
		)
		const [whole = 0n, first = 0n, second = 0n] = await Promise.all([0, 1, 2].map(index => shareOf(ledger, e2e.account(index))))
		expect(whole).toBe(425n * unit)
		expect(first + second).toBe(whole)
		expect(second - 2n * first).toBeLessThan(5n)
		expect(2n * first - second).toBeLessThan(5n)
	})

	const pair: readonly Provider[] = [
		{ pledged: 1_500n * unit, commitment: 600n * unit, choice: YES },
		{ pledged: 220n * unit, commitment: 100n * unit, choice: YES },
		{ pledged: 700n * unit, commitment: 300n * unit },
	]
	const pairShare = 100n * unit

	test('an owner can add REP to its share and leave with both', async () => {
		const context = await forkInto(pair, 100n * unit)
		const { ledger, child, owner } = context
		const holder = e2e.account(1)
		const token = getRepTokenAddress(child)
		await e2e.migrateWalletRep(owner, context.genesis, 50n * unit, [YES])
		await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: token, functionName: 'transfer', args: [holder.account.address, 50n * unit] }))
		await approveToken(holder, token, ledger.address)
		await writeContractAndWait(holder, () => holder.writeContract({ ...ledger, functionName: 'deposit', args: [50n * unit] }))
		expect(await pledgeOf(ledger, holder)).toBe(270n * unit + pairShare)
		await context.report(unit)
		await writeContractAndWait(holder, () => holder.writeContract({ ...ledger, functionName: 'setCommitment', args: [0n], gas: BRANCH_GAS }))
		await writeContractAndWait(holder, () => holder.writeContract({ ...ledger, functionName: 'withdrawPrincipal', args: [270n * unit + pairShare, holder.account.address], gas: BRANCH_GAS }))
		expect(await e2e.rep(child, holder.account.address)).toBe(270n * unit + pairShare)
	})

	test('a full exit releases the share too', async () => {
		const context = await forkInto(pair, 100n * unit)
		const { ledger, child } = context
		const holder = e2e.account(1)
		await context.report(unit)
		await writeContractAndWait(holder, () => holder.writeContract({ ...ledger, functionName: 'setCommitment', args: [0n], gas: BRANCH_GAS }))
		expect((await readOwnerCollateral(fixture.owner(), ledger.address, holder.account.address)).slice(0, 2)).toEqual([220n * unit + pairShare, 0n])
		await writeContractAndWait(holder, () => holder.writeContract({ ...ledger, functionName: 'withdrawPrincipal', args: [220n * unit + pairShare, holder.account.address], gas: BRANCH_GAS }))
		expect(await e2e.rep(child, holder.account.address)).toBe(220n * unit + pairShare)
	})

	test('the share counts at once for the pool’s backing, and protects its position from a takeover (#2203, #2207)', async () => {
		const context = await forkInto(pair, 799n * unit)
		const { ledger, owner } = context
		const holder = e2e.account(1)
		const { positionId } = await owner.readContract({ ...ledger, functionName: 'ownerAccount', args: [holder.account.address] })
		// 220 REP back 100 commitment up to a price of 1.1, and with 100 more up to 1.6. The first report starts liquidations.
		await context.report((unit * 135n) / 100n)
		const index = { abi: indexArtifact.abi, address: await owner.readContract({ ...ledger, functionName: 'commitmentIndex' }) }
		await fixture.base.mockWindow.advanceTime(3_600n)
		expect(await owner.readContract({ ...index, functionName: 'isShort', args: [positionId] })).toBe(false)
		expect((await owner.readContract({ ...index, functionName: 'liquidationTerms', args: [positionId] }))[7]).toBe(0n)
		const [, commitment, healthy] = await owner.readContract({ ...ledger, functionName: 'totals' })
		expect(healthy).toBe(commitment)
		const epoch = await owner.readContract({ ...ledger, functionName: 'acceptedPriceEpoch' })
		const bounds = { maximumOwnerPrincipal: MAX_UINT256, maximumOwnerCommitment: MAX_UINT256, expectedTargetHealthFactorBps: 10_000n, expectedAcceptedPriceEpoch: epoch, liquidationEpoch: 0n }
		await expect(owner.simulateContract({ ...ledger, functionName: 'takeOverWithBounds', args: [positionId, 100n * unit, 0n, 0n, bounds], account: owner.account })).rejects.toThrow('Adverse observation missing')
	})

	// Without its share the second owner is short above a price of 1.1. With it, its REP backs the commitment up to 1.6.
	test.each([
		{ name: 'an earlier report starts no clock for a position that its share backs (#2203)', minted: 799n, prices: [135n, 165n], wait: 7_200n },
		{ name: 'a price that only its share covers starts no clock either (#2203)', minted: 799n, prices: [155n], wait: 7_200n },
		{ name: 'the share of a large owner that never acted ends a shortage that does not exist (#2207)', minted: 650n, prices: [165n], wait: 7_200n },
	])('$name', async ({ minted, prices, wait }) => {
		const context = await forkInto(
			[
				{ pledged: 1_500n * unit, commitment: 600n * unit, choice: YES },
				{ pledged: 220n * unit, commitment: 100n * unit, choice: YES },
				{ pledged: 700n * unit, commitment: 300n * unit },
			],
			minted * unit,
		)
		const { ledger, owner } = context
		const [holder, keeper] = [e2e.account(1), e2e.account(5)]
		for (const price of prices) {
			await context.report((unit * price) / 100n)
			await fixture.base.mockWindow.advanceTime(wait)
		}
		await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(context.child), functionName: 'transfer', args: [keeper.account.address, 500n * unit] }))
		await approveToken(keeper, getRepTokenAddress(context.child), ledger.address)
		await writeContractAndWait(keeper, () => keeper.writeContract({ ...ledger, functionName: 'deposit', args: [500n * unit] }))
		const { positionId } = await owner.readContract({ ...ledger, functionName: 'ownerAccount', args: [holder.account.address] })
		const request = await takeoverRequest(keeper, ledger.address, positionId, 100n * unit, 0n, 500n * unit)
		const before = await pledgeOf(ledger, holder)
		// Only the reporter's fee is due if the last report started a liquidation.
		await writeContractAndWait(keeper, () => keeper.sendTransaction(request)).catch((error: unknown) => {
			if (!/Adverse observation missing|Backing already covers demand/.test(String(error))) throw error
		})
		expect(before - (await pledgeOf(ledger, holder))).toBeLessThan(2n * unit)
	})

	// After sharing, the tree can count a position as short although its own REP covers it by a few raw units. Those units can hide
	// the last missing unit of another position, so all commitment counts as backed while that position is still in liquidation.
	test('a position that lacks one raw unit can still be quoted and taken over in a branch with less commitment than collateral', async () => {
		const commitment = 200n * unit
		const context = await forkInto(
			[
				{ pledged: 1_000n * unit + 380n, commitment, choice: YES },
				{ pledged: 1_000n * unit - 1_000_000n, commitment, choice: YES },
				{ pledged: 1_300n * unit, commitment: 600n * unit },
			],
			799n * unit,
		)
		const { ledger, owner, child } = context
		const token = getRepTokenAddress(child)
		const [holder, keeper] = [e2e.account(1), e2e.account(5)]
		const index = { abi: indexArtifact.abi, address: await owner.readContract({ ...ledger, functionName: 'commitmentIndex' }) }
		const positionOf = async (client: WriteClient) => {
			const { positionId } = await owner.readContract({ ...ledger, functionName: 'ownerAccount', args: [client.account.address] })
			return { id: positionId, ...(await owner.readContract({ ...index, functionName: 'accountOf', args: [positionId] })) }
		}
		const deposit = async (client: WriteClient, amount: bigint) => {
			await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: token, functionName: 'transfer', args: [client.account.address, amount] }))
			await approveToken(client, token, ledger.address)
			await writeContractAndWait(client, () => client.writeContract({ ...ledger, functionName: 'deposit', args: [amount] }))
		}
		await e2e.migrateWalletRep(owner, context.genesis, 5_000n * unit, [YES])
		// The other owner is healthy up to exactly this price. The holder adds REP until it lacks one raw unit there.
		const price = (await positionOf(owner)).maxHealthyPrice
		await deposit(holder, (((commitment - 1n) * price) / unit) * 2n - (await positionOf(holder)).rep)
		const { report } = await branchPriceReports(fixture, context.genesis, YES)
		// The first report starts the liquidation. The second leaves only the missing unit.
		await report((46n * unit) / 10n, 90n * unit)
		await fixture.base.mockWindow.advanceTime(7_300n)
		const liquidationEpoch = await owner.readContract({ ...ledger, functionName: 'acceptedPriceEpoch' })
		await report((price * 95n) / 100n, 90n * unit)
		const short = await positionOf(holder)
		expect(await owner.readContract({ ...index, functionName: 'isShort', args: [(await positionOf(owner)).id] })).toBe(false)
		expect(await owner.readContract({ ...index, functionName: 'isShort', args: [short.id] })).toBe(true)
		const { commitment: total } = await owner.readContract({ ...ledger, functionName: 'totals' })
		expect(await owner.readContract({ ...index, functionName: 'healthyCommitment', args: [price] })).toBe(total)
		expect(await owner.readContract({ ...ledger, functionName: 'demandRawCollateral' })).toBeGreaterThan(total)

		await deposit(keeper, 1_500n * unit)
		await writeContractAndWait(keeper, () => keeper.writeContract({ ...ledger, functionName: 'setCommitment', args: [10n * unit], gas: BRANCH_GAS }))
		const epoch = await owner.readContract({ ...ledger, functionName: 'acceptedPriceEpoch' })
		const bounds = { maximumOwnerPrincipal: MAX_UINT256, maximumOwnerCommitment: MAX_UINT256, expectedTargetHealthFactorBps: 10_000n, expectedAcceptedPriceEpoch: epoch, liquidationEpoch }
		// Commitment does not exceed demand, so nothing is spare and no commitment can be cut.
		const [, , spare, , , , , openSince] = await owner.readContract({ ...index, functionName: 'liquidationTerms', args: [short.id] })
		expect([spare, openSince]).toEqual([0n, liquidationEpoch])
		const receiver = await positionOf(keeper)
		await writeContractAndWait(keeper, () => keeper.writeContract({ ...ledger, functionName: 'takeOverWithBounds', args: [short.id, 100n * unit, 0n, 1_500n * unit, bounds], gas: BRANCH_GAS }))
		// The takeover moves only the few raw units that restore full backing, and the liquidation ends.
		const [repaired, received] = [await positionOf(holder), await positionOf(keeper)]
		const moved = short.commitment - repaired.commitment
		expect(moved > 0n && moved < 100n).toBe(true)
		expect(received.commitment - receiver.commitment).toBe(moved)
		expect(received.rep - receiver.rep).toBe(short.rep - repaired.rep)
		expect(await owner.readContract({ ...index, functionName: 'isShort', args: [short.id] })).toBe(false)
	})

	test('the share moves into the next fork without anyone touching it, and the owner who stays away then loses its own', async () => {
		const { owner, child } = await forkInto(pair, 100n * unit)
		const [stays, moves] = [e2e.account(0), e2e.account(1)]
		await e2e.migrateWalletRep(e2e.account(6), fixture.base.genesisUniverse, 700_000n * unit, [YES])
		const question = await e2e.unrelatedQuestion('Second fork')
		await e2e.forkOn(e2e.account(6), child, question)
		await e2e.freeze(child)
		const coordinator = await e2e.coordinator()
		// The frozen backing holds every pledge and the whole leftover.
		expect((await owner.readContract({ ...coordinator, functionName: 'forks', args: [child] }))[0]).toBe(2_420n * unit)
		await e2e.choose(moves, child, YES)
		const grandchild = await e2e.startAndActivateBranch(child, YES)
		const next = await ledgerOf(grandchild)
		expect(await shareOf(next, moves)).toBe(2_420n * unit - 220n * unit - pairShare)
		expect(await shareOf(next, stays)).toBe(0n)
		expect(await pledgeOf(next, moves)).toBe(2_420n * unit)
		expect((await owner.readContract({ ...next, functionName: 'totals' }))[0]).toBe(2_420n * unit)
		expect(await e2e.rep(grandchild, next.address)).toBe(2_420n * unit)
	})
})
