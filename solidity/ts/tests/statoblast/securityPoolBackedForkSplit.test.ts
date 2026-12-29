import { describe, expect, test } from 'bun:test'
import {
	ReputationToken_ReputationToken as tokenArtifact,
	statoblast_factories_SecurityPoolFactory_SecurityPoolFactory as factoryArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact,
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact,
} from '../../types/contractArtifact'
import { writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { MAX_UINT256 } from '../../testSupport/simulator/utils/constants'
import { getInfraContractAddresses } from '../../testSupport/simulator/utils/contracts/deployStatoblast'
import { wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { manipulatePriceOracle } from '../../testSupport/simulator/utils/contracts/statoblastTestUtils'
import { getRepTokenAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { approveToken, getChildUniverseId } from '../../testSupport/simulator/utils/utilities'
import { BRANCH_GAS, createE2E, INVALID, NO, WEEK, YES } from '../auditE2EHarness'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'

// Fork collateral follows the commitment REP backs at the last accepted price. Before #2123 it followed nominal
// commitment, so an underbacked provider took collateral from the branch the backed providers chose.
describe('Statoblast: fork collateral follows backed commitment', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	const e2e = createE2E(fixture)
	const root = fixture.base.genesisUniverse
	const owner = () => fixture.owner()
	const time = async (timestamp: bigint) => {
		if ((await e2e.mock().getTime()) < timestamp) await e2e.mock().setTime(timestamp)
	}
	const capital = async (universe: bigint) => ({ abi: capitalArtifact.abi, address: await e2e.capital(universe) })
	const report = async (universe: bigint, price: bigint) => {
		await writeContractAndWait(owner(), () => owner().writeContract({ abi: factoryArtifact.abi, address: getInfraContractAddresses().securityPoolFactory, functionName: 'ensurePriceFeed', args: [fixture.securityPool, universe], gas: 4_000_000n }))
		const feed = await owner().readContract({ ...e2e.securityPool(), functionName: 'priceFeed', args: [universe] })
		await manipulatePriceOracle(owner(), e2e.mock(), feed, price, 300n * unit)
	}
	/** A funded account other than the pool owner. */
	const provider = async (index: number) => {
		const client = e2e.account(index)
		await writeContractAndWait(owner(), () => owner().writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(root), functionName: 'transfer', args: [client.account.address, 6_000n * unit] }))
		await wrapWeth(client, 1_000n * unit)
		return client
	}
	const deposit = async (client: WriteClient, rep: bigint) => {
		const target = await capital(root)
		await approveToken(client, getRepTokenAddress(root), target.address)
		await writeContractAndWait(client, () => client.writeContract({ ...target, functionName: 'deposit', args: [rep] }))
	}
	const commit = async (client: WriteClient, commitment: bigint) => {
		const target = await capital(root)
		await writeContractAndWait(client, () => client.writeContract({ ...target, functionName: 'setCommitment', args: [commitment] }))
	}
	const forkUnrelated = async (universe: bigint) => {
		await e2e.forkOn(owner(), universe, await e2e.unrelatedQuestion(`Unrelated fork of ${universe}`))
		await e2e.migrateWalletRep(owner(), universe, universe === root ? 900_000n * unit : 40_000n * unit, [INVALID, YES, NO])
	}
	const position = async (universe: bigint, client: WriteClient) => {
		const target = await capital(universe)
		const index = await owner().readContract({ ...target, functionName: 'commitmentIndex' })
		const { positionId } = await owner().readContract({ ...target, functionName: 'ownerAccount', args: [client.account.address] })
		const { rep, commitment, queued, targetCommitment, maxHealthyPrice } = await owner().readContract({ abi: indexArtifact.abi, address: index, functionName: 'accountOf', args: [positionId] })
		return { rep, commitment, queued, targetCommitment, maxHealthyPrice }
	}
	const status = async (parent: bigint, outcome: number) => owner().readContract({ ...(await e2e.coordinator()), functionName: 'getBranchStatus', args: [getChildUniverseId(parent, outcome)] })
	const carried = async (parent: bigint, outcome: number) => (await status(parent, outcome)).parentCash
	/** All branches and the locked remainder divide the fork's cash exactly. */
	const expectConserved = async (parent: bigint) => {
		const target = await e2e.coordinator()
		const [, , cash] = await owner().readContract({ ...target, functionName: 'forks', args: [parent] })
		const locked = await owner().readContract({ ...target, functionName: 'lockedForkCash', args: [parent] })
		let total = 0n
		for (const outcome of [INVALID, YES, NO]) total += await carried(parent, outcome)
		expect(total).toBeLessThanOrEqual(cash)
		expect(total + locked).toBe(cash)
		return { cash, locked }
	}
	/** Recomputes every branch from the documented I-BRANCH-CASH formula. */
	const expectFormula = async (parent: bigint, choices: readonly { client: WriteClient; outcome: number }[]) => {
		const [, commitment, cash, , , , , frozenBacked] = await owner().readContract({ ...(await e2e.coordinator()), functionName: 'forks', args: [parent] })
		const source = await capital(parent)
		const chosen = await Promise.all(
			choices.map(async ({ client, outcome }) => {
				const { rep, commitment: nominal } = await position(parent, client)
				return { outcome, nominal, backed: await owner().readContract({ ...source, functionName: 'backedCommitment', args: [rep, nominal] }) }
			}),
		)
		const sum = (values: readonly bigint[]) => values.reduce((total, value) => total + value, 0n)
		const nominalOf = (entries: typeof chosen) => sum(entries.map(entry => entry.nominal))
		const backedOf = (entries: typeof chosen) => sum(entries.map(entry => entry.backed))
		const larger = (left: bigint, right: bigint) => (left > right ? left : right)
		const smaller = (left: bigint, right: bigint) => (left < right ? left : right)
		const backing = larger(frozenBacked, backedOf(chosen))
		const own = (nominal: bigint, backed: bigint) => {
			if (commitment <= cash) return (cash * nominal) / commitment
			return backing >= cash ? (cash * backed) / backing : backed + ((cash - backing) * (nominal - backed)) / (commitment - backing)
		}
		// The security multiplier is 2x, so the limit is 1.2 per unit of commitment.
		expect(await owner().readContract({ ...source, functionName: 'securityMultiplierBps' })).toBe(20_000n)
		const limit = (amount: bigint) => (amount * 12n) / 10n
		for (const outcome of [INVALID, YES, NO]) {
			const branch = chosen.filter(entry => entry.outcome === outcome)
			const nominal = nominalOf(branch)
			const share = own(nominal, backedOf(branch))
			const total = own(nominalOf(chosen), backedOf(chosen))
			const expected = nominal === 0n ? 0n : larger(share, smaller((cash * share) / total, larger(limit(backedOf(branch)), smaller(limit(nominal), (cash * nominal) / nominalOf(chosen)))))
			expect(await carried(parent, outcome)).toBe(expected)
		}
	}
	const childAuction = async (parent: bigint, outcome: number) => ({ abi: auctionArtifact.abi, address: (await status(parent, outcome)).repairAuction })
	/** One bidder funds every lot at the backing floor of `price`. Returns the lots offered. */
	const sellRepair = async (parent: bigint, outcome: number, bidder: WriteClient, price: bigint) => {
		const child = getChildUniverseId(parent, outcome)
		const auction = await childAuction(parent, outcome)
		await report(child, price)
		await writeContractAndWait(owner(), () => owner().writeContract({ ...auction, functionName: 'open' }))
		const [lots, floor, grid] = await Promise.all((['targetLots', 'minimumCollateralAttoRepPerLot', 'repGrid'] as const).map(functionName => owner().readContract({ ...auction, functionName })))
		if (lots === undefined || floor === undefined || grid === undefined) throw new Error('Auction terms missing')
		await approveToken(bidder, await e2e.collateral(), auction.address)
		await writeContractAndWait(bidder, () => bidder.writeContract({ ...auction, functionName: 'submitBid', args: [lots, ((floor + grid - 1n) / grid) * grid, MAX_UINT256, MAX_UINT256] }))
		await time((await owner().readContract({ ...(await e2e.coordinator()), functionName: 'getForkRecapitalizationDeadline', args: [parent] })) - 3_000n)
		await report(child, price)
		return lots
	}
	const childCash = async (universe: bigint) => (await e2e.collateralStateTotals(universe))[0]

	/** The owner backs 200 in full with 4,000 REP. The other provider backed 200 with 422 REP before the REP price fell. */
	const underbackedPool = async (price: bigint) => {
		const other = await provider(1)
		await deposit(owner(), 4_000n * unit)
		await deposit(other, 422n * unit)
		await report(root, unit)
		await commit(owner(), 200n * unit)
		await commit(other, 200n * unit)
		await fixture.mint(200n * unit, fixture.secondQuestionId)
		if (price !== unit) await report(root, price)
		return other
	}

	test.each([{ price: 4n }, { price: 9n }])('at price $price the auction refills the branch of the backed provider after the underbacked one dissents', async ({ price }) => {
		const other = await underbackedPool(price * unit)
		const bidder = await provider(2)
		await forkUnrelated(root)
		const before = await position(root, other)
		expect(before).toMatchObject({ rep: 422n * unit, commitment: 200n * unit })
		await e2e.choose(owner(), root, YES)
		await e2e.choose(other, root, NO)
		// Only the split changes. The position moves with its nominal commitment, which also sizes price reports.
		expect(await position(getChildUniverseId(root, NO), other)).toEqual(before)
		expect((await status(root, NO)).chosenCommitment).toBe(200n * unit)
		const child = await e2e.startBranch(root, YES)
		const dissent = await e2e.startBranch(root, NO)
		const [exposure] = await owner().readContract({ ...(await e2e.coordinator()), functionName: 'repairAuctionExposure', args: [dissent] })
		expect(exposure).toBeGreaterThanOrEqual(200n * unit)
		const backed = (422n * unit) / 2n / price
		const taken = await carried(root, NO)
		expect(taken).toBeLessThanOrEqual((200n * unit * backed) / (200n * unit + backed))
		expect(taken).toBeGreaterThan((200n * unit * backed * 95n) / 100n / (200n * unit + backed))
		await expectConserved(root)
		await sellRepair(root, YES, bidder, price * unit)
		await e2e.activateBranch(root, YES)
		await e2e.activateBranch(root, NO)
		expect(await childCash(child)).toBe(200n * unit)
	})

	test('a dissenter that backs less than the pool minimum takes only its backed share', async () => {
		const other = await provider(1)
		await deposit(owner(), 400n * unit)
		await deposit(other, (169n * unit) / 10n)
		await report(root, unit)
		await commit(owner(), 10n * unit)
		await commit(other, 8n * unit)
		await fixture.mint(9n * unit, fixture.secondQuestionId)
		await report(root, 9n * unit)
		await forkUnrelated(root)
		await e2e.choose(owner(), root, YES)
		await e2e.choose(other, root, NO)
		await expectConserved(root)
		await e2e.startAndActivateBranch(root, YES)
		await e2e.startAndActivateBranch(root, NO)
		// Nominal commitment left 5 of 9 here. The missing part is below one auction lot.
		expect(await childCash(getChildUniverseId(root, YES))).toBeGreaterThan((82n * unit) / 10n)
	})

	test.each([{ chooser: 'backed' as const }, { chooser: 'underbacked' as const }])('the $chooser provider still carries all collateral when the other abstains', async ({ chooser }) => {
		const other = await underbackedPool(9n * unit)
		await forkUnrelated(root)
		await e2e.choose(chooser === 'backed' ? owner() : other, root, YES)
		expect(await carried(root, YES)).toBe(200n * unit)
		expect((await expectConserved(root)).locked).toBe(0n)
		await e2e.startAndActivateBranch(root, YES)
		expect(await childCash(getChildUniverseId(root, YES))).toBe(200n * unit)
	})

	test('an expired price still weighs the split and an unanimous choice carries everything', async () => {
		const other = await underbackedPool(4n * unit)
		await time((await e2e.mock().getTime()) + 2n * WEEK)
		expect(await owner().readContract({ ...(await capital(root)), functionName: 'isPriceValid' })).toBe(false)
		await forkUnrelated(root)
		await e2e.choose(owner(), root, YES)
		const snapshot = await e2e.mock().anvilSnapshot()
		await e2e.choose(other, root, NO)
		expect(await carried(root, NO)).toBeLessThan(42n * unit)
		await e2e.startAndActivateBranch(root, YES)
		await e2e.startAndActivateBranch(root, NO)
		await e2e.mock().anvilRevert(snapshot)
		await e2e.choose(other, root, YES)
		expect(await carried(root, YES)).toBe(200n * unit)
	})

	test('backed commitment in a short pool carries at most its own size and the unbacked rest follows unbacked commitment', async () => {
		const other = await provider(1)
		await deposit(owner(), 600n * unit)
		await report(root, unit)
		await commit(owner(), 200n * unit)
		await fixture.mint(200n * unit, fixture.secondQuestionId)
		await report(root, 5n * unit)
		// The pool backs about 60 of 200. A fresh provider commits 20 fully backed.
		await deposit(other, 215n * unit)
		await commit(other, 20n * unit)
		await forkUnrelated(root)
		await e2e.choose(owner(), root, YES)
		await e2e.choose(other, root, NO)
		expect(await carried(root, NO)).toBe(20n * unit)
		await expectConserved(root)
	})

	test('a pool without spare commitment splits by nominal commitment', async () => {
		const other = await provider(1)
		await deposit(owner(), 4_000n * unit)
		await deposit(other, 300n * unit)
		await report(root, unit)
		await commit(owner(), 100n * unit)
		await commit(other, 100n * unit)
		await fixture.mint(200n * unit, fixture.secondQuestionId)
		await report(root, 10n * unit)
		await forkUnrelated(root)
		await e2e.choose(owner(), root, YES)
		await e2e.choose(other, root, NO)
		expect([await carried(root, YES), await carried(root, NO)]).toEqual([100n * unit, 100n * unit])
		await expectConserved(root)
	})

	test('unbacked commitment does not raise the carried limit above the nominal share', async () => {
		const weak = await provider(1)
		const stronger = await provider(2)
		await deposit(owner(), 4_200n * unit)
		await deposit(weak, 215n * unit)
		await deposit(stronger, 1_200n * unit)
		await report(root, unit)
		for (const client of [owner(), weak, stronger]) await commit(client, 100n * unit)
		await fixture.mint(100n * unit, fixture.secondQuestionId)
		await report(root, 20n * unit)
		await forkUnrelated(root)
		await e2e.choose(weak, root, YES)
		await e2e.choose(stronger, root, NO)
		// REP backs about 5 and 30 of the two commitments. By own share alone No would carry about 85, for REP worth 60.
		expect(await carried(root, NO)).toBe(50n * unit)
		await expectConserved(root)
	})

	test('a universe without an accepted price splits by nominal commitment and activates', async () => {
		const other = await underbackedPool(unit)
		await forkUnrelated(root)
		await e2e.choose(owner(), root, YES)
		await e2e.choose(other, root, YES)
		const child = await e2e.startAndActivateBranch(root, YES)
		expect(await owner().readContract({ ...(await capital(child)), functionName: 'acceptedPrice' })).toBe(0n)
		await forkUnrelated(child)
		await e2e.choose(owner(), child, YES)
		await e2e.choose(other, child, NO)
		expect([await carried(child, YES), await carried(child, NO)]).toEqual([100n * unit, 100n * unit])
		await expectConserved(child)
		await e2e.startAndActivateBranch(child, YES)
		await e2e.startAndActivateBranch(child, NO)
	})

	// Auction lots stay a separate position until claimed. Claimed after the freeze they join REP that was spare at the freeze.
	test.each([{ claimed: 'before the price falls' as const }, { claimed: 'after the freeze' as const }])('a second fork activates every branch when auction lots are claimed $claimed', async ({ claimed }) => {
		const dissenter = await provider(1)
		const bidder = await provider(2)
		await deposit(owner(), 4_000n * unit)
		await deposit(dissenter, 1_000n * unit)
		await deposit(bidder, 3_000n * unit)
		await report(root, unit)
		await commit(owner(), 200n * unit)
		await commit(dissenter, 100n * unit)
		await commit(bidder, 100n * unit)
		await fixture.mint(400n * unit, fixture.secondQuestionId)
		await forkUnrelated(root)
		await e2e.choose(owner(), root, YES)
		await e2e.choose(bidder, root, YES)
		await e2e.choose(dissenter, root, NO)
		const child = await e2e.startBranch(root, YES)
		await sellRepair(root, YES, bidder, unit)
		await e2e.activateBranch(root, YES)
		const target = await capital(child)
		const claim = () => writeContractAndWait(owner(), () => owner().writeContract({ ...target, functionName: 'claimRepairAuctionBids', args: [[1n]], gas: BRANCH_GAS }))
		if (claimed === 'before the price falls') await claim()
		await report(child, 4n * unit)
		await forkUnrelated(child)
		await e2e.freeze(child)
		if (claimed === 'after the freeze') await claim()
		await e2e.choose(owner(), child, YES)
		await e2e.choose(bidder, child, NO)
		await expectConserved(child)
		await expectFormula(child, [
			{ client: owner(), outcome: YES },
			{ client: bidder, outcome: NO },
		])
		await e2e.startAndActivateBranch(child, YES)
		await e2e.startAndActivateBranch(child, NO)
		const { cash, locked } = await expectConserved(child)
		expect(locked).toBeLessThanOrEqual(1n)
		expect((await childCash(getChildUniverseId(child, YES))) + (await childCash(getChildUniverseId(child, NO)))).toBe(cash - locked)
	})

	test.each([{ seed: 7n }, { seed: 23n }, { seed: 91n }])('mixed backing, choices and abstention never carry more than the cash (seed $seed)', async ({ seed }) => {
		let state = seed
		const draw = (limit: bigint) => {
			state = (state * 48_271n) % 2_147_483_647n
			return state % limit
		}
		const providers = [owner(), await provider(1), await provider(2), await provider(3)]
		let commitment = 0n
		for (const client of providers) await deposit(client, (230n + draw(1_500n)) * unit + draw(unit))
		await report(root, unit)
		for (const client of providers) {
			const amount = (20n + draw(80n)) * unit + draw(unit)
			await commit(client, amount)
			commitment += amount
		}
		await fixture.mint((commitment * (30n + draw(60n))) / 100n, fixture.secondQuestionId)
		let snapshot = await e2e.mock().anvilSnapshot()
		for (const price of [2n, 6n, 40n]) {
			await report(root, price * unit + draw(unit))
			await forkUnrelated(root)
			const choices: { client: WriteClient; outcome: number }[] = []
			for (const client of providers) {
				const outcome = [INVALID, YES, NO, undefined][Number(draw(4n))]
				if (outcome === undefined) continue
				await e2e.choose(client, root, outcome)
				choices.push({ client, outcome })
				await expectConserved(root)
				await expectFormula(root, choices)
			}
			await e2e.mock().anvilRevert(snapshot)
			snapshot = await e2e.mock().anvilSnapshot()
		}
	})
})
