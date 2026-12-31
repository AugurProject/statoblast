import { describe, expect, test } from 'bun:test'
import { encodeFunctionData, parseAbi } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact,
} from '../../types/contractArtifact'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { openOracleSettle, wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { takeoverRequest } from '../../testSupport/simulator/utils/contracts/takeover'
import { approveToken } from '../../testSupport/simulator/utils/utilities'
import { capitalUnit as E, useCapitalTestFixture } from './securityPoolCapitalTestFixture'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'

const VESTING = 7_200n
const requestAbi = parseAbi(['function requestSecurityPoolPriceWithOperations(uint256 price,uint256 weth,uint256 bounty,uint256 inclusionDeadline,(uint32 gasLimit,uint256 minimumPrice,uint256 maximumPrice,uint48 deadline,(uint32 gasLimit,bytes data)[] operations) batch) payable returns(uint256)'])

describe('Statoblast: the reward clock follows the shortage it pays for', () => {
	const f = useCapitalTestFixture()
	const OWNER = 0
	const KEEPER = 2
	const started = (id: bigint) => f.client().readContract({ ...f.capital, functionName: 'liquidationStarted', args: [id] })
	const priceAt = async (price: bigint, time: bigint) => {
		await f.getAnvilWindowEthereum().setTime(time - 1n)
		await f.price(price)
		return (await f.client().getBlock()).timestamp
	}
	const seedDemand = (demand: bigint) => writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'seedDemand', args: [demand] }))
	/** The owner's 105 REP backs `100 / price` of a commitment of 100, so the shortage is the rest of the demand. */
	const prepare = async (demand: bigint, price: bigint) => {
		await f.fundOwners()
		await f.deposit(OWNER, 105n * E)
		const id = await f.authorize(OWNER, 100n * E)
		await f.deposit(KEEPER, 5_000n * E)
		await seedDemand(demand)
		await f.price(price)
		return { id, start: (await f.client().getBlock()).timestamp }
	}

	test('#2119 the age becomes the average over the whole shortage', async () => {
		// The first report leaves a shortage of 10, and the second raises it to 40.
		const { id, start } = await prepare(60n * E, 2n * E)
		expect(await started(id)).toBe(start)
		const later = await priceAt(5n * E, start + VESTING / 2n)
		expect(await started(id)).toBe(later - VESTING / 8n)
	})

	test('#2119 a better report keeps the clock, and so does a return to the earlier peak', async () => {
		const { id, start } = await prepare(60n * E, 2n * E)
		const deeper = await priceAt(5n * E, start + VESTING)
		const clock = deeper - VESTING / 4n
		expect(await started(id)).toBe(clock)
		const better = await priceAt(2n * E, deeper + 60n)
		expect(await started(id)).toBe(clock)
		await priceAt(5n * E, better + 400n)
		expect(await started(id)).toBe(clock)
	})

	test('#2119 the shortage keeps its age after the report that started it is no longer kept', async () => {
		const { id, start } = await prepare(60n * E, 2n * E)
		let last = start
		for (let report = 0; report < 33; report++) last = await priceAt(2n * E, last + 240n)
		const later = await priceAt(5n * E, last + 240n)
		expect(await started(id)).toBe(later - VESTING / 4n)
	})

	test('#2119 an old shortage counts for at most the full duration', async () => {
		const { id, start } = await prepare(60n * E, 2n * E)
		const later = await priceAt(5n * E, start + 100n * VESTING)
		expect(await started(id)).toBe(later - VESTING / 4n)
	})

	test('#2119 only shortage beyond the earlier peak starts at age zero', async () => {
		// The peak at 2.5 leaves a shortage of 20. A dip to 2 keeps 10 of it, and a price of 5 then raises it to 40.
		const { id, start } = await prepare(60n * E, (5n * E) / 2n)
		const dip = await priceAt(2n * E, start + 60n)
		const deeper = await priceAt(5n * E, dip + VESTING)
		expect(await started(id)).toBe(deeper - VESTING / 2n)
	})

	test('#2119 reports around one price cannot wear the clock down', async () => {
		const { id, start } = await prepare(60n * E, 5n * E)
		let last = await priceAt(5n * E, start + VESTING)
		expect(await started(id)).toBe(start)
		for (const price of [4n * E, 5n * E, 2n * E, (9n * E) / 2n, 3n * E, 5n * E]) last = await priceAt(price, last + 2n)
		expect(await started(id)).toBe(start)
	})

	test('#2119 a covered pool ends the shortage and clears every age', async () => {
		const { id, start } = await prepare(60n * E, 5n * E)
		const covered = await priceAt(E / 2n, start + VESTING)
		expect(await started(id)).toBe(0n)
		const restarted = await priceAt(2n * E, covered + 600n)
		expect(await started(id)).toBe(restarted)
		const deeper = await priceAt(5n * E, restarted + 1_200n)
		expect(await started(id)).toBe(deeper - 300n)
	})

	test('#2121 a report that covers demand exactly ends the shortage, so the next one starts at age zero', async () => {
		const { id, start } = await prepare(50n * E, 4n * E)
		expect(await started(id)).toBe(start)
		const covered = await priceAt(2n * E, start + VESTING)
		expect(await f.client().readContract({ ...f.commitments, functionName: 'healthyCommitment', args: [2n * E] })).toBe(50n * E)
		const restarted = await priceAt(4n * E, covered + 600n)
		expect(await started(id)).toBe(restarted)
	})

	test('#2119 a position that became short later keeps its own start when the shortage grows a little', async () => {
		await f.fundOwners()
		await f.deposit(OWNER, 105n * E)
		const first = await f.authorize(OWNER, 100n * E)
		await f.deposit(1, 210n * E)
		const second = await f.authorize(1, 100n * E)
		await seedDemand(160n * E)
		await f.price(2n * E)
		const start = (await f.client().getBlock()).timestamp
		expect(await started(second)).toBe(0n)
		const joined = await priceAt(5n * E, start + VESTING)
		// The shortage of 10 becomes 100. Rounding each position separately can lose a second.
		const pool = await started(first)
		expect(pool - (joined - VESTING / 10n)).toBeLessThanOrEqual(1n)
		expect(await started(second)).toBe(joined)
		await priceAt((51n * E) / 10n, joined + 600n)
		// The pool's clock moves but still counts from before the second position became short.
		expect(await started(first)).toBeGreaterThan(pool)
		expect(await started(first)).toBeLessThan(joined)
		expect(await started(second)).toBe(joined)
	})

	test('#2119 returned demand is not counted as shortage that aged', async () => {
		const { id, start } = await prepare(60n * E, 2n * E)
		// Demand of 55 leaves half of the first shortage. The next report raises the shortage to 35.
		await seedDemand(55n * E)
		const later = await priceAt(5n * E, start + VESTING)
		expect(await started(id)).toBe(later - VESTING / 7n)
	})

	test('#2119 earlier payouts still count after the clock moves', async () => {
		const { id, start } = await prepare(100n * E, 2n * E)
		const take = async (commitment: bigint) => writeContractAndWait(f.client(KEEPER), async () => f.client(KEEPER).sendTransaction(await takeoverRequest(f.client(KEEPER), f.capital.address, id, commitment, 0n, 5_000n * E)))
		await f.getAnvilWindowEthereum().setTime(start + VESTING / 2n)
		await take(25n * E)
		const terms = () => f.client().readContract({ ...f.commitments, functionName: 'liquidationTerms', args: [id] })
		const paid = (await terms())[4]
		expect(paid).toBeGreaterThan(0n)
		await priceAt(20n * E, start + VESTING)
		expect(await started(id)).toBeGreaterThan(start)
		expect((await terms())[4]).toBe(paid)
	})

	test('#2119 after a large payout, a much deeper fall pays nothing until the clock catches up', async () => {
		const { id, start } = await prepare(100n * E, (14n * E) / 10n)
		const take = async (commitment: bigint) => {
			const before = (await f.position(id)).rep
			await f.takeOver(KEEPER, id, commitment, 0n, 5_000n * E)
			return before - (await f.position(id)).rep
		}
		await f.getAnvilWindowEthereum().setTime(start + VESTING)
		expect(await take(52n * E)).toBeGreaterThan(50n * E)
		await priceAt(4n * E, start + VESTING + 60n)
		expect(await take(5n * E)).toBe(0n)
		await f.getAnvilWindowEthereum().advanceTime(VESTING / 2n)
		expect(await take(5n * E)).toBeGreaterThan(0n)
	})
})

