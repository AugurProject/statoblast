import { describe, expect, test } from 'bun:test'
import { encodeAbiParameters, encodeFunctionData, keccak256, zeroAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import {
	ReputationToken_ReputationToken as tokenArtifact,
	statoblast_factories_SecurityPoolFactory_SecurityPoolFactory as factoryArtifact,
	statoblast_openOracle_OpenOracle_OpenOracle as openOracleArtifact,
	statoblast_oracle_ForkBranchOracle_ForkBranchOracle as branchOracleArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact,
} from '../../types/contractArtifact'
import { openOracleSettle, wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { DAY } from '../../testSupport/simulator/utils/constants'
import { getInfraContractAddresses } from '../../testSupport/simulator/utils/contracts/deployStatoblast'
import { addRepToMigrationBalance, getRepTokenAddress, splitMigrationRep } from '../../testSupport/simulator/utils/contracts/zoltar'
import { approveToken, getChildUniverseId } from '../../testSupport/simulator/utils/utilities'
import { createE2E, NO, YES } from '../auditE2EHarness'
import { repairAuctionControls } from './securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'

const COMMITMENT = 200n * unit
const CLAIMS = 300n * unit
const HOUR = 3_600n

// Two equal, fully backed providers with a 2x multiplier. The attacker holds every No share and chooses No; Yes is true.
describe('Fork branches confirmed by branch prices', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	const e2e = createE2E(fixture)
	const source = () => fixture.base.genesisUniverse
	const branch = (outcome: number) => getChildUniverseId(source(), outcome)
	const shareId = (outcome: number) => BigInt(keccak256(encodeAbiParameters([{ type: 'uint256' }, { type: 'uint8' }], [source(), outcome])))
	let branchOracle: Address
	const oracle = () => ({ abi: branchOracleArtifact.abi, address: branchOracle })
	const loadOracle = async () => {
		branchOracle = await fixture.owner().readContract({ abi: factoryArtifact.abi, address: getInfraContractAddresses().securityPoolFactory, functionName: 'forkBranchOracle' })
	}
	const migrate = async () => {
		await addRepToMigrationBalance(fixture.owner(), source(), 120_000n * unit)
		await splitMigrationRep(fixture.owner(), source(), 120_000n * unit, [YES, NO])
	}
	const openReport = async (outcome: number, valueBps: bigint) => {
		const owner = fixture.owner()
		await approveToken(owner, getRepTokenAddress(source()), branchOracle)
		await approveToken(owner, getRepTokenAddress(branch(outcome)), branchOracle)
		const amount = await owner.readContract({ ...oracle(), functionName: 'reportBranchAttoRep', args: [branch(outcome)] })
		const id = await owner.readContract({ abi: openOracleArtifact.abi, address: getInfraContractAddresses().openOracle, functionName: 'nextReportId' })
		await writeContractAndWait(owner, () => owner.writeContract({ ...oracle(), functionName: 'report', args: [source(), BigInt(outcome), (amount * valueBps) / 10_000n], value: 1n }))
		return id
	}
	/** Reports one branch REP as worth `valueBps` of one parent REP and waits until the price is accepted. */
	const priceBranch = async (outcome: number, valueBps: bigint) => {
		const id = await openReport(outcome, valueBps)
		await fixture.base.mockWindow.advanceTime(481n)
		await openOracleSettle(fixture.owner(), id)
	}
	const confirmed = () => fixture.owner().readContract({ ...oracle(), functionName: 'confirmedBranch', args: [source()] })

	/** `price` is attoREP per collateral at the fork, from a price of 1 when the providers committed. */
	const run = async (price: bigint, pricing: () => Promise<void>, options: { extraHonestRep?: bigint; reported?: boolean } = {}) => {
		await loadOracle()
		const honest = fixture.owner()
		const attacker = fixture.other()
		const victim = e2e.account(2)
		await wrapWeth(honest, 1_000n * unit)
		await fixture.prepare(2_500n * unit, COMMITMENT)
		const capital = { abi: capitalArtifact.abi, address: fixture.underwriterLedger }
		const pledge = await honest.readContract({ ...capital, functionName: 'requiredRep', args: [COMMITMENT, 10_000n] })
		await writeContractAndWait(honest, () => honest.writeContract({ ...capital, functionName: 'withdrawPrincipal', args: [2_500n * unit - pledge, honest.account.address] }))
		await writeContractAndWait(honest, () => honest.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(source()), functionName: 'transfer', args: [attacker.account.address, pledge] }))
		await fixture.deposit(pledge, attacker)
		await fixture.authorize(COMMITMENT, attacker)
		if (options.extraHonestRep !== undefined) await fixture.deposit(options.extraHonestRep, honest)
		const mock = fixture.base.mockWindow
		await mock.setTime(fixture.base.questionData.endTime - 3n * HOUR)
		await fixture.refreshPrice()
		await fixture.mint(CLAIMS, fixture.base.questionId, { sender: attacker })
		for (const outcome of [0, YES]) {
			const amount = await e2e.shareBalance(attacker.account.address, source(), outcome)
			await writeContractAndWait(attacker, () => attacker.writeContract({ ...e2e.shares(), functionName: 'safeTransferFrom', args: [attacker.account.address, victim.account.address, shareId(outcome), amount, '0x'] }))
		}
		if (options.reported !== false) await fixture.refreshPrice(fixture.base.questionId, price)
		const { forks, forkTime } = await fixture.forkAndStartContestedYesBranch(async () => {
			await mock.setTime((await honest.readContract({ ...e2e.zoltar(), functionName: 'getForkTime', args: [source()] })) + 49n * DAY)
			await pricing()
		})
		const coordinator = await e2e.coordinator()
		await e2e.startBranch(source(), NO)
		const carried = async (outcome: number) => (await honest.readContract({ ...coordinator, functionName: 'branches', args: [branch(outcome)] })).parentCash
		const split = { yes: await carried(YES), no: await carried(NO) }
		const deadline = forkTime + 63n * DAY
		const auctionAddress = await honest.readContract({ ...coordinator, functionName: 'repairAuctions', args: [branch(YES)] })
		if (auctionAddress === zeroAddress) await e2e.activateBranch(source(), YES)
		else {
			const auction = await repairAuctionControls(fixture, { forks, parent: source(), outcome: YES, deadline })
			await auction.report(price)
			await auction.open()
			const read = (functionName: 'targetLots' | 'minimumCollateralAttoRepPerLot') => honest.readContract({ abi: auctionArtifact.abi, address: auction.auction, functionName })
			await auction.bid(honest, await read('targetLots'), await read('minimumCollateralAttoRepPerLot'))
			await mock.setTime(deadline - 1_000n)
			await auction.report(price)
			await auction.finalize()
		}
		await e2e.activateBranch(source(), NO)
		const question = fixture.poolFor(fixture.base.questionId).questionLedger
		const [yes, no] = [await e2e.materialize(question, branch(YES)), await e2e.materialize(question, branch(NO))]
		await e2e.migrateShares(victim, source(), YES, [YES])
		await e2e.migrateShares(attacker, source(), NO, [NO])
		const holders = (await e2e.redeemShares(victim, yes.pool)).cash
		const attackerPaid = split.no === 0n ? 0n : (await e2e.redeemShares(attacker, no.pool)).cash
		return { ...split, holders, attackerNet: attackerPaid - (pledge * unit) / price }
	}
	const confirmTruth = async () => {
		await migrate()
		await priceBranch(YES, 9_800n)
	}

	for (const { label, price, options } of [
		{ label: 'unchanged REP', price: unit, options: {} },
		{ label: 'REP down 80%', price: 5n * unit, options: {} },
		{ label: 'REP down 80% without a report before the fork', price: 5n * unit, options: { reported: false } },
		{ label: 'REP down 98%', price: 50n * unit, options: {} },
		{ label: 'REP down 80% and extra REP on the true branch', price: 5n * unit, options: { extraHonestRep: 1_500n * unit } },
	])
		test(`one report of the true branch pays holders in full without an auction: ${label}`, async () => {
			const result = await run(price, confirmTruth, options)
			expect(await confirmed()).toBe(branch(YES))
			expect(result.yes).toBe(CLAIMS)
			expect(result.no).toBe(0n)
			expect(result.holders).toBeGreaterThanOrEqual(CLAIMS - 1_000n)
			expect(result.attackerNet).toBeLessThan(0n)
		})

	test('without reports the split and the repair auction are the ones of an unconfirmed fork', async () => {
		const result = await run(5n * unit, async () => {})
		expect(await confirmed()).toBe(0n)
		expect(result).toMatchObject({ yes: CLAIMS / 2n, no: CLAIMS / 2n })
		expect(result.holders).toBeLessThan(200n * unit)
		// The remaining risk of the design: after a crash an unconfirmed false choice still pays.
		expect(result.attackerNet).toBeGreaterThan(0n)
	})

	test('a contested branch below 80% is not confirmed, and a false price must stand for more than half of the clock', async () => {
		await run(2n * unit, async () => {
			await migrate()
			await priceBranch(YES, 7_999n)
		})
		expect(await confirmed()).toBe(0n)
	})

	for (const { hours, wins } of [
		{ hours: 80n, wins: true },
		{ hours: 90n, wins: false },
	])
		test(`a false price that stands ${hours} of 168 hours ${wins ? 'does not cancel' : 'cancels'} the true branch`, async () => {
			const result = await run(5n * unit, async () => {
				await migrate()
				await priceBranch(NO, 10_000n)
				await priceBranch(YES, 9_800n)
				await fixture.base.mockWindow.advanceTime(hours * HOUR)
				await priceBranch(NO, 500n)
			})
			expect(await confirmed()).toBe(wins ? branch(YES) : 0n)
			expect(result.attackerNet < 0n).toBe(wins)
		})

	test('a false confirmation moves at most the pledge behind the false branch', async () => {
		const result = await run(unit, async () => {
			await migrate()
			await priceBranch(NO, 10_000n)
		})
		expect(await confirmed()).toBe(branch(NO))
		// The multiplier times 200 of commitment exceeds the claims, so the false branch takes everything and still loses.
		expect(result.no).toBe(CLAIMS)
		expect(result.attackerNet).toBeLessThan(0n)
	})

	describe('report rules', () => {
		const inPricing = async (body: (forkTime: bigint) => Promise<void>) => {
			await loadOracle()
			await fixture.prepare(1_000n * unit, COMMITMENT)
			await fixture.mint(10n * unit)
			await fixture.forkAndStartYesBranch(async () => {
				const forkTime = await fixture.owner().readContract({ ...e2e.zoltar(), functionName: 'getForkTime', args: [source()] })
				await migrate()
				await body(forkTime)
			})
		}
		const report = (outcome: bigint) => fixture.owner().simulateContract({ ...oracle(), functionName: 'report', args: [source(), outcome, unit], value: 1n })

		test('pricing opens when choices close and ends a week later', async () => {
			await inPricing(async forkTime => {
				await fixture.base.mockWindow.setTime(forkTime + 49n * DAY - 10n)
				await expect(report(1n)).rejects.toThrow('Branch pricing closed')
				await fixture.base.mockWindow.setTime(forkTime + 49n * DAY)
				await expect(e2e.choose(fixture.other(), source(), YES)).rejects.toThrow('Fork choice window closed')
				await priceBranch(YES, 10_000n)
				expect(await confirmed()).toBe(0n)
				await fixture.base.mockWindow.setTime(forkTime + 56n * DAY)
				expect(await confirmed()).toBe(branch(YES))
				await expect(report(1n)).rejects.toThrow('Branch pricing closed')
			})
		})

		test('the first price must arrive 72 hours before the end', async () => {
			await inPricing(async forkTime => {
				await fixture.base.mockWindow.setTime(forkTime + 56n * DAY - 71n * HOUR)
				await priceBranch(YES, 10_000n)
				expect((await fixture.owner().readContract({ ...oracle(), functionName: 'forkResults', args: [source()] }))[0]).toBe(0n)
			})
			expect(await confirmed()).toBe(0n)
		})

		test('a report settled late cannot replace a newer price, and one settled after the week changes nothing', async () => {
			const latest = () => fixture.owner().readContract({ ...oracle(), functionName: 'branchPrices', args: [branch(YES)] })
			let late = 0n
			await inPricing(async forkTime => {
				await fixture.base.mockWindow.setTime(forkTime + 49n * DAY)
				const stale = await openReport(YES, 100n)
				await fixture.base.mockWindow.advanceTime(10n)
				const current = await openReport(YES, 9_000n)
				await fixture.base.mockWindow.advanceTime(481n)
				await openOracleSettle(fixture.owner(), current)
				const accepted = await latest()
				await openOracleSettle(fixture.owner(), stale)
				expect(await latest()).toEqual(accepted)
				await fixture.base.mockWindow.setTime(forkTime + 56n * DAY - 60n)
				late = await openReport(YES, 100n)
			})
			const accepted = await latest()
			await fixture.base.mockWindow.advanceTime(481n)
			await openOracleSettle(fixture.owner(), late)
			expect(await latest()).toEqual(accepted)
			expect(await confirmed()).toBe(branch(YES))
		})

		for (const confirmingFirst of [true, false])
			test(`of two equally old reports the one that does not confirm wins when it settles ${confirmingFirst ? 'last' : 'first'}`, async () => {
				await inPricing(async forkTime => {
					const owner = fixture.owner()
					const mock = fixture.base.mockWindow
					await mock.setTime(forkTime + 49n * DAY)
					// Approvals and price floors are ready, so both reports fit one block.
					await openReport(YES, 9_000n)
					const next = await owner.readContract({ abi: openOracleArtifact.abi, address: getInfraContractAddresses().openOracle, functionName: 'nextReportId' })
					const amount = await owner.readContract({ ...oracle(), functionName: 'reportBranchAttoRep', args: [branch(YES)] })
					await mock.advanceTime(10n)
					await mock.requestRaw({ method: 'evm_setAutomine', params: [false] })
					try {
						for (const parentAttoRep of [amount, amount / 100n]) {
							const data = encodeFunctionData({ ...oracle(), functionName: 'report', args: [source(), BigInt(YES), parentAttoRep] })
							await mock.requestRaw({ method: 'eth_sendTransaction', params: [{ from: owner.account.address, to: branchOracle, data, value: '0x1', gas: '0x200000' }] })
						}
						await mock.requestRaw({ method: 'evm_mine', params: [] })
					} finally {
						await mock.requestRaw({ method: 'evm_setAutomine', params: [true] })
					}
					const reportTimes = await Promise.all([next, next + 1n].map(async id => (await owner.readContract({ abi: openOracleArtifact.abi, address: getInfraContractAddresses().openOracle, functionName: 'storedGame', args: [id] })).reportTimestamp))
					expect(reportTimes[0]).toBe(reportTimes[1])
					await mock.advanceTime(481n)
					for (const id of confirmingFirst ? [next, next + 1n] : [next + 1n, next]) await openOracleSettle(owner, id)
					expect(await owner.readContract({ ...oracle(), functionName: 'branchPrices', args: [branch(YES)] })).toMatchObject({ confirming: false })
				})
			})

		test('two qualifying branches confirm neither', async () => {
			await inPricing(async forkTime => {
				await fixture.base.mockWindow.setTime(forkTime + 49n * DAY)
				await priceBranch(YES, 9_000n)
				await priceBranch(NO, 9_000n)
			})
			expect((await fixture.owner().readContract({ ...oracle(), functionName: 'forkResults', args: [source()] }))[1]).toBe(2n)
			expect(await confirmed()).toBe(0n)
		})

		test('only OpenOracle delivers prices, and only for reports opened here', async () => {
			await loadOracle()
			await expect(fixture.owner().simulateContract({ ...oracle(), functionName: 'openOracleCallback', args: [1n, unit, unit, 0n, zeroAddress, zeroAddress] })).rejects.toThrow('Callback not from OpenOracle')
			await expect(report(1n)).rejects.toThrow('Universe has not forked')
		})
	})
})
