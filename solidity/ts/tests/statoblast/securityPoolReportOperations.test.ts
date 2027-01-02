import { describe, expect, test } from 'bun:test'
import { decodeEventLog, encodeFunctionData, keccak256, hexToBytes, toHex, type Hex } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact, statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact, statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact } from '../../types/contractArtifact'
import { readOwnerCollateral } from '../../testSupport/capitalLens'
import { MAX_UINT256, TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { createWriteClient, writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { approveToken } from '../../testSupport/simulator/utils/utilities'
import { loadOpenOracleEventState, openOracleSettle, openOracleSettleWithGasPrice, wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { getRepTokenAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { reportTakeover, reportTakeovers } from '../../testSupport/simulator/utils/contracts/takeover'
import { getOpenOracleGameTuple, getOpenOracleHelperTuple } from '@zoltar/open-oracle-shared/openOracle/openOracle'
import { getInfraContractAddresses } from '../../testSupport/simulator/utils/contracts/deployStatoblast'
import { ReputationToken_ReputationToken as tokenArtifact, statoblast_openOracle_OpenOracle_OpenOracle as oracleArtifact } from '../../types/contractArtifact'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'
import { buildSecurityPoolPriceRequest, buildSecurityPoolPriceTakeoverRequest, loadSecurityPoolPriceSnapshot } from '@zoltar/statoblast-shared/statoblast/securityPool'

// At this price the owner's 400 REP no longer backs its 100 ETH of sold commitment.
// The report starts the liquidation, so the takeover at settlement moves only part of that commitment.
const price = 4n * unit
const funding = 10n * unit

describe('Statoblast: takeovers attached to a price report', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	const capital = () => ({ abi: capitalArtifact.abi, address: fixture.underwriterLedger })
	const prepare = async (sponsorAttoRep = 3000n * unit, addSources?: () => Promise<void>) => {
		await fixture.prepare(400n * unit, 100n * unit)
		await fixture.mint(100n * unit)
		await addSources?.()
		await fixture.base.mockWindow.advanceTime(3601n)
		const sponsor = fixture.other()
		await fixture.deposit(sponsorAttoRep, sponsor)
		const address = await sponsor.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'priceFeed', args: [fixture.base.genesisUniverse] })
		const feed = { abi: feedArtifact.abi, address }
		await wrapWeth(sponsor, funding)
		await approveToken(sponsor, await sponsor.readContract({ ...feed, functionName: 'weth' }), address)
		await approveToken(sponsor, await sponsor.readContract({ ...feed, functionName: 'reputationToken' }), address)
		const { positionId } = await sponsor.readContract({ ...capital(), functionName: 'ownerAccount', args: [fixture.owner().account.address] })
		// Enough for the highest callback gas that the feed accepts.
		const bounty = 4n * (await sponsor.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' }))
		const deadline = (await sponsor.getBlock()).timestamp + 1_000n
		const terms = { positionId, commitment: 100n * unit, minimumPrice: price, maximumPrice: price, deadline }
		return { sponsor, feed, bounty, terms }
	}
	const load = (sponsor: ReturnType<typeof fixture.other>) => loadSecurityPoolPriceSnapshot({ client: sponsor, securityPool: fixture.securityPool, owner: sponsor.account.address, universeId: fixture.base.genesisUniverse })
	const sdkRequest = (snapshot: Awaited<ReturnType<typeof load>>, positionId: bigint) =>
		buildSecurityPoolPriceTakeoverRequest(snapshot, price, funding, 0n, {
			positionId,
			commitment: 100n * unit,
			minimumTakeoverReward: 0n,
			maximumOwnAttoRep: 3000n * unit,
			bounds: { maximumOwnerPrincipal: 5000n * unit, maximumOwnerCommitment: 100n * unit, minimumHealthBps: 10_000n, expectedAcceptedPriceEpoch: 0n },
		})
	const commitmentOf = async (owner: ReturnType<typeof fixture.other>) => (await readOwnerCollateral(owner, capital().address, owner.account.address)).commitment

	for (const route of ['plain', 'takeover']) {
		test(`#2106 ${route} sponsorship expires independently of the takeover deadline`, async () => {
			const { sponsor, terms } = await prepare()
			const snapshot = await load(sponsor)
			const request = route === 'plain' ? buildSecurityPoolPriceRequest(snapshot, price, funding) : sdkRequest(snapshot, terms.positionId)
			await fixture.base.mockWindow.setTime(snapshot.timestamp + 120n)
			await expect(sponsor.call(request)).resolves.toBeDefined()
			await fixture.base.mockWindow.setTime(snapshot.timestamp + 121n)
			await expect(sponsor.call(request)).rejects.toThrow('Price request expired')
		})
	}

	test('#1682 refuses a takeover that cannot run after settlement without taking funding', async () => {
		const { sponsor, feed, bounty, terms } = await prepare()
		const challenge = BigInt(await sponsor.readContract({ ...feed, functionName: 'settlementTime' }))
		const now = (await sponsor.getBlock()).timestamp
		const request = (takeover: ReturnType<typeof reportTakeovers>) => sponsor.simulateContract({ ...feed, functionName: 'requestSecurityPoolPriceWithTakeovers', args: [price, funding, bounty, MAX_UINT256, takeover], value: bounty })
		const eligible = { ...terms, deadline: now + challenge }
		await expect(request(reportTakeovers({ ...terms, deadline: now + 60n }))).rejects.toThrow('Takeovers expire before settlement')
		await expect(request(reportTakeovers({ ...eligible, minimumPrice: 0n, maximumPrice: 0n }))).rejects.toThrow('Invalid takeover price bounds')
		await expect(request(reportTakeovers({ ...eligible, minimumPrice: price + 1n }))).rejects.toThrow('Invalid takeover price bounds')
		await expect(request({ ...reportTakeovers(eligible), takeovers: [] })).rejects.toThrow('No report takeovers')
		await expect(request(reportTakeovers(eligible, { gasLimit: 0n }))).rejects.toThrow('Takeover gas zero')
		await expect(request(reportTakeovers(eligible))).resolves.toBeDefined()
	})

	test('a request rejects high bits in the position ID', async () => {
		const { sponsor, feed, bounty, terms } = await prepare()
		const data = encodeFunctionData({ abi: feed.abi, functionName: 'requestSecurityPoolPriceWithTakeovers', args: [price, funding, bounty, MAX_UINT256, reportTakeovers(terms)] })
		const malformed = hexToBytes(data)
		// Ten words come before the first position ID: four values, the offset of the terms, their four words and the list length. Truncating it would name the real position.
		malformed[4 + 10 * 32] = 1
		await expect(sponsor.call({ to: feed.address, data, value: bounty })).resolves.toBeDefined()
		await expect(sponsor.call({ to: feed.address, data: toHex(malformed), value: bounty })).rejects.toThrow()
	})

	test('#1252 the SDK preserves the mined base fee when quoting a settlement bounty', async () => {
		const { sponsor, feed, terms } = await prepare()
		const baseFee = 1_000_000_000n
		await fixture.base.mockWindow.request({ method: 'anvil_setNextBlockBaseFeePerGas', params: [toHex(baseFee)] })
		await fixture.base.mockWindow.request({ method: 'evm_mine', params: [] })
		const snapshot = await load(sponsor)
		const quoted = await sponsor.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth', blockNumber: snapshot.blockNumber, gasPrice: 2n * baseFee })
		expect(snapshot.observation?.bounty).toBe(quoted)
		const request = sdkRequest(snapshot, terms.positionId)
		await fixture.base.mockWindow.request({ method: 'anvil_setNextBlockBaseFeePerGas', params: [toHex(baseFee)] })
		await writeContractAndWait(sponsor, () => sponsor.sendTransaction({ ...request, gasPrice: 2n * baseFee }))
		const reportId = await sponsor.readContract({ ...feed, functionName: 'pendingReportId' })
		expect(reportId).toBeGreaterThan(0n)
		expect(await sponsor.readContract({ ...feed, functionName: 'sponsorOperationReport', args: [sponsor.account.address] })).toBe(reportId)
	})

	test('#1252 the SDK funds the attached takeover and the feed rejects an ordinary-only settlement bounty', async () => {
		const { sponsor, feed, terms } = await prepare()
		const snapshot = await load(sponsor)
		const ordinaryBounty = await sponsor.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' })
		await expect(sponsor.writeContract({ ...feed, functionName: 'requestSecurityPoolPriceWithTakeovers', args: [price, funding, ordinaryBounty, MAX_UINT256, reportTakeovers(terms)], value: ordinaryBounty })).rejects.toThrow('Oracle bounty too small')
		const request = sdkRequest(snapshot, terms.positionId)
		expect(request.value).toBeGreaterThan(ordinaryBounty)
		await writeContractAndWait(sponsor, () => sponsor.sendTransaction(request))
		const report = await sponsor.readContract({ ...feed, functionName: 'pendingReportId' })
		await fixture.base.mockWindow.advanceTime(481n)
		await openOracleSettle(sponsor, report)
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(1n)
		expect(await commitmentOf(sponsor)).toBeGreaterThan(0n)
	})

	const open = async ({ sponsor, feed, bounty }: Awaited<ReturnType<typeof prepare>>, takeover: ReturnType<typeof reportTakeovers>) => {
		await writeContractAndWait(sponsor, () => sponsor.writeContract({ ...feed, functionName: 'requestSecurityPoolPriceWithTakeovers', args: [price, funding, bounty, MAX_UINT256, takeover], value: bounty }))
		return sponsor.readContract({ ...feed, functionName: 'pendingReportId' })
	}
	/** Another account settles. Returns the success of every attempt the feed logged. */
	const settle = async ({ sponsor, feed }: Awaited<ReturnType<typeof prepare>>, report: bigint) => {
		const receipt = await sponsor.waitForTransactionReceipt({ hash: await openOracleSettle(fixture.owner(), report) })
		const topic = keccak256('ReportOperationAttempted(uint256,address,uint256,bool)')
		const attempts = receipt.logs
			.filter(log => log.address.toLowerCase() === feed.address.toLowerCase() && log.topics[0] === topic)
			.map((log, index) => {
				const event = decodeEventLog({ abi: feedArtifact.abi, topics: log.topics, data: log.data })
				if (event.eventName !== 'ReportOperationAttempted') throw new Error('Unexpected takeover event')
				expect(event.args).toMatchObject({ reportId: report, sponsor: sponsor.account.address, operationIndex: BigInt(index) })
				return event.args.success
			})
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(1n)
		return attempts
	}

	test('a takeover still executes at its deadline', async () => {
		const context = await prepare()
		const report = await open(context, reportTakeovers(context.terms))
		// Settlement is mined in the next block, one second later.
		await fixture.base.mockWindow.setTime(context.terms.deadline - 1n)
		expect(await settle(context, report)).toEqual([true])
		expect(await commitmentOf(context.sponsor)).toBeGreaterThan(0n)
	})

	test('a takeover that runs out of its own gas leaves the accepted price and both owners unchanged', async () => {
		const context = await prepare()
		const report = await open(context, reportTakeovers(context.terms, { gasLimit: 10_000n }))
		await fixture.base.mockWindow.advanceTime(481n)
		expect(await settle(context, report)).toEqual([false])
		expect(await context.sponsor.readContract({ ...context.feed, functionName: 'lastPrice' })).toBe(price)
		expect(await commitmentOf(context.sponsor)).toBe(0n)
		expect(await commitmentOf(fixture.owner())).toBe(100n * unit)
	})

	test.each([false, true])('#1248 recovery retries fresh callbacks and retires stale ones (stale: %s)', async stale => {
		const context = await prepare()
		const { sponsor, feed } = context
		const report = await open(context, reportTakeovers(context.terms))
		await fixture.base.mockWindow.advanceTime(481n)
		const state = (await loadOpenOracleEventState(sponsor, report)).latest
		// Under-gassed settlements now revert atomically. Inject a temporary receiver failure instead,
		// leaving the real escrow, oracle settlement and report storage in place for recovery.
		const code = await sponsor.getCode({ address: feed.address })
		if (code === undefined || code === '0x') throw new Error('Shared feed runtime code missing')
		await fixture.base.mockWindow.addStateOverrides({ [feed.address]: { code: hexToBytes('0x5f5ffd') } })
		try {
			await writeContractAndWait(fixture.owner(), () => fixture.owner().writeContract({ abi: oracleArtifact.abi, address: getInfraContractAddresses().openOracle, functionName: 'settle', args: [report, getOpenOracleGameTuple(state.game), getOpenOracleHelperTuple(state.helper)], gas: 9_000_000n }))
		} finally {
			await fixture.base.mockWindow.addStateOverrides({ [feed.address]: { code: hexToBytes(code) } })
		}
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(0n)
		if (stale) await fixture.base.mockWindow.advanceTime(1300n)
		await writeContractAndWait(sponsor, () => sponsor.writeContract({ ...feed, functionName: 'recoverReport', args: [report], gas: 8_000_000n }))
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(stale ? 2n : 1n)
		expect((await commitmentOf(sponsor)) > 0n).toBe(!stale)
		await expect(sponsor.writeContract({ ...feed, functionName: 'recoverReport', args: [report] })).rejects.toThrow('No report to recover')
	})

	describe('several takeovers in one report', () => {
		const maximumCallbackGas = 10_000_000n
		const takeOver = (positionId: bigint, overrides: Parameters<typeof reportTakeover>[2] = {}) => reportTakeover(positionId, 100n * unit, { gasLimit: 2_000_000n, ...overrides })
		/** Another owner that pledges 4 REP per ETH of commitment, all of it sold. */
		const addSource = async (address: bigint, commitment: bigint) => {
			const owner = createWriteClient(fixture.base.mockWindow, address)
			const rep = 4n * commitment
			await writeContractAndWait(fixture.owner(), () => fixture.owner().writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(fixture.base.genesisUniverse), functionName: 'transfer', args: [owner.account.address, rep] }))
			await fixture.deposit(rep, owner)
			await fixture.authorize(commitment, owner)
			await fixture.mint(commitment)
			return owner
		}
		const positionOf = async (owner: ReturnType<typeof fixture.other>) => (await owner.readContract({ ...capital(), functionName: 'ownerAccount', args: [owner.account.address] })).positionId
		const listWith =
			({ minimumPrice, maximumPrice, deadline }: Awaited<ReturnType<typeof prepare>>['terms']) =>
			(...takeovers: ReturnType<typeof reportTakeover>[]) => ({ minimumPrice, maximumPrice, deadline, takeovers })
		/** Two owners with 400 REP behind 100 ETH each, all of it sold, and a sponsor with the given free REP. */
		const prepareTwo = async (sponsorAttoRep = 3000n * unit) => {
			const secondOwner = createWriteClient(fixture.base.mockWindow, TEST_ADDRESSES[2])
			const context = await prepare(sponsorAttoRep, async () => void (await addSource(TEST_ADDRESSES[2], 100n * unit)))
			return { ...context, secondOwner, first: context.terms.positionId, second: await positionOf(secondOwner), list: listWith(context.terms) }
		}
		const ledgerEvents = async (client: ReturnType<typeof fixture.other>, hash: Hex) => (await client.waitForTransactionReceipt({ hash })).logs.filter(log => log.address.toLowerCase() === capital().address.toLowerCase()).map(log => decodeEventLog({ abi: capitalArtifact.abi, topics: log.topics, data: log.data }))

		test('two positions are taken over in one settlement with the reporter fee on both', async () => {
			// One budget, a tenth of the smallest report, covers the fees of all positions. Small positions leave part of it for each other.
			const sources: ReturnType<typeof fixture.other>[] = []
			const context = await prepare(3000n * unit, async () => {
				for (const address of [TEST_ADDRESSES[2], TEST_ADDRESSES[3]]) sources.push(await addSource(address, 3n * unit))
			})
			const { sponsor, feed } = context
			const ids = await Promise.all(sources.map(positionOf))
			const list = listWith(context.terms)
			const report = await open(context, list(...ids.map(id => reportTakeover(id, 3n * unit, { gasLimit: 2_000_000n, minimumReward: 1n }))))
			await fixture.base.mockWindow.advanceTime(481n)
			const events = await ledgerEvents(sponsor, await openOracleSettle(fixture.owner(), report))
			const taken = events.flatMap(event => (event.eventName === 'CommitmentTakenOver' ? [event.args] : []))
			expect(taken.map(({ sourceId }) => sourceId)).toEqual(ids)
			// This report starts both liquidations, so the whole reward of each takeover is the reporter fee.
			for (const { takeoverRewardAttoRep } of taken) expect(takeoverRewardAttoRep).toBeGreaterThan(0n)
			const fees = taken.reduce((total, { takeoverRewardAttoRep }) => total + takeoverRewardAttoRep, 0n)
			const budget = ((await sponsor.readContract({ ...feed, functionName: 'minimumToken1ReportRawCollateral' })) / 10n) * 4n
			expect(fees).toBeLessThanOrEqual(budget)
			const receiver = await readOwnerCollateral(sponsor, capital().address, sponsor.account.address)
			expect(receiver.commitment).toBe(taken.reduce((total, { commitment }) => total + commitment, 0n))
			expect(receiver.principal).toBe(3000n * unit + fees)
		})

		test('a failing first takeover leaves the second one running', async () => {
			const context = await prepareTwo()
			const report = await open(context, context.list(takeOver(context.first, { minimumReward: 1_000n * unit }), takeOver(context.second)))
			await fixture.base.mockWindow.advanceTime(481n)
			expect(await settle(context, report)).toEqual([false, true])
			expect(await commitmentOf(fixture.owner())).toBe(100n * unit)
			expect(await commitmentOf(context.secondOwner)).toBeLessThan(100n * unit)
			expect(await commitmentOf(context.sponsor)).toBeGreaterThan(0n)
		})

		test.each([
			{ order: 'first then second', attached: ['first', 'second'], attempts: [true, false] },
			{ order: 'second then first', attached: ['second', 'first'], attempts: [true, false] },
			{ order: 'second alone', attached: ['second'], attempts: [true] },
		] as const)('takeovers run in order and share the free REP of one receiver: $order', async ({ attached, attempts }) => {
			// Enough free REP for either takeover, but not for both.
			const context = await prepareTwo(500n * unit)
			const report = await open(context, context.list(...attached.map(source => takeOver(context[source]))))
			await fixture.base.mockWindow.advanceTime(481n)
			expect(await settle(context, report)).toEqual([...attempts])
			const untouched = attached.length === 1 ? 'first' : attached[1]
			expect(await commitmentOf(untouched === 'first' ? fixture.owner() : context.secondOwner)).toBe(100n * unit)
		})

		// One takeover leaves the receiver at about 678% health and both together at about 339%.
		test.each([
			{ minimums: [50_000n, 50_000n], attempts: [true, false] },
			{ minimums: [50_000n, 30_000n], attempts: [true, true] },
			{ minimums: [1_000_000n, 50_000n], attempts: [false, true] },
		] as const)('each takeover keeps its own minimum health: $minimums', async ({ minimums: [firstMinimum, secondMinimum], attempts }) => {
			const context = await prepareTwo()
			const report = await open(context, context.list(takeOver(context.first, { minimumHealthBps: firstMinimum }), takeOver(context.second, { minimumHealthBps: secondMinimum })))
			await fixture.base.mockWindow.advanceTime(481n)
			expect(await settle(context, report)).toEqual([...attempts])
			for (const [index, owner] of [fixture.owner(), context.secondOwner].entries()) expect((await commitmentOf(owner)) < 100n * unit).toBe(attempts[index] === true)
		})

		test('a list outside the price range logs every takeover as failed and runs none', async () => {
			const context = await prepareTwo()
			const list = context.list(takeOver(context.first), takeOver(context.second))
			const report = await open(context, { ...list, minimumPrice: 0n, maximumPrice: price - 1n })
			await fixture.base.mockWindow.advanceTime(481n)
			expect(await settle(context, report)).toEqual([false, false])
			expect(await commitmentOf(context.sponsor)).toBe(0n)
		})

		// Recovery has no callback gas guard, so the feed's own check protects each promised takeover there.
		test.each([
			{ secondGasLimit: 1_500_000n, enough: true },
			{ secondGasLimit: 4_000_000n, enough: false },
		])('recovery with 4,000,000 gas and a second takeover that was promised $secondGasLimit gas', async ({ secondGasLimit, enough }) => {
			const context = await prepareTwo()
			const { sponsor, feed, first, second } = context
			const baseFee = 1_000_000_000n
			const nextBaseFee = (value: bigint) => fixture.base.mockWindow.request({ method: 'anvil_setNextBlockBaseFeePerGas', params: [toHex(value)] })
			const report = await open(context, context.list(takeOver(first, { gasLimit: 1_500_000n }), takeOver(second, { gasLimit: secondGasLimit })))
			const [, ceiling] = await sponsor.readContract({ ...feed, functionName: 'reportCandidates', args: [report] })
			await fixture.base.mockWindow.advanceTime(481n)
			await nextBaseFee(ceiling + 1n)
			await openOracleSettleWithGasPrice(fixture.owner(), report, ceiling + 1n)
			const epoch = await sponsor.readContract({ ...feed, functionName: 'acceptedEpoch' })
			const recover = async (gas: bigint) => {
				await nextBaseFee(baseFee)
				return writeContractAndWait(fixture.owner(), () => fixture.owner().writeContract({ ...feed, functionName: 'recoverReport', args: [report], gasPrice: 2n * baseFee, gas }))
			}
			if (!enough) {
				await expect(recover(4_000_000n)).rejects.toThrow('Takeover gas too low')
				// The accepted price and the first takeover are undone too.
				expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(0n)
				expect(await sponsor.readContract({ ...feed, functionName: 'acceptedEpoch' })).toBe(epoch)
				expect(await commitmentOf(sponsor)).toBe(0n)
				expect(await commitmentOf(fixture.owner())).toBe(100n * unit)
			}
			await recover(enough ? 4_000_000n : maximumCallbackGas)
			expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(1n)
			for (const owner of [fixture.owner(), context.secondOwner]) expect(await commitmentOf(owner)).toBeLessThan(100n * unit)
		})

		test('the longest list that the callback gas allows fits the gas reserved per takeover', async () => {
			const context = await prepareTwo()
			const { sponsor, feed, bounty, first } = context
			const list = (count: number) => context.list(...Array.from({ length: count }, () => takeOver(first, { gasLimit: 1n })))
			// The feed reserves 100,000 gas per takeover from the 6,000,000 left above its own callback.
			const longest = 59
			await expect(sponsor.simulateContract({ ...feed, functionName: 'requestSecurityPoolPriceWithTakeovers', args: [price, funding, bounty, MAX_UINT256, list(longest + 1)], value: bounty })).rejects.toThrow('Callback gas exceeds limit')
			const baseline = await fixture.base.mockWindow.anvilSnapshot()
			const used: bigint[] = []
			for (const count of [1, longest]) {
				const hash = await writeContractAndWait(sponsor, () => sponsor.writeContract({ ...feed, functionName: 'requestSecurityPoolPriceWithTakeovers', args: [price, funding, bounty, MAX_UINT256, list(count)], value: bounty, gas: 16_777_216n }))
				const requested = (await sponsor.waitForTransactionReceipt({ hash })).gasUsed
				const report = await sponsor.readContract({ ...feed, functionName: 'pendingReportId' })
				await fixture.base.mockWindow.advanceTime(481n)
				const settled = await openOracleSettle(fixture.owner(), report)
				const { gasUsed, logs } = await sponsor.waitForTransactionReceipt({ hash: settled })
				expect(logs.filter(log => log.topics[0] === keccak256('ReportOperationAttempted(uint256,address,uint256,bool)'))).toHaveLength(count)
				expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(1n)
				used.push(gasUsed)
				if (process.env['COMMITMENT_REPORT_GAS'] === '1') console.log({ attachedTakeovers: count, requested, settled: gasUsed })
				if (count !== longest) await fixture.base.mockWindow.anvilRevert(baseline)
			}
			const [one, all] = used
			if (one === undefined || all === undefined) throw new Error('Missing settlement gas')
			const perTakeover = (all - one) / BigInt(longest - 1)
			if (process.env['COMMITMENT_REPORT_GAS'] === '1') console.log({ perTakeover })
			expect(perTakeover).toBeLessThan(50_000n)
		})
	})
})
