import { shareOutcome } from '@zoltar/statoblast-shared/statoblast/shareToken'
import { readOwnerCollateral } from '../testSupport/capitalLens'
import { describe, expect, test } from 'bun:test'
import { statoblast_questions_QuestionLedger_QuestionLedger as ledger, statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capital, statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auction } from '../types/contractArtifact'
import { leftoverRepOf } from '../testSupport/leftoverRep'
import { lockedForkCash } from '../testSupport/lockedForkCash'
import { writeContractAndWait } from '../testSupport/simulator/utils/clients'
import { wrapWeth } from '../testSupport/simulator/utils/contracts/statoblast'
import { getChildUniverseId } from '../testSupport/simulator/utils/utilities'
import { MAX_UINT256, BURN_ADDRESS, DAY } from '../testSupport/simulator/utils/constants'
import { addressString } from '../testSupport/simulator/utils/bigint'
import { BRANCH_GAS, createE2E, NO, OUTCOMES, YES } from './forkLifecycleHarness'
import { accountingModel } from './protocolAccountingModel'
import { repairAuctionControls } from './statoblast/securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from './statoblast/securityPoolFixture'

test('the model rejects duplicate commitments and locks the cash no child receives', () => {
	const model = accountingModel(0n, 1n)
	model.underwrite('a', 100n, 2n)
	model.underwrite('b', 100n, 1n)
	model.mint(9n, 11n)
	expect(() =>
		model.fork(
			0n,
			new Map([
				[1n, ['a']],
				[2n, ['a']],
			]),
		),
	).toThrow('Missing accounting entry')
	model.fork(0n, new Map([[1n, ['a']]]))
	expect(() => model.redeem(0n, 9n, 1n)).toThrow('Frozen collateral state')
	expect(model.redeem(1n, 9n, 11n)).toBe(5n)
	expect(() => model.redeem(1n, 9n, 1n)).toThrow('Claim exceeds entitlement')
	// Half of the pledged REP chose. The rest exceeds what its commitment may carry.
	expect(model.locked(0n)).toBe(6n)
	expect(model.custody()).toEqual({ settlement: 6n, fees: 1n, traderDelta: -7n })
})

test('the model shares unsold REP by commitment, keeps the rounding dust and burns only what nobody can receive', () => {
	const model = accountingModel(0n, 1n)
	for (const [owner, rep, commitment] of [
		['a', 50n, 20n],
		['b', 100n, 10n],
		['c', 50n, 10n],
		['d', 51n, 10n],
	] as const)
		model.underwrite(owner, rep, commitment)
	model.mint(9n, 40n)
	model.fork(
		0n,
		new Map([
			[1n, ['a', 'b', 'c']],
			[2n, []],
		]),
	)
	expect(model.activate(1n)).toEqual({ burned: 0n })
	expect(['a', 'b', 'c', 'd'].map(owner => model.position(1n, owner).rep)).toEqual([75n, 112n, 62n, 0n])
	expect(model.capital(1n).rep).toBe(251n)
	expect(model.activate(2n)).toEqual({ burned: 251n })
	expect(model.capital(2n).rep).toBe(0n)
	// The dust and the pledge of an owner who stays away are shared again in the next fork.
	model.fork(1n, new Map([[3n, ['b', 'c']]]))
	expect(model.unsold(3n)).toBe(77n)
	model.activate(3n)
	expect(['b', 'c'].map(owner => model.position(3n, owner).rep)).toEqual([150n, 100n])
	expect(model.capital(3n).rep).toBe(251n)
})

test.each([
	{ multiplier: 20_000n, cash: 100n, carried: 100n },
	{ multiplier: 20_000n, cash: 309n, carried: 240n },
	{ multiplier: 20_000n, cash: 400n, carried: 240n },
	{ multiplier: 13_000n, cash: 200n, carried: 156n },
	{ multiplier: 13_000n, cash: 320n, carried: 160n },
])('a half-chosen fork carries $carried of $cash at multiplier $multiplier', ({ multiplier, cash, carried }) => {
	const model = accountingModel(0n, 1n, undefined, multiplier)
	for (const owner of ['a', 'b']) model.underwrite(owner, 1_000n, 200n)
	model.mint(9n, cash)
	model.fork(0n, new Map([[1n, ['a']]]))
	expect(model.cash(1n)).toBe(carried)
	expect(model.locked(0n)).toBe(cash - carried)
})

