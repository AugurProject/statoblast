import { describe, expect, test } from 'bun:test'
import { zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import {
	ReputationToken_ReputationToken as tokenArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as ledgerArtifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact,
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact,
} from '../types/contractArtifact'
import { writeContractAndWait, type WriteClient } from '../testSupport/simulator/utils/clients'
import { MAX_UINT256 } from '../testSupport/simulator/utils/constants'
import { getRepTokenAddress } from '../testSupport/simulator/utils/contracts/zoltar'
import { wrapWeth } from '../testSupport/simulator/utils/contracts/statoblast'
import { approveToken } from '../testSupport/simulator/utils/utilities'
import { readOwnerCollateral } from '../testSupport/capitalLens'
import { BRANCH_GAS, createE2E, NO, YES } from './auditE2EHarness'
import { branchPriceReports } from './statoblast/securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from './statoblast/securityPoolFixture'

type Provider = { pledged: bigint; commitment: bigint; choice?: typeof YES | typeof NO }

// All REP of owners who did not choose a branch is sold there, and what is not sold belongs to the owners who did choose it.
describe('audit: leftover REP of a fork goes to the owners who chose the branch', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n }, 20_000n)
	const e2e = createE2E(fixture)
	const ledgerOf = async (universe: bigint) => ({ abi: ledgerArtifact.abi, address: await e2e.capital(universe) })
	const sum = (values: readonly bigint[]) => values.reduce((total, value) => total + value, 0n)

	/** Pledges and choices of accounts 0 and up. `sold` is the share of the lots that an outside bidder buys at the lowest ask. */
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
			const read = (functionName: 'targetLots' | 'minimumBidAttoRepPerLot') => owner.readContract({ abi: auctionArtifact.abi, address: auction, functionName })
			const lots = await read('targetLots')
			await wrapWeth(buyer, 1_000n * unit)
			await approveToken(buyer, await e2e.collateral(), auction)
			const least = await read('minimumBidAttoRepPerLot')
			await writeContractAndWait(buyer, () => buyer.writeContract({ abi: auctionArtifact.abi, address: auction, functionName: 'submitBid', args: [sold === 'all' ? lots : lots / 2n, least, MAX_UINT256, MAX_UINT256] }))
		}
		await e2e.activateBranch(genesis, YES)
		const ledger = await ledgerOf(child)
		const soldRep = auction === zeroAddress ? 0n : (await owner.readContract({ abi: auctionArtifact.abi, address: auction, functionName: 'clearing' }))[3]
		/** Accepts a first branch price, which opens withdrawals and takeovers. */
		const report = async (price: bigint) => {
			await e2e.migrateWalletRep(owner, genesis, 5_000n * unit, [YES])
			await (await branchPriceReports(fixture, genesis, YES)).report(price, 90n * unit)
		}
		return { owner, genesis, child, supply, ledger, auction, buyer, soldRep, report }
	}
	const collect = (ledger: Awaited<ReturnType<typeof ledgerOf>>, holder: WriteClient, by = holder) => writeContractAndWait(by, () => by.writeContract({ ...ledger, functionName: 'collectLeftoverRep', args: [holder.account.address] }))
	const shareOf = (ledger: Awaited<ReturnType<typeof ledgerOf>>, holder: WriteClient) => fixture.owner().readContract({ ...ledger, functionName: 'leftoverRepOf', args: [holder.account.address] })
	/** The pledge in the owner's own position, without REP that is still to be collected. */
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
	test.each(['none', 'half', 'all'] as const)('with %s of the lots sold, every unit of REP is sold or shared by pledge, in any order and once', async sold => {
		const { owner, child, supply, ledger, soldRep, buyer } = await forkInto(uneven, 799n * unit, sold)
		const pledges = uneven.filter(provider => provider.choice === YES).map(provider => provider.pledged)
		const leftover = sum(uneven.map(provider => provider.pledged)) - sum(pledges) - soldRep
		expect(soldRep === 0n).toBe(sold === 'none')
		// Nothing is burned, and the ledger holds all of it.
		expect(await e2e.supply(child)).toBe(supply)
		expect(await e2e.rep(child, ledger.address)).toBe(sum(pledges) + soldRep + leftover)
		expect(await e2e.rep(child, (await e2e.coordinator()).address)).toBe(0n)
		const total = async () => (await owner.readContract({ ...ledger, functionName: 'totals' }))[0]
		expect(await total()).toBe(sum(pledges) + soldRep + leftover)
		let shared = 0n
		for (const index of [2, 0, 1]) {
			const holder = e2e.account(index)
			const pledged = pledges[index] ?? 0n
			const share = (leftover * pledged) / sum(pledges)
			expect(await shareOf(ledger, holder)).toBe(share)
			expect((await readOwnerCollateral(owner, ledger.address, holder.account.address)).principal).toBe(pledged + share)
			// Anyone may collect for the owner, and a second time does nothing.
			for (const by of [buyer, holder]) await collect(ledger, holder, by)
			expect(await pledgeOf(ledger, holder)).toBe(pledged + share)
			expect(await shareOf(ledger, holder)).toBe(0n)
			expect(await total()).toBe(sum(pledges) + soldRep + leftover)
			shared += share
		}
		// Less than one unit per owner is left over from rounding, and it still counts as pledged.
		const [, , dust] = await owner.readContract({ ...ledger, functionName: 'leftoverRep' })
		expect(dust).toBe(leftover - shared)
		expect(dust).toBeLessThan(3n)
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

	test('REP split over several accounts earns no more than the same REP in one', async () => {
		const { ledger } = await forkInto(
			[
				{ pledged: 700n * unit, commitment: 300n * unit, choice: YES },
				{ pledged: 277n * unit + 1n, commitment: 100n * unit, choice: YES },
				{ pledged: 423n * unit - 1n, commitment: 200n * unit, choice: YES },
				{ pledged: 850n * unit + 7n, commitment: 400n * unit, choice: NO },
			],
			600n * unit,
		)
		const [whole, first, second] = await Promise.all([0, 1, 2].map(index => shareOf(ledger, e2e.account(index))))
		if (whole === undefined || first === undefined || second === undefined) throw new Error('Share missing')
		expect(first + second).toBeLessThanOrEqual(whole)
		expect(whole - first - second).toBeLessThan(2n)
	})

	const pair: readonly Provider[] = [
		{ pledged: 1_500n * unit, commitment: 600n * unit, choice: YES },
		{ pledged: 220n * unit, commitment: 100n * unit, choice: YES },
		{ pledged: 700n * unit, commitment: 300n * unit },
	]
	const pairShare = (700n * unit * 220n) / 1_720n

	test('a deposit collects the share first, and the owner can then leave with both', async () => {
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
		expect(await shareOf(ledger, holder)).toBe(0n)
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

	test('a position that is only short without its share cannot be taken over', async () => {
		const context = await forkInto(pair, 799n * unit)
		const { ledger, owner } = context
		const holder = e2e.account(1)
		const { positionId } = await owner.readContract({ ...ledger, functionName: 'ownerAccount', args: [holder.account.address] })
		await context.report((unit * 135n) / 100n)
		const index = { abi: indexArtifact.abi, address: await owner.readContract({ ...ledger, functionName: 'commitmentIndex' }) }
		await fixture.base.mockWindow.advanceTime(3_600n)
		const liquidationEpoch = async () => (await owner.readContract({ ...index, functionName: 'liquidationTerms', args: [positionId] }))[7]
		expect(await owner.readContract({ ...index, functionName: 'isShort', args: [positionId] })).toBe(true)
		expect(await liquidationEpoch()).toBeGreaterThan(0n)
		const epoch = await owner.readContract({ ...ledger, functionName: 'acceptedPriceEpoch' })
		const bounds = { maximumOwnerPrincipal: MAX_UINT256, maximumOwnerCommitment: MAX_UINT256, expectedTargetHealthFactorBps: 10_000n, expectedAcceptedPriceEpoch: epoch, liquidationEpoch: 0n }
		await expect(owner.simulateContract({ ...ledger, functionName: 'takeOverWithBounds', args: [positionId, 100n * unit, 0n, 0n, bounds], account: owner.account })).rejects.toThrow('Adverse observation missing')
		await collect(ledger, holder, owner)
		expect(await owner.readContract({ ...index, functionName: 'isShort', args: [positionId] })).toBe(false)
		expect(await liquidationEpoch()).toBe(0n)
	})

	test.each([
		{ name: 'before the second fork', collected: 'before' },
		{ name: 'after the second fork, before the choice', collected: 'after' },
		{ name: 'by the choice itself', collected: 'never' },
	] as const)('a share collected $name moves into the next fork once', async ({ collected }) => {
		const { owner, child, ledger } = await forkInto(pair, 100n * unit)
		const [stays, moves] = [e2e.account(0), e2e.account(1)]
		if (collected === 'before') await collect(ledger, moves, owner)
		await e2e.migrateWalletRep(e2e.account(6), fixture.base.genesisUniverse, 700_000n * unit, [YES])
		const question = await e2e.unrelatedQuestion('Second fork')
		await e2e.forkOn(e2e.account(6), child, question)
		await e2e.freeze(child)
		const coordinator = await e2e.coordinator()
		// The frozen backing holds every pledge and the whole leftover.
		expect((await owner.readContract({ ...coordinator, functionName: 'forks', args: [child] }))[0]).toBe(2_420n * unit)
		if (collected === 'after') await collect(ledger, moves, owner)
		await e2e.choose(moves, child, YES)
		const grandchild = await e2e.startAndActivateBranch(child, YES)
		const next = await ledgerOf(grandchild)
		expect(await pledgeOf(next, moves)).toBe(220n * unit + pairShare)
		// The owner who stayed away loses its pledge and its uncollected share to the one who chose.
		expect(await shareOf(next, moves)).toBe(2_420n * unit - 220n * unit - pairShare)
		expect(await shareOf(next, stays)).toBe(0n)
		expect((await owner.readContract({ ...next, functionName: 'totals' }))[0]).toBe(2_420n * unit)
		expect(await e2e.rep(grandchild, next.address)).toBe(2_420n * unit)
	})
})
