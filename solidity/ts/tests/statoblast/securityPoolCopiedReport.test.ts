import { describe, expect, test } from 'bun:test'
import { getOpenOracleGameTuple, getOpenOracleHelperTuple } from '@zoltar/open-oracle-shared/openOracle/openOracle'
import { encodeFunctionData, zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_openOracle_OpenOracle_OpenOracle as oracleArtifact,
	statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as commitmentArtifact,
} from '../../types/contractArtifact'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { MAX_UINT256, TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { getInfraContractAddresses } from '../../testSupport/simulator/utils/contracts/deployStatoblast'
import { loadOpenOracleEventState, openOracleSettle, wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { approveToken } from '../../testSupport/simulator/utils/utilities'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'

const SHORTAGE_PRICE = 4n * unit
const CHALLENGE_SECONDS = 480n
const REPORT_COLLATERAL = 10n * unit

describe('Statoblast: a copied price report', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })

	/** The owner's 400 REP cannot back 100 sold collateral at a price of 4. Nobody is in liquidation yet. */
	const prepare = async () => {
		await fixture.prepare(400n * unit, 100n * unit)
		await fixture.mint(100n * unit)
		await fixture.base.mockWindow.advanceTime(7201n)
		const reader = fixture.owner()
		const capital = { abi: capitalArtifact.abi, address: fixture.underwriterLedger }
		const feed = { abi: feedArtifact.abi, address: await reader.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'priceFeed', args: [fixture.base.genesisUniverse] }) }
		const [weth, rep] = [await reader.readContract({ ...feed, functionName: 'weth' }), await reader.readContract({ ...feed, functionName: 'reputationToken' })]
		const reporters = [TEST_ADDRESSES[1], TEST_ADDRESSES[2], TEST_ADDRESSES[3]].map(address => createWriteClient(fixture.base.mockWindow, address))
		for (const reporter of reporters) {
			await wrapWeth(reporter, 2n * REPORT_COLLATERAL)
			await approveToken(reporter, weth, feed.address)
			await approveToken(reporter, rep, feed.address)
		}
		const [honest, copier, third] = reporters
		if (honest === undefined || copier === undefined || third === undefined) throw new Error('Expected three reporters')
		const { positionId } = await reader.readContract({ ...capital, functionName: 'ownerAccount', args: [reader.account.address] })
		const commitments = { abi: commitmentArtifact.abi, address: await reader.readContract({ ...capital, functionName: 'commitmentIndex' }) }
		const bounty = 3n * (await reader.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' }))
		const open = async (reporter: WriteClient, price = SHORTAGE_PRICE) => {
			await writeContractAndWait(reporter, () => reporter.writeContract({ ...feed, functionName: 'requestSecurityPoolPrice', args: [price, REPORT_COLLATERAL, bounty, MAX_UINT256], value: bounty }))
			return reader.readContract({ ...feed, functionName: 'pendingReportId' })
		}
		/** Opens a report whose attached takeover accepts nothing less than one attoREP of reward. */
		const openWithTakeover = async (reporter: WriteClient) => {
			await fixture.deposit(3_000n * unit, reporter)
			const deadline = (await reader.getBlock()).timestamp + 1_000n
			const bounds = { maximumOwnerPrincipal: 4_000n * unit, maximumOwnerCommitment: 100n * unit, expectedTargetHealthFactorBps: 10_000n, expectedAcceptedPriceEpoch: 0n, expectedSourceBatch: 0n }
			const data = encodeFunctionData({ abi: capitalArtifact.abi, functionName: 'takeOverWithBounds', args: [positionId, 100n * unit, 1n, 3_000n * unit, bounds] })
			const batch = { gasLimit: 3_100_000n, minimumPrice: SHORTAGE_PRICE, maximumPrice: SHORTAGE_PRICE, deadline, operations: [{ gasLimit: 3_000_000n, data }] }
			await writeContractAndWait(reporter, () => reporter.writeContract({ ...feed, functionName: 'requestSecurityPoolPriceWithOperations', args: [SHORTAGE_PRICE, REPORT_COLLATERAL, bounty, MAX_UINT256, batch], value: bounty }))
			return reader.readContract({ ...feed, functionName: 'pendingReportId' })
		}
		/** Mines one plain report from each reporter in the same block, in this order. */
		const openTogether = async (first: WriteClient, second: WriteClient) => {
			const { requestRaw } = fixture.base.mockWindow
			const data = encodeFunctionData({ ...feed, functionName: 'requestSecurityPoolPrice', args: [SHORTAGE_PRICE, REPORT_COLLATERAL, bounty, MAX_UINT256] })
			await requestRaw({ method: 'evm_setAutomine', params: [false] })
			try {
				for (const { account } of [first, second]) await requestRaw({ method: 'eth_sendTransaction', params: [{ from: account.address, to: feed.address, data, value: `0x${bounty.toString(16)}`, gas: '0x7a1200' }] })
				await requestRaw({ method: 'evm_mine', params: [] })
			} finally {
				await requestRaw({ method: 'evm_setAutomine', params: [true] })
			}
			const last = await reader.readContract({ ...feed, functionName: 'pendingReportId' })
			const sponsors = await Promise.all([last - 1n, last].map(id => reader.readContract({ ...feed, functionName: 'reportCandidates', args: [id] })))
			expect(sponsors.map(([sponsor]) => sponsor)).toEqual([first.account.address, second.account.address])
			return [last - 1n, last] as const
		}
		const settle = (id: bigint) => openOracleSettle(reader, id)
		const dispute = async (disputer: WriteClient, id: bigint, price: bigint) => {
			const { game, helper } = (await loadOpenOracleEventState(reader, id)).latest
			const oracle = getInfraContractAddresses().openOracle
			await wrapWeth(disputer, game.currentAmount1 * 3n)
			await approveToken(disputer, weth, oracle)
			await approveToken(disputer, rep, oracle)
			const amount = (game.currentAmount1 * game.multiplier) / 100n
			await writeContractAndWait(disputer, () => disputer.writeContract({ abi: oracleArtifact.abi, address: oracle, functionName: 'dispute', args: [id, amount, (amount * price) / unit, disputer.account.address, false, false, getOpenOracleGameTuple(game), getOpenOracleHelperTuple(helper), [0n, 0n, 0n, 0n]] }))
		}
		const terms = async () => {
			const [, , , , , reporter, budget] = await reader.readContract({ ...commitments, functionName: 'liquidationTerms', args: [positionId] })
			return { reporter, budget }
		}
		const outcome = (id: bigint) => reader.readContract({ ...feed, functionName: 'reportOutcome', args: [id] })
		const ownerAccount = (owner: WriteClient) => reader.readContract({ ...capital, functionName: 'ownerAccount', args: [owner.account.address] })
		const pledged = async (owner: WriteClient) => {
			const account = await ownerAccount(owner)
			return account.positionId === 0n ? 0n : (await reader.readContract({ ...commitments, functionName: 'accountOf', args: [account.positionId] })).rep
		}
		return { honest, copier, third, open, openTogether, openWithTakeover, dispute, settle, terms, outcome, pledged }
	}
	const wait = (seconds: bigint) => fixture.base.mockWindow.advanceTime(seconds)

	test('settling a copy first neither takes the reporter fee nor defeats the attached takeover', async () => {
		const { honest, copier, open, openWithTakeover, settle, terms, outcome, pledged } = await prepare()
		const original = await openWithTakeover(honest)
		await wait(12n)
		const copy = await open(copier)
		await wait(CHALLENGE_SECONDS + 1n)
		await settle(copy)
		const { reporter, budget } = await terms()
		expect(reporter).toBe(copier.account.address)
		expect(budget).toBeGreaterThan(0n)
		await settle(original)
		// The copy already set a newer price, so the original is still rejected as a price.
		expect(await outcome(original)).toBe(2n)
		// Its sponsor takes the position in the same transaction and keeps the whole fee, plus a few seconds of reward.
		expect(await pledged(honest)).toBeGreaterThan(3_000n * unit + budget)
		expect(await pledged(honest)).toBeLessThan(3_001n * unit + budget)
	})

	test('the sponsor of the earliest report keeps the fee in any settlement order', async () => {
		const { honest, copier, third, open, settle, terms } = await prepare()
		const first = await open(honest)
		await wait(12n)
		const second = await open(third)
		await wait(12n)
		const copy = await open(copier)
		await wait(CHALLENGE_SECONDS + 1n)
		await settle(copy)
		const { budget } = await terms()
		await settle(first)
		expect(await terms()).toEqual({ reporter: honest.account.address, budget })
		// This one is also older than the copy, but not older than the report that already claimed the fee.
		await settle(second)
		expect(await terms()).toEqual({ reporter: honest.account.address, budget })
	})

	test('an earlier claim gives way to a still earlier report', async () => {
		const { honest, copier, third, open, settle, terms } = await prepare()
		const first = await open(honest)
		await wait(12n)
		const second = await open(third)
		await wait(12n)
		const copy = await open(copier)
		await wait(CHALLENGE_SECONDS + 1n)
		await settle(copy)
		await settle(second)
		expect((await terms()).reporter).toBe(third.account.address)
		await settle(first)
		expect((await terms()).reporter).toBe(honest.account.address)
	})

	// At a price of 2 the pool is only short at the conservative price, so nobody is liquidated yet.
	test.each([2n * unit, (3n * unit) / 2n])('an in-between report at %s cannot shield the copy', async decoyPrice => {
		const { honest, copier, open, settle, terms } = await prepare()
		const original = await open(honest)
		await wait(12n)
		const decoy = await open(copier, decoyPrice)
		await wait(12n)
		const copy = await open(copier)
		await wait(CHALLENGE_SECONDS + 1n)
		await settle(decoy)
		expect((await terms()).reporter).toBe(zeroAddress)
		await settle(copy)
		expect((await terms()).reporter).toBe(copier.account.address)
		await settle(original)
		expect((await terms()).reporter).toBe(honest.account.address)
	})

	test('a copy in the same block cannot take the fee by settling first', async () => {
		const { honest, copier, openTogether, settle, terms, outcome } = await prepare()
		const [original, copy] = await openTogether(honest, copier)
		await wait(CHALLENGE_SECONDS + 1n)
		await settle(copy)
		expect((await terms()).reporter).toBe(copier.account.address)
		await settle(original)
		expect(await outcome(original)).toBe(1n)
		expect((await terms()).reporter).toBe(honest.account.address)
	})

	// At a price just inside the dispute tolerance the original still counts as the same evidence.
	test.each([SHORTAGE_PRICE, (SHORTAGE_PRICE * 101n) / 100n])('delaying the original with a dispute at %s does not win the fee', async price => {
		const { honest, copier, open, dispute, settle, terms, outcome } = await prepare()
		const original = await open(honest)
		await wait(12n)
		const copy = await open(copier)
		await wait(100n)
		await dispute(copier, original, price)
		await wait(CHALLENGE_SECONDS - 90n)
		await settle(copy)
		expect((await terms()).reporter).toBe(copier.account.address)
		await wait(100n)
		await settle(original)
		// The dispute made it the newer price, which does not cost its sponsor the fee.
		expect(await outcome(original)).toBe(1n)
		expect((await terms()).reporter).toBe(honest.account.address)
	})

	test('an early report whose price had to be corrected does not take the fee from a correct one', async () => {
		const { honest, copier, third, open, dispute, settle, terms } = await prepare()
		const wrong = await open(copier, 6n * unit)
		await wait(12n)
		const correct = await open(honest)
		await wait(100n)
		await dispute(third, wrong, SHORTAGE_PRICE)
		await wait(CHALLENGE_SECONDS - 90n)
		await settle(correct)
		await wait(100n)
		await settle(wrong)
		expect((await terms()).reporter).toBe(honest.account.address)
	})

	test.each([
		{ name: 'a report that showed no shortage', price: (3n * unit) / 2n, late: 0n },
		{ name: 'a report of a much milder shortage', price: (22n * unit) / 10n, late: 0n },
		{ name: 'a report settled after its price expired', price: SHORTAGE_PRICE, late: 800n },
	])('$name earns nothing from a later report', async ({ price, late }) => {
		const { honest, copier, open, settle, terms } = await prepare()
		const original = await open(honest, price)
		await wait(12n)
		const copy = await open(copier)
		await wait(CHALLENGE_SECONDS + 1n)
		await settle(copy)
		const before = await terms()
		await wait(late)
		await settle(original)
		expect(await terms()).toEqual(before)
		expect(before.reporter).toBe(copier.account.address)
	})
})