describe('Statoblast: a negligible shortage does not age the reward for a later fall', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	/** REP the only provider loses when a takeover rides in a deep report, two hours after a report at the edge of the sold capacity. */
	const lossAfterDeepReport = async (soldPpm: bigint) => {
		const [owner, keeper] = [fixture.owner(), fixture.other()]
		const capital = { abi: capitalArtifact.abi, address: fixture.underwriterLedger }
		const index = { abi: indexArtifact.abi, address: await owner.readContract({ ...capital, functionName: 'commitmentIndex' }) }
		const account = () => owner.readContract({ ...capital, functionName: 'ownerAccount', args: [owner.account.address] })
		const principal = async () => {
			const { freeAttoRep, positionId } = await account()
			return freeAttoRep + (await owner.readContract({ ...index, functionName: 'accountOf', args: [positionId] })).rep
		}
		const shortage = async () => {
			const price = await owner.readContract({ ...index, functionName: 'repairPrice' })
			return (await owner.readContract({ ...capital, functionName: 'demandRawCollateral' })) - (await owner.readContract({ ...index, functionName: 'healthyCommitment', args: [price] }))
		}
		await fixture.refreshPrice()
		const pledged = await owner.readContract({ ...capital, functionName: 'requiredRep', args: [100n * unit, 10_000n] })
		await fixture.deposit(pledged)
		await fixture.authorize(100n * unit)
		const { positionId } = await account()
		await fixture.refreshPrice(fixture.base.questionId, (125n * unit) / 100n)
		const capacity = await owner.readContract({ ...capital, functionName: 'remainingActiveCapacity' })
		await fixture.mint((capacity * soldPpm) / 1_000_000n)
		// This price uses up the safety buffer. With the capacity sold out, the pool is short by less than 0.01.
		await fixture.refreshPrice(fixture.base.questionId, (15_627n * unit) / 10_000n)
		const firstShortage = await shortage()

		await fixture.base.mockWindow.advanceTime(VESTING)
		await fixture.deposit(5_000n * unit, keeper)
		const feed = { abi: feedArtifact.abi, address: await keeper.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'priceFeed', args: [fixture.base.genesisUniverse] }) }
		await wrapWeth(keeper, 10n * unit)
		await approveToken(keeper, await keeper.readContract({ ...feed, functionName: 'weth' }), feed.address)
		await approveToken(keeper, await keeper.readContract({ ...feed, functionName: 'reputationToken' }), feed.address)
		const liquidationEpoch = BigInt((await owner.readContract({ ...index, functionName: 'liquidationTerms', args: [positionId] }))[7])
		const bounds = { maximumOwnerPrincipal: 10n ** 30n, maximumOwnerCommitment: 10n ** 30n, expectedTargetHealthFactorBps: 10_000n, expectedAcceptedPriceEpoch: 0n, liquidationEpoch }
		const data = encodeFunctionData({ abi: capitalArtifact.abi, functionName: 'takeOverWithBounds', args: [positionId, 100n * unit, 0n, 10n ** 30n, bounds] })
		const batch = { gasLimit: 3_100_000n, minimumPrice: 0n, maximumPrice: 10n * unit, deadline: (await keeper.getBlock()).timestamp + 2_000n, operations: [{ gasLimit: 3_000_000n, data }] }
		const bounty = 3n * (await keeper.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' }))
		const before = await principal()
		await writeContractAndWait(keeper, () => keeper.writeContract({ abi: requestAbi, address: feed.address, functionName: 'requestSecurityPoolPriceWithOperations', args: [(1_719n * unit) / 1_000n, 10n * unit, bounty, 2n ** 256n - 1n, batch], value: bounty }))
		const report = await keeper.readContract({ ...feed, functionName: 'pendingReportId' })
		await fixture.base.mockWindow.advanceTime(481n)
		await openOracleSettle(owner, report)
		expect(await keeper.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(1n)
		expect((await owner.readContract({ ...index, functionName: 'accountOf', args: [positionId] })).commitment).toBeLessThan(100n * unit)
		return { firstShortage, pledged, loss: before - (await principal()) }
	}

	test('#2119 with the capacity sold out, a deep report pays almost nothing at once', async () => {
		const { firstShortage, pledged, loss } = await lossAfterDeepReport(1_000_000n)
		expect(firstShortage).toBeGreaterThan(0n)
		expect(firstShortage).toBeLessThan(unit / 100n)
		expect(loss).toBeLessThan(pledged / 200n)
	})

	test('#2119 the same report pays only the reporter fee when no shortage came before it', async () => {
		const { firstShortage, pledged, loss } = await lossAfterDeepReport(999_000n)
		expect(firstShortage).toBeLessThanOrEqual(0n)
		expect(loss).toBeLessThan(pledged / 1_000n)
	})
})
