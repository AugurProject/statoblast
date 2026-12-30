import { describe, expect, test } from 'bun:test'
import { getOpenOracleGameTuple, getOpenOracleHelperTuple } from '@zoltar/open-oracle-shared/openOracle/openOracle'
import { toHex } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_openOracle_OpenOracle_OpenOracle as oracleArtifact,
	statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as commitmentArtifact,
} from '../../types/contractArtifact'
import { writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { MAX_UINT256 } from '../../testSupport/simulator/utils/constants'
import { getInfraContractAddresses } from '../../testSupport/simulator/utils/contracts/deployStatoblast'
import { loadOpenOracleEventState, openOracleSettle, openOracleSettleWithGasPrice, wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { approveToken } from '../../testSupport/simulator/utils/utilities'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'
import { openOracleError } from './openOracleErrors'

const SHORTAGE_PRICE = 4n * unit
const CHALLENGE_SECONDS = 480n
const VALIDITY_SECONDS = 780n
const REPORT_COLLATERAL = 10n * unit
const REPORT_PENDING = 0n
const REPORT_ACCEPTED = 1n
const REPORT_REJECTED = 2n

describe('Statoblast: one pending price report', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })

	/** The owner's 400 REP cannot back 100 sold collateral at a price of 4. Nobody is in liquidation yet. */
	const prepare = async () => {
		await fixture.prepare(400n * unit, 100n * unit)
		await fixture.mint(100n * unit)
		const sponsor = fixture.owner()
		const other = fixture.other()
		const feed = { abi: feedArtifact.abi, address: await sponsor.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'priceFeed', args: [fixture.base.genesisUniverse] }) }
		const [weth, rep] = [await sponsor.readContract({ ...feed, functionName: 'weth' }), await sponsor.readContract({ ...feed, functionName: 'reputationToken' })]
		const oracle = getInfraContractAddresses().openOracle
		for (const client of [sponsor, other]) {
			await wrapWeth(client, 100n * unit)
			for (const spender of [feed.address, oracle]) {
				await approveToken(client, weth, spender)
				await approveToken(client, rep, spender)
			}
		}
		const bounty = 3n * (await sponsor.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' }))
		const pending = () => sponsor.readContract({ ...feed, functionName: 'pendingReportId' })
		const open = async (reporter: WriteClient, price = SHORTAGE_PRICE, collateral = REPORT_COLLATERAL) => {
			await writeContractAndWait(reporter, () => reporter.writeContract({ ...feed, functionName: 'requestSecurityPoolPrice', args: [price, collateral, bounty, MAX_UINT256], value: bounty }))
			return await pending()
		}
		const expectBlocked = async (id: bigint) => {
			await expect(open(other)).rejects.toThrow('Price report already pending')
			expect(await pending()).toBe(id)
		}
		const dispute = async (id: bigint, price: bigint) => {
			const { game, helper } = (await loadOpenOracleEventState(sponsor, id)).latest
			const amount = (game.currentAmount1 * game.multiplier) / 100n
			await writeContractAndWait(other, () => other.writeContract({ abi: oracleArtifact.abi, address: oracle, functionName: 'dispute', args: [id, amount, (amount * price) / unit, other.account.address, false, false, getOpenOracleGameTuple(game), getOpenOracleHelperTuple(helper), [0n, 0n, 0n, 0n]] }))
		}
		/** Settles through OpenOracle in a block above the report's base-fee ceiling, which leaves the report pending. */
		const settleAboveCeiling = async (id: bigint) => {
			const [, ceiling] = await sponsor.readContract({ ...feed, functionName: 'reportCandidates', args: [id] })
			await fixture.base.mockWindow.request({ method: 'anvil_setNextBlockBaseFeePerGas', params: [toHex(ceiling + 1n)] })
			await openOracleSettleWithGasPrice(sponsor, id, ceiling + 1n)
			await fixture.base.mockWindow.request({ method: 'anvil_setNextBlockBaseFeePerGas', params: ['0x0'] })
		}
		const recover = (id: bigint) => writeContractAndWait(other, () => other.writeContract({ ...feed, functionName: 'recoverReport', args: [id], gas: 5_000_000n }))
		const outcome = (id: bigint) => sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [id] })
		const reporter = async () => {
			const capital = { abi: capitalArtifact.abi, address: fixture.underwriterLedger }
			const { positionId } = await sponsor.readContract({ ...capital, functionName: 'ownerAccount', args: [sponsor.account.address] })
			const commitments = { abi: commitmentArtifact.abi, address: await sponsor.readContract({ ...capital, functionName: 'commitmentIndex' }) }
			const [, , , , , address, budget] = await sponsor.readContract({ ...commitments, functionName: 'liquidationTerms', args: [positionId] })
			return { address, budget }
		}
		const liquidationStarted = async () => {
			const capital = { abi: capitalArtifact.abi, address: fixture.underwriterLedger }
			const { positionId } = await sponsor.readContract({ ...capital, functionName: 'ownerAccount', args: [sponsor.account.address] })
			return await sponsor.readContract({ ...capital, functionName: 'liquidationStarted', args: [positionId] })
		}
		return { sponsor, other, open, expectBlocked, dispute, settleAboveCeiling, recover, outcome, reporter, liquidationStarted }
	}
	const wait = (seconds: bigint) => fixture.base.mockWindow.advanceTime(seconds)

	test('the next report opens only after the pending one is accepted', async () => {
		const { sponsor, other, open, expectBlocked, outcome } = await prepare()
		const first = await open(sponsor, unit)
		await expectBlocked(first)
		await wait(CHALLENGE_SECONDS + 1n)
		await expectBlocked(first)
		await openOracleSettle(sponsor, first)
		expect(await outcome(first)).toBe(REPORT_ACCEPTED)
		expect(await open(other)).toBeGreaterThan(first)
	})

	test('every dispute restarts the wait, so a paid dispute holds back all other reports', async () => {
		const { sponsor, open, expectBlocked, dispute, outcome } = await prepare()
		const report = await open(sponsor, unit)
		for (let round = 0; round < 3; round++) {
			await wait(CHALLENGE_SECONDS - 50n)
			await dispute(report, round % 2 === 0 ? (unit * 102n) / 100n : unit)
			// The original wait has passed by the second round, but the report still cannot settle.
			await expect(openOracleSettle(sponsor, report)).rejects.toThrow(openOracleError('SettleTooEarly'))
			await expectBlocked(report)
		}
		await wait(CHALLENGE_SECONDS + 1n)
		await openOracleSettle(sponsor, report)
		expect(await outcome(report)).toBe(REPORT_ACCEPTED)
	})

	test('a report deferred above its base-fee ceiling keeps its place until someone recovers it', async () => {
		const { sponsor, other, open, expectBlocked, settleAboveCeiling, recover, outcome } = await prepare()
		const report = await open(sponsor, unit)
		await wait(CHALLENGE_SECONDS + 1n)
		await settleAboveCeiling(report)
		expect(await outcome(report)).toBe(REPORT_PENDING)
		await expectBlocked(report)
		await recover(report)
		expect(await outcome(report)).toBe(REPORT_ACCEPTED)
		expect(await open(other)).toBeGreaterThan(report)
	})

	test('an expired report keeps its place until anyone settles it as stale', async () => {
		const { sponsor, other, open, expectBlocked, outcome } = await prepare()
		const report = await open(sponsor, unit)
		await wait(CHALLENGE_SECONDS + VALIDITY_SECONDS + 1n)
		await expectBlocked(report)
		await openOracleSettle(other, report)
		expect(await outcome(report)).toBe(REPORT_REJECTED)
		expect(await open(other)).toBeGreaterThan(report)
	})

	test('a dispute does not take the reporter fee from the sponsor who opened the report', async () => {
		const { sponsor, open, dispute, reporter } = await prepare()
		const report = await open(sponsor)
		await wait(100n)
		await dispute(report, (SHORTAGE_PRICE * 102n) / 100n)
		await wait(CHALLENGE_SECONDS + 1n)
		await openOracleSettle(sponsor, report)
		const { address, budget } = await reporter()
		expect(address).toBe(sponsor.account.address)
		expect(budget).toBeGreaterThan(0n)
	})

	/** The size a sponsor picks by default: 5% above the current minimum. */
	const defaultCollateral = async (client: WriteClient, price: bigint) => {
		const feed = { abi: feedArtifact.abi, address: await client.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'priceFeed', args: [fixture.base.genesisUniverse] }) }
		return ((await client.readContract({ ...feed, functionName: 'minimumToken1ReportRawCollateralForPrice', args: [price] })) * 105n) / 100n
	}

	test('#2163 an underwriter cannot postpone its own liquidation by adding REP before the report settles', async () => {
		const { sponsor, other, open, outcome, liquidationStarted } = await prepare()
		const report = await open(other, SHORTAGE_PRICE, await defaultCollateral(other, SHORTAGE_PRICE))
		await wait(CHALLENGE_SECONDS + 1n)
		// 10% more REP exceeds the report's 5% margin but is far from backing the commitment at the new price.
		await fixture.deposit(40n * unit, sponsor)
		await openOracleSettle(other, report)
		expect(await outcome(report)).toBe(REPORT_ACCEPTED)
		expect(await liquidationStarted()).not.toBe(0n)
	})

	test('#2126 adding REP cannot keep a recovered price out and a liquidation running', async () => {
		const { sponsor, other, open, outcome, liquidationStarted } = await prepare()
		await fixture.deposit(200n * unit, other)
		await fixture.authorize(unit, other)
		const adverse = await open(sponsor)
		await wait(CHALLENGE_SECONDS + 1n)
		await openOracleSettle(sponsor, adverse)
		expect(await liquidationStarted()).not.toBe(0n)

		const recovery = await open(sponsor, unit, await defaultCollateral(sponsor, unit))
		await wait(CHALLENGE_SECONDS + 1n)
		await fixture.deposit(60n * unit, other)
		await openOracleSettle(sponsor, recovery)
		expect(await outcome(recovery)).toBe(REPORT_ACCEPTED)
		expect(await liquidationStarted()).toBe(0n)
	})
})
