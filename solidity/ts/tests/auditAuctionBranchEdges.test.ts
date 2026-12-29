import { describe, expect, test } from 'bun:test'
import { zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { ReputationToken_ReputationToken as tokenArtifact, statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as ledgerArtifact, statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact } from '../types/contractArtifact'
import { writeContractAndWait } from '../testSupport/simulator/utils/clients'
import { DAY } from '../testSupport/simulator/utils/constants'
import { getRepTokenAddress, getZoltarAddress } from '../testSupport/simulator/utils/contracts/zoltar'
import { approveToken, getChildUniverseId } from '../testSupport/simulator/utils/utilities'
import { BRANCH_GAS, createE2E, NO, YES } from './auditE2EHarness'
import { repairAuctionControls } from './statoblast/securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from './statoblast/securityPoolFixture'

type Provider = {
	/** Deposited REP. Without a commitment it is not pledged. */
	pledged: bigint
	commitment: bigint
	/** Without a choice the provider stays absent from the fork. */
	choice?: typeof YES | typeof NO
}

const minimumOf = (a: bigint, b: bigint) => (a < b ? a : b)

/** Unusual pledges, amounts and start times on the real pool and fork coordinator. */
const usePool = (minimumCommitmentRawCollateral: bigint) => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n, minimumCommitmentRawCollateral }, 20_000n)
	const e2e = createE2E(fixture)
	/** Every provider pledges and chooses. The universe is forked, and no branch has started. */
	const forkWith = async (providers: readonly Provider[], minted: bigint, price = unit) => {
		const genesis = fixture.base.genesisUniverse
		const owner = fixture.owner()
		await fixture.refreshPrice(fixture.base.questionId, price, fixture.securityPool, 400n * unit)
		for (const [index, { pledged, commitment }] of providers.entries()) {
			const client = e2e.account(index)
			if (index !== 0) await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(genesis), functionName: 'transfer', args: [client.account.address, pledged] }))
			await fixture.deposit(pledged, client)
			if (commitment !== 0n) await fixture.authorize(commitment, client)
		}
		await fixture.mint(minted, fixture.secondQuestionId, { sender: fixture.other() })
		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime + 1n)
		const forkTime = await e2e.forkOn(e2e.account(6), genesis, fixture.base.questionId)
		for (const [index, { choice, commitment }] of providers.entries()) {
			if (choice === undefined) continue
			if (commitment !== 0n) await e2e.choose(e2e.account(index), genesis, choice)
			// REP without commitment is not pledged: it stays in the parent universe, where its owner can withdraw it.
			else await expect(e2e.choose(e2e.account(index), genesis, choice)).rejects.toThrow('No pledged fork principal')
		}
		// The owner funds the test's price reports with migrated REP.
		await approveToken(owner, getRepTokenAddress(genesis), getZoltarAddress())
		const coordinator = await e2e.coordinator()
		const child = getChildUniverseId(genesis, YES)
		const supply = () => e2e.supply(child)
		const auctionOf = () => owner.readContract({ ...coordinator, functionName: 'repairAuctions', args: [child] })
		const isActive = () => owner.readContract({ ...coordinator, functionName: 'isReady', args: [child] })
		return { owner, genesis, child, coordinator, supply, auctionOf, isActive, deadline: forkTime + 63n * DAY }
	}
	const termsOf = async (address: `0x${string}`) => {
		const read = (functionName: 'shortfallRawCollateral' | 'inventoryAttoRep' | 'targetLots' | 'lotRawCollateral' | 'minimumBidAttoRepPerLot' | 'maximumBidAttoRepPerLot' | 'closesAt') => fixture.owner().readContract({ abi: auctionArtifact.abi, address, functionName })
		return { shortfall: await read('shortfallRawCollateral'), forSale: await read('inventoryAttoRep'), lots: await read('targetLots'), lot: await read('lotRawCollateral'), least: await read('minimumBidAttoRepPerLot'), most: await read('maximumBidAttoRepPerLot'), closesAt: await read('closesAt') }
	}
	return { fixture, e2e, forkWith, termsOf }
}