test.each([{ name: 'a backed owner against a thin one', choices: [4_000n, 422n], cash: 200n, carried: [180n, 19n] }])('chosen branches split cash by pledged REP: $name', ({ choices, cash, carried }) => {
	const model = accountingModel(0n, 1n)
	for (const [index, rep] of choices.entries()) model.underwrite(`${index}`, rep, 200n)
	model.mint(9n, cash)
	model.fork(0n, new Map(choices.map((_, index) => [BigInt(index + 1), [`${index}`]])))
	expect(choices.map((_, index) => model.cash(BigInt(index + 1)))).toEqual(carried)
})

describe('Protocol accounting across Zoltar and Statoblast', () => {
	const fee = unit / 1000n
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n, minimumPurchaseFeeRawCollateral: fee })
	const chain = createE2E(fixture)
	for (const seed of [17n, 42n])
		test(`two questions, repair, sibling migrations and staggered claims (seed ${seed})`, async () => {
			let state = seed
			const draw = (limit: bigint) => {
				state = (state * 48271n) % 2147483647n
				return state % limit
			}
			const { genesisUniverse: root, questionId: first } = fixture.base
			const questions = [first, fixture.secondQuestionId]
			const owner = fixture.owner()
			const trader = fixture.other()
			const idle = chain.account(2)
			const bidder = chain.account(3)
			const late = chain.account(4)
			const forker = chain.account(6)
			const coordinator = await chain.coordinator()
			const settlement = await chain.settlement()
			const initialCash = await chain.cash(trader.account.address)
			const model = accountingModel(root, fee)
			const reconcile = async () => {
				const expected = model.custody()
				expect(await chain.cash(settlement)).toBe(expected.settlement + expected.fees)
				expect(await chain.cash(coordinator.address)).toBe(0n)
				expect((await chain.cash(trader.account.address)) - initialCash).toBe(expected.traderDelta)
			}
			const verifyClaimLedger = async (id: bigint) => {
				const address = await chain.capital(id)
				const { rep, commitment } = model.capital(id)
				expect(await chain.rep(id, address)).toBe(rep)
				expect((await owner.readContract({ abi: capital.abi, address, functionName: 'totals' })).slice(0, 2)).toEqual([rep, commitment])
				expect((await chain.collateralStateTotals(id))[0]).toBe(model.cash(id))
				await reconcile()
			}
			const redeem = async (id: bigint, q: bigint, amount: bigint) => {
				const address = await chain.poolOf(q, id)
				await writeContractAndWait(trader, () => trader.writeContract({ abi: ledger.abi, address, functionName: 'redeemCompleteSet', args: [amount, 0n, MAX_UINT256], gas: BRANCH_GAS }))
				model.redeem(id, q, amount)
				for (const outcome of OUTCOMES) expect(await chain.shareBalance(trader.account.address, id, outcome, q)).toBe(model.shares(id, q))
				await verifyClaimLedger(id)
			}
			const migrate = async (source: bigint, targets: number[]) => {
				const rep = model.capital(source).rep
				const ids = targets.map(outcome => getChildUniverseId(source, outcome))
				expect(await chain.rep(source, await chain.capital(source))).toBe(0n)
				expect(await owner.readContract({ ...chain.zoltar(), functionName: 'getMigrationRepBalanceAttoRep', args: [coordinator.address, source] })).toBe(rep)
				expect(await owner.readContract({ ...chain.zoltar(), functionName: 'getChildMigrationRepAmountsAttoRep', args: [coordinator.address, source, ids] })).toEqual(ids.map(() => rep))
				for (const q of questions) {
					for (const id of ids) await chain.materialize(await chain.poolOf(q, source), id)
					for (const outcome of OUTCOMES) {
						await chain.migrateShares(trader, source, outcome, targets, q)
						await expect(trader.simulateContract({ ...chain.shares(q), functionName: 'migrate', args: [source, shareOutcome(outcome), targets.map(BigInt)] })).rejects.toThrow('ShareToken has no new shares to migrate')
						for (const id of ids) expect(await chain.shareBalance(trader.account.address, id, outcome, q)).toBe(model.shares(id, q))
					}
				}
				for (const id of ids) await verifyClaimLedger(id)
			}
			const freeze = async (id: bigint) => {
				const initiator = id === root ? owner : forker
				const supply = await chain.supply(id)
				const divisor = await owner.readContract({ ...chain.zoltar(), functionName: 'forkThresholdDivisor' })
				const burn = await owner.readContract({ ...chain.zoltar(), functionName: 'forkBurnDivisor' })
				const threshold = (supply + divisor - 1n) / divisor
				await chain.forkOn(initiator, id, await chain.unrelatedQuestion(`Accounting fork ${id}`))
				await chain.freeze(id)
				// The freeze moves the pool's pledged REP into its Zoltar migration balance.
				expect(await chain.supply(id)).toBe(supply - threshold - model.capital(id).rep)
				expect(await owner.readContract({ ...chain.zoltar(), functionName: 'getMigrationRepBalanceAttoRep', args: [initiator.account.address, id] })).toBe(threshold - threshold / burn)
				return supply - threshold / burn
			}
			await fixture.prepare()
			await fixture.deposit(1000n * unit, idle)
			await fixture.authorize(200n * unit, idle)
			for (const provider of [owner, idle]) model.underwrite(provider.account.address, 1000n * unit, 200n * unit)
			const extra = draw(unit) + 1n
			const split = (6n + draw(8n)) * unit
			for (const [q, amount] of [
				[first, split + extra],
				[fixture.secondQuestionId, 20n * unit + 2n - split],
			] as const) {
				await fixture.mint(amount, q)
				model.mint(q, amount)
				await verifyClaimLedger(root)
			}
			await redeem(root, first, extra)
			const burnAddress = addressString(BURN_ADDRESS)
			const beforeBurn = await chain.cash(burnAddress)
			expect(await chain.cash(fixture.underwriterLedger)).toBe(0n)
			const childSupply = await freeze(root)
			await chain.choose(owner, root, YES)
			// The other provider's branch is never started, so its half stays reserved in settlement.
			await chain.choose(idle, root, NO)
			const child = await chain.startBranch(root, YES)
			const unstarted = getChildUniverseId(root, NO)
			model.fork(
				root,
				new Map([
					[child, [owner.account.address]],
					[unstarted, [idle.account.address]],
				]),
			)
			const controls = await repairAuctionControls(fixture, { forks: coordinator.address, parent: root, outcome: YES, deadline: (await owner.readContract({ ...coordinator, functionName: 'getForkSchedule', args: [root] })).activationDeadline })
			// All REP that chose No is for sale in the Yes branch.
			expect(model.unsold(child)).toBe(1000n * unit)
			expect(await chain.rep(child, coordinator.address)).toBe(model.unsold(child))
			// Both seeds leave a deficit of 10 ETH plus 1 attoETH, split over ten lots.
			const lot = unit + 1n
			expect(await owner.readContract({ abi: auction.abi, address: controls.auction, functionName: 'lotRawCollateral' })).toBe(lot)
			const bids = []
			for (const [sender, lots, limit] of [
				[bidder, 3n + draw(3n), 10n * unit],
				[late, seed % 2n === 0n ? 8n : 2n, 12n * unit],
			] as const) {
				await wrapWeth(sender, 20n * unit)
				const before = await chain.cash(sender.account.address)
				const { id } = await controls.bid(sender, lots, limit)
				bids.push({ sender, owner: sender.account.address, id, lots, limit, before })
			}
			expect(await chain.cash(controls.auction)).toBe(bids.reduce((total, bid) => total + bid.lots * lot, 0n))
			const result = model.repair(child, lot, bids)
			const beforeClose = await chain.cash(burnAddress)
			await controls.finalize()
			// Whatever the auction did not sell belongs to the owner who chose Yes, so no REP is burned.
			const unsold = model.unsold(child)
			expect(model.activate(child)).toEqual({ burned: 0n })
			expect(await leftoverRepOf(owner, controls.capital, owner.account.address)).toBe(unsold)
			expect((await chain.cash(burnAddress)) - beforeClose).toBe(result.surplus)
			expect(await chain.supply(child)).toBe(childSupply)
			expect(await chain.rep(child, coordinator.address)).toBe(0n)
			const [repPerLot, filledLots] = await owner.readContract({ abi: auction.abi, address: controls.auction, functionName: 'clearing' })
			expect([filledLots * lot, filledLots * repPerLot]).toEqual([result.gross, result.sold])
			for (const bid of bids) {
				const filled = result.fills.get(bid.owner) ?? 0n
				if (filled < bid.lots) await writeContractAndWait(bid.sender, () => bid.sender.writeContract({ abi: auction.abi, address: controls.auction, functionName: 'refundBid', args: [bid.id, bid.owner] }))
				expect(await chain.cash(bid.owner)).toBe(bid.before - filled * lot)
			}
			expect(await chain.cash(controls.auction)).toBe(0n)
			await migrate(root, [YES])
			await chain.migrateWalletRep(forker, root, 700000n * unit, [YES])
			const grandSupply = await freeze(child)
			await chain.choose(owner, child, YES)
			for (const bid of bids) {
				await writeContractAndWait(bid.sender, () => bid.sender.writeContract({ abi: capital.abi, address: controls.capital, functionName: 'claimRepairAuctionBids', args: [[bid.id]] }))
				if (bid.owner === bidder.account.address) await chain.choose(bidder, child, NO)
			}
			const left = await chain.startAndActivateBranch(child, YES)
			const right = await chain.startAndActivateBranch(child, NO)
			model.fork(
				child,
				new Map([
					[left, [owner.account.address]],
					[right, [bidder.account.address]],
				]),
			)
			for (const id of [left, right]) {
				expect(model.activate(id)).toEqual({ burned: 0n })
				expect(model.capital(id).rep).toBe(model.capital(child).rep)
				expect(await chain.supply(id)).toBe(grandSupply)
			}
			await migrate(child, [YES, NO])
			for (const id of [left, right]) {
				const address = await chain.capital(id)
				for (const provider of [owner, idle, bidder, late]) {
					const holder = provider.account.address
					const { rep, commitment } = model.position(id, holder)
					expect((await readOwnerCollateral(owner, address, holder)).slice(0, 2)).toEqual([rep, commitment])
				}
			}
			if (draw(2n)) questions.reverse()
			for (const q of questions) {
				const amount = model.shares(root, q)
				const part = draw(amount - 1n) + 1n
				for (const id of [left, right]) {
					await redeem(id, q, part)
					await redeem(id, q, amount - part)
				}
			}
			for (const source of [root, child]) {
				// The model also counts the raw unit each of the two branches can lose to rounding.
				const dust = model.locked(source) - (await lockedForkCash(owner, coordinator.address, source, source === root ? [child, unstarted] : [left, right]))
				expect(dust >= 0n && dust <= 2n).toBe(true)
			}
			expect(model.custody().settlement).toBe(model.cash(unstarted) + model.locked(root) + model.locked(child))
			let distributed = 0n
			for (const provider of [owner, idle]) {
				const address = provider.account.address
				const before = await chain.cash(address)
				await writeContractAndWait(provider, () => provider.writeContract({ abi: capital.abi, address: fixture.underwriterLedger, functionName: 'claimEarnings', args: [address] }))
				distributed += (await chain.cash(address)) - before
			}
			// Every fee has left settlement, and only the cash that backs claims remains.
			expect(await chain.cash(settlement)).toBe(model.custody().settlement)
			expect(distributed + (await chain.cash(burnAddress)) - beforeBurn).toBe(model.custody().fees + result.surplus)
		})
	test('reporter escrow and winning shares settle independently in the same child', async () => {
		const { genesisUniverse: root, questionId: q, mockWindow, questionData } = fixture.base
		const owner = fixture.owner()
		const trader = fixture.other()
		const source = fixture.poolFor(q).questionLedger
		const reporters = await chain.reporterLedger()
		const model = accountingModel(root, fee)
		await fixture.prepare()
		model.underwrite(owner.account.address, 1000n * unit, 200n * unit)
		await fixture.mint(10n * unit)
		model.mint(q, 10n * unit)
		await mockWindow.setTime(questionData.endTime + 1n)
		// With two funded outcomes and one winner deposit below the cap,
		// the smaller side funds a 60% reward and a 40% burn.
		const winning = 30000n * unit
		const losing = 25000n * unit
		const winner = chain.account(2)
		expect(await chain.deposit(winner, source, YES, winning)).toBe(winning)
		expect(await chain.deposit(chain.account(3), source, NO, losing)).toBe(losing)
		const escrow = winning + losing
		expect(await chain.rep(root, reporters)).toBe(escrow)
		const leaves = await chain.lineageLeaves([await chain.gameOf(source)], YES)
		await chain.forkOn(chain.account(6), root, q)
		await chain.choose(owner, root, YES)
		const child = await chain.startAndActivateBranch(root, YES)
		model.fork(root, new Map([[child, [owner.account.address]]]))
		const { pool, game } = await chain.materialize(source, child)
		expect(await chain.rep(root, reporters)).toBe(0n)
		expect(await chain.rep(child, reporters)).toBe(escrow)
		const supply = await chain.supply(child)
		const paid = await chain.claimInherited(owner, pool, YES, leaves)
		expect(paid).toBe(winning + (losing * 3n) / 5n)
		expect(await chain.rep(child, winner.account.address)).toBe(paid)
		expect(await chain.supply(child)).toBe(supply - (escrow - paid))
		expect(await chain.gameBalance(game)).toBe(0n)
		expect(await chain.rep(child, reporters)).toBe(0n)
		for (const outcome of OUTCOMES) await chain.migrateShares(trader, root, outcome, [YES])
		await mockWindow.advanceTime(3n * DAY + 1n)
		expect(await chain.redeemShares(trader, pool)).toEqual({ cash: model.redeem(child, q, 10n * unit), rep: 0n })
		const held = model.custody()
		expect(await chain.cash(await chain.settlement())).toBe(held.settlement + held.fees)
		expect(await chain.redeemShares(trader, pool)).toEqual({ cash: 0n, rep: 0n })
	})
})
