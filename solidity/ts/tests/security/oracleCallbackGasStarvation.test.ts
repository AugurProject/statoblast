import { readOwnerCollateral } from '../../testSupport/capitalLens'
import { MAX_UINT256 } from '../../testSupport/simulator/utils/constants'
import { describe, expect, test } from 'bun:test'
import { encodeFunctionData, zeroAddress, type Hex } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_openOracle_OpenOracle_OpenOracle as oracleArtifact,
} from '../../types/contractArtifact'
import { writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { approveToken } from '../../testSupport/simulator/utils/utilities'
import { loadOpenOracleEventState, wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { reportTakeovers } from '../../testSupport/simulator/utils/contracts/takeover'
import { getOpenOracleGameTuple, getOpenOracleHelperTuple, type OpenOracleGame } from '@zoltar/open-oracle-shared/openOracle/openOracle'
import { getInfraContractAddresses } from '../../testSupport/simulator/utils/contracts/deployStatoblast'
import { unit, useSecurityPoolFixture } from '../statoblast/securityPoolFixture'
import { ReportOutcome } from './priceReports'

// OpenOracle.settle only reverts with InvalidGasLimit when little gas is LEFT after
// the callback. A callback that failed early on a gas-dependent `require` handed its unused gas back, so
// a settler could forward far less than callbackGasLimit and still settle the report unaccepted. The
// shared feed callback relay now consumes everything it is given when entered with less than the promised gas.
describe('an under-gassed settlement cannot void a shared-feed report', () => {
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
		await wrapWeth(sponsor, 10n * unit)
		await approveToken(sponsor, await sponsor.readContract({ ...feed, functionName: 'weth' }), address)
		await approveToken(sponsor, await sponsor.readContract({ ...feed, functionName: 'reputationToken' }), address)
		const { positionId } = await sponsor.readContract({ ...capital(), functionName: 'ownerAccount', args: [fixture.owner().account.address] })
		// The owner's 400 REP no longer backs its sold commitment at this price, so the attached takeover succeeds.
		const price = 4n * unit
		const requestWithTakeover = async (gasLimit: bigint) => {
			const bounty = 5n * (await sponsor.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' }))
			const deadline = (await sponsor.getBlock()).timestamp + 1_000n
			const takeover = reportTakeovers({ positionId, commitment: 100n * unit, minimumPrice: price, maximumPrice: price, deadline }, { gasLimit })
			return sponsor.writeContract({ ...feed, functionName: 'requestSecurityPoolPriceWithTakeovers', args: [price, 10n * unit, bounty, MAX_UINT256, takeover], value: bounty })
		}
		const takenOver = async () => (await readOwnerCollateral(sponsor, capital().address, sponsor.account.address)).commitment > 0n
		return { sponsor, feed, requestWithTakeover, takenOver }
	}
	const settleData = async (client: WriteClient, reportId: bigint): Promise<Hex> => {
		const state = (await loadOpenOracleEventState(client, reportId)).latest
		return encodeFunctionData({ abi: oracleArtifact.abi, functionName: 'settle', args: [reportId, getOpenOracleGameTuple(state.game), getOpenOracleHelperTuple(state.helper)] })
	}
	// Returns the lowest gas limit (on a grid) with which OpenOracle.settle does not revert.
	const settleWithLeastGas = async (attacker: WriteClient, reportId: bigint, from: bigint, to: bigint, step: bigint) => {
		const openOracle = getInfraContractAddresses().openOracle
		const data = await settleData(attacker, reportId)
		for (let gas = from; gas <= to; gas += step) {
			try {
				await attacker.call({ account: attacker.account, to: openOracle, data, gas })
			} catch (error) {
				if (!(error instanceof Error) || !/revert|gas/i.test(error.message)) throw error
				continue
			}
			const hash = await attacker.sendTransaction({ to: openOracle, data, gas })
			const receipt = await attacker.waitForTransactionReceipt({ hash })
			if (receipt.status === 'success') return { gas, gasUsed: receipt.gasUsed }
		}
		throw new Error('No gas limit settled the report')
	}
	const settledAt = async (client: WriteClient, reportId: bigint) => (await client.readContract({ abi: oracleArtifact.abi, address: getInfraContractAddresses().openOracle, functionName: 'storedGame', args: [reportId] }))[4]

	test.each([
		{ label: 'takeover', gasLimit: 1_500_000n, from: 150_000n },
		// A 5,900,000 gas takeover puts the callback at the 10,000,000 cap; the relay's own reads must not starve it.
		{ label: 'maximum takeover', gasLimit: 5_900_000n, from: 9_900_000n },
	])('$label report: the cheapest settlement that succeeds accepts the price and runs the takeover', async ({ gasLimit, from }) => {
		const { sponsor, feed, requestWithTakeover, takenOver } = await prepare()
		await writeContractAndWait(sponsor, () => requestWithTakeover(gasLimit))
		const report = await sponsor.readContract({ ...feed, functionName: 'pendingReportId' })
		await fixture.base.mockWindow.advanceTime(481n)

		// The callback limit is 4,000,000 for the feed, the takeover's own gas and 100,000 to call it: nothing cheaper settles it.
		const callbackGas = 4_100_000n + gasLimit
		const { gas } = await settleWithLeastGas(fixture.owner(), report, from, callbackGas + 700_000n, 10_000n)
		expect(gas).toBeGreaterThanOrEqual(callbackGas)
		expect(await settledAt(sponsor, report)).not.toBe(0)
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(ReportOutcome.Accepted)
		expect(await sponsor.readContract({ ...feed, functionName: 'isPriceValid' })).toBe(true)
		expect(await takenOver()).toBe(true)
	})

	test('rejects a takeover whose callback could not be settled in one transaction', async () => {
		const { requestWithTakeover } = await prepare()
		await expect(requestWithTakeover(5_900_001n)).rejects.toThrow('Callback gas exceeds limit')
	})

	test('ordinary report: the cheapest settlement that succeeds accepts the price', async () => {
		const { sponsor, feed } = await prepare()
		const attacker = fixture.owner()
		const bounty = 3n * (await sponsor.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' }))
		await writeContractAndWait(sponsor, () => sponsor.writeContract({ ...feed, functionName: 'requestSecurityPoolPrice', args: [unit, 10n * unit, bounty, MAX_UINT256], value: bounty }))
		const report = await sponsor.readContract({ ...feed, functionName: 'pendingReportId' })
		await fixture.base.mockWindow.advanceTime(481n)
		const { gas } = await settleWithLeastGas(attacker, report, 100_000n, 4_200_000n, 10_000n)
		expect(gas).toBeGreaterThanOrEqual(4_000_000n)
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(ReportOutcome.Accepted)
		expect(await settledAt(sponsor, report)).not.toBe(0)
	})

	test('a game the feed did not create cannot settle a feed candidate through the shared relay', async () => {
		const { sponsor, feed } = await prepare()
		const attacker = fixture.owner()
		const openOracle = getInfraContractAddresses().openOracle
		const bounty = 3n * (await sponsor.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' }))
		await writeContractAndWait(sponsor, () => sponsor.writeContract({ ...feed, functionName: 'requestSecurityPoolPrice', args: [unit, 10n * unit, bounty, MAX_UINT256], value: bounty }))
		const candidate = await sponsor.readContract({ ...feed, functionName: 'pendingReportId' })
		const lastPrice = await sponsor.readContract({ ...feed, functionName: 'lastPrice' })
		const relay = await sponsor.readContract({ ...feed, functionName: 'reportCallback' })
		const weth = await sponsor.readContract({ ...feed, functionName: 'weth' })
		const rep = await sponsor.readContract({ ...feed, functionName: 'reputationToken' })
		await wrapWeth(attacker, unit)
		await approveToken(attacker, weth, openOracle)
		await approveToken(attacker, rep, openOracle)
		const noTiming = { blockNumber: 0n, blockNumberBound: 0n, blockTimestamp: 0n, blockTimestampBound: 0n }
		const foreignGames: bigint[] = []
		// With and without stored state, and with a full or entry-sized callback budget.
		for (const [flags, callbackGasLimit] of [
			[5n, 4_000_000n],
			[5n, 50_000n],
			[1n, 4_000_000n],
		] as const) {
			const game: OpenOracleGame = {
				currentAmount1: 1000n,
				currentAmount2: 1000n,
				currentReporter: attacker.account.address,
				reportTimestamp: 0n,
				settlementTimestamp: 0n,
				token1: weth,
				lastReportOppoTime: 0n,
				settlementTime: 481n,
				escalationHalt: 0n,
				protocolFeeRecipient: zeroAddress,
				settlerRewardAttoEth: 0n,
				token2: rep,
				numReports: 0n,
				disputeDelay: 0n,
				feePercentage: 0n,
				multiplier: 100n,
				callbackContract: relay,
				callbackGasLimit,
				protocolFee: 0n,
				flags,
			}
			foreignGames.push(await attacker.readContract({ abi: oracleArtifact.abi, address: openOracle, functionName: 'nextReportId' }))
			await writeContractAndWait(attacker, () => attacker.writeContract({ abi: oracleArtifact.abi, address: openOracle, functionName: 'report', args: [getOpenOracleGameTuple(game), false, false, noTiming] }))
		}
		await fixture.base.mockWindow.advanceTime(482n)
		for (const id of foreignGames) {
			const hash = await attacker.sendTransaction({ to: openOracle, data: await settleData(attacker, id), gas: 6_000_000n })
			expect((await attacker.waitForTransactionReceipt({ hash })).status).toBe('success')
		}
		// The relay routes each settlement to the game's own creator, so the feed's candidate and price are untouched.
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [candidate] })).toBe(ReportOutcome.Pending)
		expect(await sponsor.readContract({ ...feed, functionName: 'pendingReportId' })).toBe(candidate)
		expect(await sponsor.readContract({ ...feed, functionName: 'lastPrice' })).toBe(lastPrice)
		const hash = await attacker.sendTransaction({ to: openOracle, data: await settleData(attacker, candidate), gas: 6_000_000n })
		expect((await attacker.waitForTransactionReceipt({ hash })).status).toBe('success')
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [candidate] })).toBe(ReportOutcome.Accepted)
	})
})
