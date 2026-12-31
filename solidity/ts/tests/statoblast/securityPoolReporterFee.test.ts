import { describe, expect, test } from 'bun:test'
import { decodeEventLog, zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { securityPoolTakeoverSource } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { takeoverRequest } from '../../testSupport/simulator/utils/contracts/takeover'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { capitalUnit as E, useCapitalTestFixture } from './securityPoolCapitalTestFixture'

const SOURCE = 0
const SECOND_SOURCE = 1
const KEEPER = 2
const REPORTER = 3
const PLEDGE = 105n * E
const MAXIMUM_FEE = (PLEDGE * 200n) / 10_000n

describe('Statoblast: reporter fee', () => {
	const f = useCapitalTestFixture()
	const address = (offset: number) => f.client(offset).account.address
	const reportedBy = (offset: number, budget: bigint) => writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'setReporter', args: [address(offset), budget] }))
	const setDemand = (demand: bigint) => writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'seedDemand', args: [demand] }))
	/** Every source pledges 105 REP to 100 collateral, so a price of 2 makes the whole pledge the maximum payout. */
	const prepare = async (budget: bigint, { reporter = REPORTER, sources = [SOURCE] } = {}) => {
		await f.fundOwners()
		const ids: bigint[] = []
		for (const source of sources) {
			await f.deposit(source, PLEDGE)
			ids.push(await f.authorize(source, 100n * E))
		}
		await f.deposit(KEEPER, 1_000n * E)
		await setDemand(100n * E * BigInt(sources.length))
		await reportedBy(reporter, budget)
		await f.price(2n * E)
		const started = (await f.client().getBlock()).timestamp
		const [id] = ids
		if (id === undefined) throw new Error('Expected a position')
		return { id, ids, started }
	}
	/** Mines the takeover exactly `elapsed` seconds after the shortage started. */
	const takeAt = async (receiver: number, id: bigint, commitment: bigint, time: bigint) => {
		const client = f.client(receiver)
		await f.getAnvilWindowEthereum().setTime(time - 1n)
		const hash = await writeContractAndWait(client, async () => client.sendTransaction(await takeoverRequest(client, f.capital.address, id, commitment, 0n, 1_000n * E)))
		const receipt = await client.waitForTransactionReceipt({ hash })
		const fees = receipt.logs.flatMap(log => {
			if (log.address.toLowerCase() !== f.capital.address.toLowerCase()) return []
			const event = decodeEventLog({ abi: f.capital.abi, topics: log.topics, data: log.data })
			return event.eventName === 'ReporterFeePaid' ? [event.args] : []
		})
		return fees
	}
	const free = async (offset: number) => (await f.owner(offset)).freeAttoRep
	const terms = (id: bigint) => f.client().readContract({ ...f.commitments, functionName: 'liquidationTerms', args: [id] })
	const reward = async (id: bigint) => PLEDGE - (await f.position(id)).rep

	test.each([1n, 3600n, 7200n])('another keeper pays the reporter its fee as withdrawable REP after %s seconds', async elapsed => {
		const { id, started } = await prepare(1_000n * E)
		const fees = await takeAt(KEEPER, id, 100n * E, started + elapsed)
		expect(fees).toEqual([{ sourceId: id, reporter: address(REPORTER), amountAttoRep: await free(REPORTER) }])
		const fee = await free(REPORTER)
		expect(fee).toBeGreaterThanOrEqual(MAXIMUM_FEE - 1n)
		expect(fee).toBeLessThanOrEqual(MAXIMUM_FEE)
		const keeper = await f.position((await f.owner(KEEPER)).positionId)
		// The fee comes out of the maximum, so it does not raise a fully vested payout.
		const paid = elapsed === 7200n ? PLEDGE : (PLEDGE * elapsed) / 7200n + MAXIMUM_FEE
		const keeperPrincipal = keeper.rep + (await free(KEEPER)) - 1_000n * E
		expect(keeperPrincipal + fee).toBeGreaterThanOrEqual(paid - 2n)
		expect(keeperPrincipal + fee).toBeLessThanOrEqual(paid)
		// All REP is still accounted for and the reporter can leave with its fee.
		const remaining = (await f.position(id)).rep + (await free(SOURCE))
		expect(keeperPrincipal + fee + remaining).toBe(PLEDGE)
		await writeContractAndWait(f.client(REPORTER), () => f.client(REPORTER).writeContract({ ...f.capital, functionName: 'withdrawPrincipal', args: [fee, address(REPORTER)] }))
		expect(await free(REPORTER)).toBe(0n)
	})

	test('a reporter that takes over the position keeps the fee with its reward', async () => {
		const { id, started } = await prepare(1_000n * E, { reporter: KEEPER })
		expect(await takeAt(KEEPER, id, 100n * E, started + 1n)).toEqual([])
		const paid = await reward(id)
		const expected = MAXIMUM_FEE + PLEDGE / 7200n
		expect(paid).toBeGreaterThanOrEqual(expected - 2n)
		expect(paid).toBeLessThanOrEqual(expected)
		expect((await f.position((await f.owner(KEEPER)).positionId)).rep + (await free(KEEPER))).toBe(1_000n * E + paid)
	})

	test('one budget caps the fee across every position the report exposed', async () => {
		const budget = 3n * E
		const { ids, started } = await prepare(budget, { sources: [SOURCE, SECOND_SOURCE] })
		const [first, second] = ids
		if (first === undefined || second === undefined) throw new Error('Expected two positions')
		await takeAt(KEEPER, first, 100n * E, started + 10n)
		const firstFee = await free(REPORTER)
		expect(firstFee).toBeGreaterThanOrEqual(MAXIMUM_FEE - 1n)
		expect((await terms(second)).slice(5, 7)).toEqual([address(REPORTER), budget - firstFee])
		await takeAt(KEEPER, second, 100n * E, started + 20n)
		const spent = await free(REPORTER)
		expect(spent).toBeGreaterThanOrEqual(budget - 1n)
		expect(spent).toBeLessThanOrEqual(budget)
	})

	test('early partial fills share the fee', async () => {
		const { id, started } = await prepare(1_000n * E)
		let last = 0n
		for (const [index, commitment] of [10n * E, 10n * E, 20n * E].entries()) {
			const elapsed = 600n * BigInt(index + 1)
			await takeAt(KEEPER, id, commitment, started + elapsed)
			const total = await free(REPORTER)
			expect(total).toBeGreaterThan(last)
			last = total
			expect(await reward(id)).toBe((await terms(id)).paidAttoRep)
			expect(await reward(id)).toBeLessThanOrEqual((PLEDGE * (elapsed + 144n)) / 7200n)
		}
		expect(last).toBeLessThanOrEqual(MAXIMUM_FEE)
	})

	test.each([
		{ name: 'one early fill', early: [{ commitment: 25n * E, elapsed: 12n }] },
		{
			name: 'three early fills',
			early: [
				{ commitment: 10n * E, elapsed: 600n },
				{ commitment: 10n * E, elapsed: 1200n },
				{ commitment: 20n * E, elapsed: 1800n },
			],
		},
	])('$name and a last fill at full reward pay the reporter no more than its share', async ({ early }) => {
		const { id, started } = await prepare(1_000n * E)
		for (const { commitment, elapsed } of early) await takeAt(KEEPER, id, commitment, started + elapsed)
		const earned = await free(REPORTER)
		const allowance = (await terms(id)).reporterBudgetAttoRep
		expect(earned + allowance).toBe(MAXIMUM_FEE)
		await takeAt(KEEPER, id, (await f.position(id)).commitment, started + 7200n)
		expect((await terms(id)).liquidation).toBe(0n)
		// The last fill alone would owe 2% of what is left, so without the limit the total would pass the share.
		const total = await free(REPORTER)
		expect(total).toBeLessThanOrEqual(MAXIMUM_FEE)
		expect(total).toBeGreaterThanOrEqual(MAXIMUM_FEE - 1n)
	})

	test('a worse price in the same shortage cannot raise the fee above 2% of the starting pledge', async () => {
		const { id, started } = await prepare(1_000n * E)
		await takeAt(KEEPER, id, 25n * E, started + 12n)
		await f.price(4n * E)
		await takeAt(KEEPER, id, (await f.position(id)).commitment, started + 7200n)
		const total = await free(REPORTER)
		expect(total).toBeGreaterThanOrEqual(MAXIMUM_FEE - 1n)
		expect(total).toBeLessThanOrEqual(MAXIMUM_FEE)
	})

	test('an owner that funded the report earns nothing from its own position', async () => {
		const { id, started } = await prepare(1_000n * E, { reporter: SOURCE })
		expect(await takeAt(KEEPER, id, 100n * E, started + 3600n)).toEqual([])
		expect(await reward(id)).toBe(PLEDGE / 2n)
		expect(await free(SOURCE)).toBe(0n)
	})

	test('a later report in the same shortage neither takes over nor refills the budget', async () => {
		const { id, started } = await prepare(E)
		await reportedBy(KEEPER, 50n * E)
		await f.getAnvilWindowEthereum().advanceTime(600n)
		await f.price(3n * E)
		expect((await terms(id)).slice(5, 7)).toEqual([address(REPORTER), E])
		await takeAt(KEEPER, id, 100n * E, started + 1200n)
		expect(await free(REPORTER)).toBeGreaterThan(0n)
	})

	test('a new shortage credits the report that started it', async () => {
		const { id } = await prepare(E)
		await f.price(E)
		expect((await terms(id)).slice(5, 7)).toEqual([zeroAddress, 0n])
		await reportedBy(KEEPER, 2n * E)
		await f.price(2n * E)
		expect((await terms(id)).slice(5, 7)).toEqual([address(KEEPER), 2n * E])
	})

	test.each([1n, 2n, 3n, 4n])('random reports and fills keep all REP and stay inside both fee limits: seed %s', async seed => {
		const { ids } = await prepare(2n * E, { sources: [SOURCE, SECOND_SOURCE] })
		await f.deposit(REPORTER, 1_000n * E)
		let state = seed
		const pick = (size: bigint) => {
			state = (state * 6364136223846793005n + 1442695040888963407n) % 2n ** 64n
			return (state >> 33n) % size
		}
		const owners = [SOURCE, SECOND_SOURCE, KEEPER, REPORTER]
		/** All REP the owners hold, checked against the ledger's own counter and its token balance. */
		const principal = async () => {
			let total = 0n
			let idle = 0n
			for (const offset of owners) {
				const account = await f.owner(offset)
				idle += account.freeAttoRep
				total += account.freeAttoRep + (account.positionId === 0n ? 0n : (await f.position(account.positionId)).rep)
			}
			expect(await f.client().readContract({ ...f.capital, functionName: 'totalFreeAttoRep' })).toBe(idle)
			expect(await f.client().readContract({ ...f.token, functionName: 'balanceOf', args: [f.capital.address] })).toBe(total)
			return total
		}
		const deposited = await principal()
		const latestReport = () => f.client().readContract({ ...f.commitments, functionName: 'latestObservationEpoch' })
		const isShortAt = async (price: bigint) => (await f.client().readContract({ ...f.commitments, functionName: 'healthyCommitment', args: [price] })) < 200n * E
		// The report that started the shortage. It or a position's own later start keys the limits, even if a deeper report moves the clock.
		let shortageReport = await latestReport()
		let lastPrice = 2n * E
		const budgets = new Map([[shortageReport, 2n * E]])
		const reportFees = new Map<bigint, bigint>()
		const clockFees = new Map<string, bigint>()
		let fills = 0
		let feeFills = 0
		for (let step = 0; step < 24; step++) {
			const now = (await f.client().getBlock()).timestamp
			if (pick(4n) === 0n) {
				const budget = pick(4n) * E
				await reportedBy(owners[Number(pick(4n))] ?? REPORTER, budget)
				// A price of 1 ends the shortage, and any other price starts one or continues it.
				const nextPrice = (1n + pick(4n)) * E
				await f.price(nextPrice)
				const report = await latestReport()
				budgets.set(report, budget)
				if ((await isShortAt(nextPrice)) && !(await isShortAt(lastPrice))) shortageReport = report
				lastPrice = nextPrice
				continue
			}
			const id = ids[Number(pick(2n))] ?? 0n
			const source = await f.position(id)
			const before = await terms(id)
			if (before.liquidationEpoch === 0n || source.commitment === 0n) continue
			const start = before.liquidationEpoch > shortageReport ? before.liquidationEpoch : shortageReport
			const startingPledge = source.rep + before.paidAttoRep
			const receiver = pick(3n) === 0n ? REPORTER : KEEPER
			const commitment = pick(3n) === 0n ? source.commitment : 1n * E + pick(source.commitment)
			let fees: Awaited<ReturnType<typeof takeAt>>
			try {
				fees = await takeAt(receiver, id, commitment, now + 2n + pick(1500n))
			} catch (error) {
				// The receiver’s own REP limit rejects some random fills. Any other failure, such as an underflow, is a bug.
				if (!String(error).includes('Receiver collateral insufficient')) throw error
				expect(await principal()).toBe(deposited)
				continue
			}
			fills++
			const after = await terms(id)
			// A reporter that receives the position emits no event, but its fee still uses up both limits.
			const spent = fees.map(({ amountAttoRep }) => amountAttoRep)
			if (after.liquidation !== 0n) {
				const used = before.reporterBudgetAttoRep - after.reporterBudgetAttoRep
				if (before.reporter === address(receiver)) {
					expect(fees).toEqual([])
					spent.push(used)
				} else expect(used).toBe(spent[0] ?? 0n)
			}
			for (const { reporter } of fees) expect(reporter).toBe(before.reporter)
			for (const amountAttoRep of spent) {
				if (amountAttoRep !== 0n) feeFills++
				expect(amountAttoRep).toBeGreaterThanOrEqual(0n)
				const clock = `${id}:${start}`
				clockFees.set(clock, (clockFees.get(clock) ?? 0n) + amountAttoRep)
				reportFees.set(start, (reportFees.get(start) ?? 0n) + amountAttoRep)
				expect(clockFees.get(clock)).toBeLessThanOrEqual((startingPledge * 200n) / 10_000n)
				expect(reportFees.get(start)).toBeLessThanOrEqual(budgets.get(start) ?? 0n)
			}
			expect(await principal()).toBe(deposited)
		}
		expect(fills).toBeGreaterThan(0)
		expect(feeFills).toBeGreaterThan(0)
	})

	test('the shared quote matches the ledger to the last unit', async () => {
		const { id, started } = await prepare(E)
		const elapsed = 1234n
		const position = await f.position(id)
		const quote = securityPoolTakeoverSource(
			{
				conservativePrice: 2n * E,
				securityMultiplierBps: await f.client().readContract({ ...f.capital, functionName: 'securityMultiplierBps' }),
				totalCommitmentRawCollateral: 100n * E,
				demandRawCollateral: 100n * E,
				economics: { minimumCommitmentRawCollateral: await f.client().readContract({ ...f.capital, functionName: 'minimumCommitmentRawCollateral' }) },
			},
			{ ...position, liquidationTerms: [2n * E, 2n * E, 0n], liquidationElapsed: elapsed, takeoverRewardPaidAttoRep: 0n, reporterBudget: { reporter: address(REPORTER), attoRep: E } },
			address(KEEPER),
		)
		await takeAt(KEEPER, id, quote.maximumTakeoverCommitment, started + elapsed)
		expect(await free(REPORTER)).toBe(quote.maximumReporterFee)
		expect(quote.maximumReporterFee).toBe(E)
		expect(await reward(id)).toBe(quote.maximumPayout)
	})
})