describe('audit: repair auctions of tiny amounts', () => {
	const { e2e, fixture, forkWith, termsOf } = usePool(1n)
	const chooser = { pledged: 1_000n * unit, commitment: 200n * unit, choice: YES } as const
	// Prices are in REP per ETH. At a quarter, two raw REP units back one raw collateral unit.
	const price = unit / 4n

	test('less REP than one price step is burned without an auction, and the branch still activates', async () => {
		// The chosen 100 ETH of commitment may carry 120 ETH. The absent owner's REP for the one raw unit left rounds down to nothing.
		const context = await forkWith([{ ...chooser, commitment: 100n * unit }, { pledged: 60n * unit, commitment: 100n * unit }], 120n * unit + 1n, price)
		await e2e.startBranch(context.genesis, YES)
		expect(await context.auctionOf()).toBe(zeroAddress)
		expect(await e2e.rep(context.child, context.coordinator.address)).toBe(0n)
		expect(await e2e.rep(context.child, await e2e.capital(context.child))).toBe(chooser.pledged)
		await e2e.activateBranch(context.genesis, YES)
		expect(await context.isActive()).toBe(true)
		// The missing raw unit stays missing.
		const [cash, units] = await e2e.collateralStateTotals(context.child)
		expect(units - cash).toBe(1n)
	})

	test.each([
		{ name: 'one raw unit', pledged: 100n, commitment: 1n, shortfall: 1n, forSale: 100n },
		{ name: 'a few raw units', pledged: 100n, commitment: 40n, shortfall: 2n, forSale: 100n },
	])('a shortfall of $name is sold in one lot when less than 100 price steps are for sale', async ({ pledged, commitment, shortfall, forSale }) => {
		const context = await forkWith([chooser, { pledged, commitment, choice: NO }], 10n * unit, price)
		await e2e.startBranch(context.genesis, YES)
		const terms = await termsOf(await context.auctionOf())
		const step = 2n
		const least = minimumOf(forSale, (((shortfall * pledged) / commitment + step - 1n) / step) * step)
		expect(terms).toMatchObject({ shortfall, forSale, lots: 1n, lot: shortfall, least, most: forSale })
		const auction = await repairAuctionControls(fixture, { forks: context.coordinator.address, parent: context.genesis, outcome: YES, deadline: context.deadline })
		await auction.bid(e2e.account(0), 1n, least)
		await auction.finalize()
		const [cash, units] = await e2e.collateralStateTotals(context.child)
		expect(cash).toBe(units)
		expect(await e2e.rep(context.child, auction.capital)).toBe(chooser.pledged + least)
	})
})

describe('audit: REP for sale with uneven and commitment-less pledges', () => {
	const { e2e, forkWith, termsOf } = usePool(unit)
	const chosen = { pledged: 600n * unit, commitment: 100n * unit, choice: YES } as const
	const cases: readonly { name: string; providers: readonly Provider[]; minted: bigint }[] = [
		{ name: 'a dissenter without commitment', providers: [chosen, { pledged: 700n * unit, commitment: 0n, choice: NO }, { pledged: 300n * unit, commitment: 100n * unit, choice: NO }], minted: 100n * unit },
		{ name: 'an absent owner without commitment', providers: [chosen, { pledged: 700n * unit, commitment: 0n }, { pledged: 300n * unit, commitment: 100n * unit, choice: NO }], minted: 100n * unit },
		{ name: 'very uneven pledges with locked collateral', providers: [chosen, { pledged: 3_000n * unit, commitment: 50n * unit, choice: NO }, { pledged: 650n * unit, commitment: 300n * unit }, { pledged: 5_000n * unit, commitment: unit }], minted: 350n * unit },
		{ name: 'uneven absent pledges only', providers: [chosen, { pledged: 5_000n * unit, commitment: unit }, { pledged: 650n * unit, commitment: 300n * unit }], minted: 320n * unit },
	]
	for (const { name, providers, minted } of cases)
		test(name, async () => {
			const context = await forkWith(providers, minted)
			const total = (choice: Provider['choice'] | 'any', field: 'pledged' | 'commitment') => providers.filter(provider => choice === 'any' || provider.choice === choice).reduce((sum, provider) => sum + (provider.commitment === 0n ? 0n : provider[field]), 0n)
			// Collateral that the chosen commitment may carry: its own share, or more up to 60% of the security multiplier.
			const cap = (commitment: bigint) => (commitment * 12n) / 10n
			const decided = total(YES, 'commitment') + total(NO, 'commitment')
			const carried = (commitment: bigint) => {
				const own = (minted * commitment) / total('any', 'commitment')
				const shared = minimumOf((minted * commitment) / decided, cap(commitment))
				return own > shared ? own : shared
			}
			const shortfall = minted - carried(total(YES, 'commitment'))
			const locked = minted - carried(decided)
			const absent = total(undefined, 'commitment')
			const unchosen = total('any', 'pledged') - total(YES, 'pledged')
			const forSale = total(NO, 'pledged') + (absent === 0n ? 0n : (total(undefined, 'pledged') * minimumOf(absent, locked)) / absent)

			const before = await context.supply()
			await e2e.startBranch(context.genesis, YES)
			const address = await context.auctionOf()
			const terms = await termsOf(address)
			expect(terms.shortfall).toBe(shortfall)
			expect(terms.forSale).toBe(forSale)
			// The rest of the REP that did not choose Yes is burned at once, and the coordinator holds exactly what is for sale.
			expect(before - (await context.supply())).toBe(unchosen - forSale)
			expect(await e2e.rep(context.child, context.coordinator.address)).toBe(forSale)
			// The lowest ask is what each unchosen unit of commitment had pledged on average, up to one lot's share of the sale.
			const pledgedPerLot = (terms.lot * ((unchosen * unit) / (total('any', 'commitment') - total(YES, 'commitment')))) / unit
			expect(terms.most).toBe(forSale / terms.lots - ((forSale / terms.lots) % 2n))
			expect(terms.least).toBe(minimumOf(terms.most, pledgedPerLot + (pledgedPerLot % 2n)))
			await e2e.activateBranch(context.genesis, YES)
			expect(await context.isActive()).toBe(true)
		})
})

