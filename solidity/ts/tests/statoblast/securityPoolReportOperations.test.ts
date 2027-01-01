import { describe, expect, test } from 'bun:test'
import { decodeEventLog, encodeFunctionData, keccak256, hexToBytes, toHex } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact, statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact, statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact } from '../../types/contractArtifact'
import { readOwnerCollateral } from '../../testSupport/capitalLens'
import { MAX_UINT256 } from '../../testSupport/simulator/utils/constants'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { approveToken } from '../../testSupport/simulator/utils/utilities'
import { loadOpenOracleEventState, openOracleSettle, wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { reportTakeover } from '../../testSupport/simulator/utils/contracts/takeover'
import { getOpenOracleGameTuple, getOpenOracleHelperTuple } from '@zoltar/open-oracle-shared/openOracle/openOracle'
import { getInfraContractAddresses } from '../../testSupport/simulator/utils/contracts/deployStatoblast'
import { statoblast_openOracle_OpenOracle_OpenOracle as oracleArtifact } from '../../types/contractArtifact'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'
import { buildSecurityPoolPriceRequest, buildSecurityPoolPriceTakeoverRequest, loadSecurityPoolPriceSnapshot } from '@zoltar/statoblast-shared/statoblast/securityPool'

// At this price the owner's 400 REP no longer backs its 100 ETH of sold commitment.
// The report starts the liquidation, so the takeover at settlement moves only part of that commitment.
const price = 4n * unit
const funding = 10n * unit

describe('Statoblast: a takeover attached to a price report', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	const capital = () => ({ abi: capitalArtifact.abi, address: fixture.underwriterLedger })
	const prepare = async () => {
		await fixture.prepare(400n * unit, 100n * unit)
		await fixture.mint(100n * unit)
		await fixture.base.mockWindow.advanceTime(3601n)
		const sponsor = fixture.other()
		await fixture.deposit(3000n * unit, sponsor)
		const address = await sponsor.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'priceFeed', args: [fixture.base.genesisUniverse] })
		const feed = { abi: feedArtifact.abi, address }
		await wrapWeth(sponsor, funding)
		await approveToken(sponsor, await sponsor.readContract({ ...feed, functionName: 'weth' }), address)
		await approveToken(sponsor, await sponsor.readContract({ ...feed, functionName: 'reputationToken' }), address)
		const { positionId } = await sponsor.readContract({ ...capital(), functionName: 'ownerAccount', args: [fixture.owner().account.address] })
		const bounty = 3n * (await sponsor.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' }))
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
			bounds: { maximumOwnerPrincipal: 5000n * unit, maximumOwnerCommitment: 100n * unit, expectedTargetHealthFactorBps: 10_000n, expectedAcceptedPriceEpoch: 0n },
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
		const request = (takeover: ReturnType<typeof reportTakeover>) => sponsor.simulateContract({ ...feed, functionName: 'requestSecurityPoolPriceWithTakeover', args: [price, funding, bounty, MAX_UINT256, takeover], value: bounty })
		const eligible = { ...terms, deadline: now + challenge }
		await expect(request(reportTakeover({ ...terms, deadline: now + 60n }))).rejects.toThrow('Takeover expires before settlement')
		await expect(request(reportTakeover({ ...eligible, minimumPrice: 0n, maximumPrice: 0n }))).rejects.toThrow('Invalid takeover price bounds')
		await expect(request(reportTakeover({ ...eligible, minimumPrice: price + 1n }))).rejects.toThrow('Invalid takeover price bounds')
		await expect(request(reportTakeover(eligible, { gasLimit: 0n }))).rejects.toThrow('Takeover gas zero')
		await expect(request(reportTakeover(eligible))).resolves.toBeDefined()
	})

	test('a request rejects high bits in the position ID', async () => {
		const { sponsor, feed, bounty, terms } = await prepare()
		const data = encodeFunctionData({ abi: feed.abi, functionName: 'requestSecurityPoolPriceWithTakeover', args: [price, funding, bounty, MAX_UINT256, reportTakeover(terms)] })
		const malformed = hexToBytes(data)
		// The takeover is static, so its position ID follows the selector and four words. Truncating it would name the real position.
		malformed[4 + 4 * 32] = 1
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
		await expect(sponsor.writeContract({ ...feed, functionName: 'requestSecurityPoolPriceWithTakeover', args: [price, funding, ordinaryBounty, MAX_UINT256, reportTakeover(terms)], value: ordinaryBounty })).rejects.toThrow('Oracle bounty too small')
		const request = sdkRequest(snapshot, terms.positionId)
		expect(request.value).toBeGreaterThan(ordinaryBounty)
		await writeContractAndWait(sponsor, () => sponsor.sendTransaction(request))
		const report = await sponsor.readContract({ ...feed, functionName: 'pendingReportId' })
		await fixture.base.mockWindow.advanceTime(481n)
		await openOracleSettle(sponsor, report)
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(1n)
		expect(await commitmentOf(sponsor)).toBeGreaterThan(0n)
	})

	const open = async ({ sponsor, feed, bounty }: Awaited<ReturnType<typeof prepare>>, takeover: ReturnType<typeof reportTakeover>) => {
		await writeContractAndWait(sponsor, () => sponsor.writeContract({ ...feed, functionName: 'requestSecurityPoolPriceWithTakeover', args: [price, funding, bounty, MAX_UINT256, takeover], value: bounty }))
		return sponsor.readContract({ ...feed, functionName: 'pendingReportId' })
	}
	/** Another account settles. Returns the success of every attempt the feed logged. */
	const settle = async ({ sponsor, feed }: Awaited<ReturnType<typeof prepare>>, report: bigint) => {
		const receipt = await sponsor.waitForTransactionReceipt({ hash: await openOracleSettle(fixture.owner(), report) })
		const topic = keccak256('ReportOperationAttempted(uint256,address,bool)')
		const attempts = receipt.logs
			.filter(log => log.address.toLowerCase() === feed.address.toLowerCase() && log.topics[0] === topic)
			.map(log => {
				const event = decodeEventLog({ abi: feedArtifact.abi, topics: log.topics, data: log.data })
				if (event.eventName !== 'ReportOperationAttempted') throw new Error('Unexpected takeover event')
				expect(event.args).toMatchObject({ reportId: report, sponsor: sponsor.account.address })
				return event.args.success
			})
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(1n)
		return attempts
	}

	test('a takeover still executes at its deadline', async () => {
		const context = await prepare()
		const report = await open(context, reportTakeover(context.terms))
		// Settlement is mined in the next block, one second later.
		await fixture.base.mockWindow.setTime(context.terms.deadline - 1n)
		expect(await settle(context, report)).toEqual([true])
		expect(await commitmentOf(context.sponsor)).toBeGreaterThan(0n)
	})

	test('a takeover that runs out of its own gas leaves the accepted price and both owners unchanged', async () => {
		const context = await prepare()
		const report = await open(context, reportTakeover(context.terms, { gasLimit: 10_000n }))
		await fixture.base.mockWindow.advanceTime(481n)
		expect(await settle(context, report)).toEqual([false])
		expect(await context.sponsor.readContract({ ...context.feed, functionName: 'lastPrice' })).toBe(price)
		expect(await commitmentOf(context.sponsor)).toBe(0n)
		expect(await commitmentOf(fixture.owner())).toBe(100n * unit)
	})

	test.each([false, true])('#1248 recovery retries fresh callbacks and retires stale ones (stale: %s)', async stale => {
		const context = await prepare()
		const { sponsor, feed } = context
		const report = await open(context, reportTakeover(context.terms))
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
})