// #1331: opening an auction late once let a buyer take REP before others could compete. The start of a branch cannot be
// refused, so it now opens the sale at any time, and one lot's share limits what each lot can bring.
describe('audit: branches started around the activation deadline', () => {
	const { e2e, fixture, forkWith, termsOf } = usePool(unit)
	const providers = [
		{ pledged: 1_000n * unit, commitment: 200n * unit, choice: YES },
		{ pledged: 1_000n * unit, commitment: 200n * unit, choice: NO },
	] as const

	test('whoever starts a branch last pays for every lot and gets at most the share of those lots', async () => {
		const context = await forkWith(providers, 10n * unit)
		await fixture.base.mockWindow.setTime(context.deadline - 100n)
		await e2e.startBranch(context.genesis, YES)
		const terms = await termsOf(await context.auctionOf())
		expect(terms).toMatchObject({ lots: 5n, closesAt: context.deadline, forSale: 1_000n * unit, most: 200n * unit })
		const auction = await repairAuctionControls(fixture, { forks: context.coordinator.address, parent: context.genesis, outcome: YES, deadline: context.deadline })
		const buyer = e2e.account(1)
		const cash = await e2e.cash(buyer.account.address)
		await expect(auction.bid(buyer, 1n, terms.most + 2n)).rejects.toThrow('Auction bid exceeds the REP share of one lot')
		await auction.bid(buyer, 1n, terms.most)
		await auction.finalize()
		expect(cash - (await e2e.cash(buyer.account.address))).toBe(terms.lot)
		// One of five lots sells a fifth of the REP. The other four fifths are burned.
		expect(await e2e.rep(context.child, auction.capital)).toBe(1_000n * unit + 200n * unit)
	})

	test.each([
		{ name: 'in the last second before', offset: -1n },
		{ name: 'exactly at', offset: 0n },
		{ name: '30 days after', offset: 30n * DAY },
	])('a branch started $name the activation deadline activates and burns its unsold REP', async ({ offset }) => {
		const context = await forkWith(providers, 10n * unit)
		const { owner, coordinator, genesis, child } = context
		await e2e.freeze(genesis)
		await writeContractAndWait(owner, () => owner.writeContract({ ...coordinator, functionName: 'prepareBranch', args: [genesis, BigInt(YES)], gas: BRANCH_GAS }))
		const mock = fixture.base.mockWindow
		const before = await context.supply()
		await mock.setTime(context.deadline + offset - 1n)
		await mock.requestRaw({ method: 'evm_setNextBlockTimestamp', params: [Number(context.deadline + offset)] })
		const hash = await writeContractAndWait(owner, () => owner.writeContract({ ...coordinator, functionName: 'startBranch', args: [genesis, BigInt(YES)], gas: BRANCH_GAS }))
		const { blockNumber } = await owner.getTransactionReceipt({ hash })
		expect((await owner.getBlock({ blockNumber })).timestamp).toBe(context.deadline + offset)
		const address = await context.auctionOf()
		expect((await termsOf(address)).closesAt).toBe(context.deadline)
		if (offset >= 0n) await expect(owner.simulateContract({ abi: auctionArtifact.abi, address, functionName: 'submitBid', args: [1n, 200n * unit, unit, 2n ** 64n] })).rejects.toThrow('Auction bidding window is closed')
		await e2e.activateBranch(genesis, YES)
		expect(await context.isActive()).toBe(true)
		expect(before - (await context.supply())).toBe(1_000n * unit)
		const ledger = { abi: ledgerArtifact.abi, address: await e2e.capital(child) }
		expect((await owner.readContract({ ...ledger, functionName: 'totals' })).slice(0, 2)).toEqual([1_000n * unit, 200n * unit])
		expect((await e2e.collateralStateTotals(child))[0]).toBe(5n * unit)
	})
})
