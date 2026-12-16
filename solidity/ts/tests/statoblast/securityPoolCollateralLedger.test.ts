import { beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { decodeEventLog, encodeDeployData, parseAbi, type Address, type Hash } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_securityPool_settlement_SecurityPoolCollateralLedger_SecurityPoolCollateralLedger as artifact, test_statoblast_SettlementPersistentMapHarness_SettlementPersistentMapHarness as mapArtifact } from '../../types/contractArtifact'
import { deployCollateralLedger } from '../../testSupport/boundClones'
import { useIsolatedAnvilNode } from '../../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { setupTestAccounts } from '../../testSupport/simulator/utils/utilities'
import { createCollateralStateWithFees, createChildCollateralStateWithSourceFees } from './collateralLedgerFees'

describe('Statoblast: central internal settlement units', () => {
	const { getAnvilWindowEthereum, setBaselineSnapshot } = useIsolatedAnvilNode()
	let client: WriteClient
	let address: Address
	let baselineAddress: Address
	// The security pool constructor validates the minimum outcome rate it binds (securityPool.test.ts);
	// the shared implementation still rejects an unusable fee-end granularity itself (#1414).
	test('the implementation constructor surfaces settlement granularity diagnostics (#1414)', async () => {
		const deployImplementation = (granularity: number) => client.sendTransaction({ data: encodeDeployData({ abi: artifact.abi, bytecode: `0x${artifact.evm.bytecode.object}`, args: [granularity] }), gas: 16_777_216n })
		for (const granularity of [0, 2 ** 32 + 1]) await expect(deployImplementation(granularity)).rejects.toThrow('Invalid fee end granularity')
		const implementation = (await client.waitForTransactionReceipt({ hash: await deployImplementation(2 ** 32) })).contractAddress
		if (implementation == null) throw new Error('Collateral ledger implementation missing')
		// The shared implementation has no bound authority, so it cannot act as a collateral state itself.
		await expect(client.simulateContract({ abi: artifact.abi, address: implementation, functionName: 'createCollateralState', args: [0] })).rejects.toThrow('Module requires a clone')
	})

	const target = () => ({ abi: artifact.abi, address })
	const mint = async (collateralStateId: bigint, question: bigint, cash: bigint, timestamp?: number) => {
		const nowTime = timestamp ?? Number((await client.readContract({ ...target(), functionName: 'totals', args: [collateralStateId] }))[3])
		return writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'mint', args: [collateralStateId, question, cash, nowTime] }))
	}
	const redeem = async (collateralStateId: bigint, question: bigint, shares: bigint, timestamp?: number) => {
		const nowTime = timestamp ?? Number((await client.readContract({ ...target(), functionName: 'totals', args: [collateralStateId] }))[3])
		return writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'redeem', args: [collateralStateId, question, shares, nowTime] }))
	}
	const fee = async (collateralStateId: bigint, questionId: bigint, cash: bigint, timestamp?: number) => {
		const nowTime = timestamp ?? Number((await client.readContract({ ...target(), functionName: 'totals', args: [collateralStateId] }))[3])
		const nativeTime = Number(await client.readContract({ ...target(), functionName: 'feeTimestamp', args: [collateralStateId] }))
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [collateralStateId, questionId, cash * 1_000_000_000n, nativeTime + 1, nowTime] }))
		await freeze(collateralStateId, nowTime + 1)
	}
	const seal = async (collateralStateId: bigint, timestamp?: number) => {
		const nowTime = timestamp ?? Number((await client.readContract({ ...target(), functionName: 'totals', args: [collateralStateId] }))[3])
		return writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'sealForFork', args: [collateralStateId, nowTime] }))
	}
	const child = (source: bigint, cash: bigint) => createChildCollateralStateWithSourceFees(client, address, source, cash)
	const schedule = async (collateralStateId: bigint, question: bigint, finalAfter: number, timestamp?: number) => {
		const nowTime = timestamp ?? Number((await client.readContract({ ...target(), functionName: 'totals', args: [collateralStateId] }))[3])
		return writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'scheduleFinality', args: [collateralStateId, question, finalAfter, nowTime, 0n] }))
	}
	const freeze = (collateralStateId: bigint, timestamp: number) => writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'freezeMatured', args: [collateralStateId, timestamp] }))
	/** Mints `shares` into questions 1 and 2 of collateral state 1, charges each all but one unit as fees, then forks collateral state 1 into unfunded child collateral state 2. */
	const forkTwoFeeBearingQuestions = async (shares: bigint) => {
		for (const q of [1n, 2n]) {
			await mint(1n, q, shares)
			await fee(1n, q, shares - 1n)
		}
		await seal(1n)
		await child(1n, 0n)
	}
	const collateralState = (id: bigint) => client.readContract({ ...target(), functionName: 'totals', args: [id] })
	const question = (collateralStateId: bigint, id: bigint) => client.readContract({ ...target(), functionName: 'question', args: [collateralStateId, id] })
	const quote = async (collateralStateId: bigint, id: bigint, shares: bigint) => [...(await client.readContract({ ...target(), functionName: 'redemptionValueAtCheckpoint', args: [collateralStateId, id, shares] }))]

	const deployLedgerWithFees = async (minimumRate: bigint) => {
		address = await deployCollateralLedger(client, client.account.address, minimumRate, 1)
		await createCollateralStateWithFees(client, address, 0)
	}

	beforeAll(async () => {
		const ethereum = getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		await ethereum.advanceTime(1_000_000n)
		client = createWriteClient(ethereum, TEST_ADDRESSES[0])
		// The smallest supported floor keeps fractional rounding regressions meaningful.
		await deployLedgerWithFees(1n)
		baselineAddress = address
		await setBaselineSnapshot()
	})

	beforeEach(() => {
		address = baselineAddress
	})

	const repair = (collateralStateId: bigint, cash: bigint) => writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'topUp', args: [collateralStateId, cash] }))

	test('#1689 executable cash quote includes fees through the redemption checkpoint', async () => {
		await mint(1n, 1n, 1000n)
		await mint(1n, 2n, 1000n)
		await writeContractAndWait(client, () =>
			client.writeContract({
				...target(),
				functionName: 'replaceFeeStream',
				args: [1n, 1n, 1_000_000_000n, 100, 0],
			}),
		)
		const request = {
			...target(),
			functionName: 'redeem' as const,
			args: [1n, 1n, 1000n, 50] as const,
		}
		const execution = await client.simulateContract(request)
		const preview = await client.readContract({
			...target(),
			functionName: 'previewRedemptionWithFeeCutoff',
			args: [1n, 1n, 1000n, 50, 50],
		})
		expect(preview[0]).toBe(execution.result[0])
		expect(preview[0]).toBe(950n)
		const pausedPreview = await client.readContract({ ...target(), functionName: 'previewRedemptionWithFeeCutoff', args: [1n, 1n, 1000n, 50, 25] })
		expect(pausedPreview[0]).toBe(975n)
		const zeroFeeControl = await client.readContract({ ...target(), functionName: 'previewRedemptionWithFeeCutoff', args: [1n, 2n, 1000n, 50, 50] })
		expect(zeroFeeControl[0]).toBe(1000n)
	})

	test.each([{ expiry: 3 }, { expiry: 7 }, { expiry: 12 }])('redemption preview agrees with an explicit fee pause at $expiry through maturity', async ({ expiry }) => {
		await mint(1n, 1n, 101n)
		await mint(1n, 2n, 73n)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [1n, 1n, 333_333_333n, 7, 0] }))
		await schedule(1n, 2n, 10)
		const preview = (id: bigint, shares: bigint) => client.readContract({ ...target(), functionName: 'previewRedemptionWithFeeCutoff', args: [1n, id, shares, 15, expiry] })
		const execute = (id: bigint, shares: bigint) => client.simulateContract({ ...target(), functionName: 'redeem', args: [1n, id, shares, 15] })
		const before = await collateralState(1n)
		const active = await preview(1n, 47n)
		const mature = await preview(2n, 31n)
		expect(await collateralState(1n)).toEqual(before)

		// Expiry caps fee accrual only. The second question matures at pool time 11
		// even when the price expired before the deadline.
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'setFeeAccrualEnabled', args: [1n, false, expiry] }))
		expect([...(await execute(1n, 47n)).result]).toEqual([...active])
		expect([...(await execute(2n, 31n)).result]).toEqual([...mature])
		await redeem(1n, 2n, 31n, 15)
		const [, frozenId] = await question(1n, 2n)
		expect(frozenId).toBeGreaterThan(0n)
		expect(await preview(2n, 42n)).toEqual((await execute(2n, 42n)).result)
	})

	test('#1739 sealed active quotes distinguish payable proceeds from historical cash', async () => {
		await mint(1n, 1n, 100n)
		await seal(1n)
		expect(await quote(1n, 1n, 100n)).toEqual([100n, 100n])
		const [rawCash, wholeUnitsBurned] = await client.readContract({ ...target(), functionName: 'previewRedemptionWithFeeCutoff', args: [1n, 1n, 100n, 0, 0] })
		expect(rawCash).toBe(0n)
		expect(wholeUnitsBurned).toBe(0n)
	})

	test('#1257 crafted question IDs cannot inflate settlement read or update gas', async () => {
		const measure = async (crafted: boolean) => {
			await deployLedgerWithFees(1n)
			await mint(1n, 0n, 1000n)
			for (let index = 0; index < 24; index++) {
				const id = crafted ? 1n << BigInt(index * 10) : BigInt(index + 1)
				await mint(1n, id, 1000n)
			}
			const read = await client.estimateContractGas({ ...target(), functionName: 'question', args: [1n, 0n] })
			const update = await client.estimateContractGas({ ...target(), functionName: 'mint', args: [1n, 0n, 1000n, 0] })
			const redemption = await client.estimateContractGas({ ...target(), functionName: 'redeem', args: [1n, 0n, 1000n, 0] })
			return { read, update, redemption }
		}
		const sequential = await measure(false)
		const crafted = await measure(true)
		console.log('#1257 settlement gas', { sequential, crafted })
		for (const operation of ['read', 'update', 'redemption'] as const) {
			expect(crafted[operation]).toBeLessThanOrEqual(sequential[operation] + 30_000n)
		}
	})

	test('#1257 full-width question IDs retain independent snapshots across sibling and repeated forks', async () => {
		const first = (1n << 256n) - 1n
		const second = 1n << 255n
		await mint(1n, first, 1000n)
		await mint(1n, 0n, 2000n)
		await seal(1n)
		await child(1n, 3000n)
		await child(1n, 3000n)
		await redeem(2n, first, 400n)
		await mint(2n, second, 500n)
		expect((await question(1n, first))[0].outcomeSupplyAttoShares).toBe(1000n)
		expect((await question(3n, first))[0].outcomeSupplyAttoShares).toBe(1000n)
		expect((await question(2n, first))[0].outcomeSupplyAttoShares).toBe(600n)
		expect((await question(3n, second))[0].outcomeSupplyAttoShares).toBe(0n)
		await mint(3n, second, 700n)
		expect((await question(2n, second))[0].outcomeSupplyAttoShares).toBe(500n)
		await seal(2n)
		await child(2n, 3100n)
		await redeem(4n, second, 200n)
		expect((await question(4n, second))[0].outcomeSupplyAttoShares).toBe(300n)
		expect((await question(2n, second))[0].outcomeSupplyAttoShares).toBe(500n)
		expect((await question(3n, second))[0].outcomeSupplyAttoShares).toBe(700n)
		expect((await question(4n, 0n))[0].outcomeSupplyAttoShares).toBe(2000n)
	})

	test('#1247 a tiny-deficit donation resumes fees and fresh-question entry', async () => {
		await mint(1n, 1n, 1000n)
		await seal(1n, 0)
		await child(1n, 999n)
		await repair(2n, 1n)
		await mint(2n, 2n, 100n)
		await fee(2n, 1n, 1n)
		expect((await collateralState(2n))[2]).toBe(1n)
		await redeem(2n, 1n, 1000n)
		await redeem(2n, 2n, 100n)
		expect((await collateralState(2n)).slice(0, 2)).toEqual([0n, 0n])
	})

	test('fees burn internal units without burning outcomes, and entry preserves existing entitlements', async () => {
		await mint(1n, 1n, 100n)
		await mint(1n, 2n, 200n)
		await fee(1n, 1n, 20n)
		expect((await collateralState(1n)).slice(0, 3)).toEqual([280n, 280n, 20n])
		expect((await question(1n, 1n))[0]).toMatchObject({ wholeUnits: 80n, outcomeSupplyAttoShares: 100n, finalAfter: 0n })
		await mint(1n, 1n, 40n)
		expect((await question(1n, 1n))[0]).toMatchObject({ wholeUnits: 120n, outcomeSupplyAttoShares: 150n, finalAfter: 0n })
		expect(await quote(1n, 1n, 50n)).toEqual([40n, 40n])
		await redeem(1n, 1n, 50n)
		expect(await quote(1n, 1n, 100n)).toEqual([80n, 80n])
		expect(await quote(1n, 2n, 200n)).toEqual([200n, 200n])
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'collectFees', args: [1n, 20n] }))
		expect((await collateralState(1n)).slice(0, 3)).toEqual([280n, 280n, 0n])
	})

	const scheduleWithFee = async (collateralStateId: bigint, questionId: bigint, finalAfter: number, units: bigint) => {
		const nowTime = Number((await collateralState(collateralStateId))[3])
		return writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'scheduleFinality', args: [collateralStateId, questionId, finalAfter, nowTime, units] }))
	}

	test('the resolution fee charges a fork child question once and conserves its cash and units', async () => {
		const shares = 10n ** 18n
		await mint(1n, 1n, shares)
		await mint(1n, 2n, shares)
		await seal(1n)
		await child(1n, 2n * shares)
		const cashBefore = (await collateralState(2n))[0]
		// Ten percent of the question's claim weight, in full-precision units.
		await scheduleWithFee(2n, 1n, 0, (shares * 1_000_000_000n) / 10n)
		const charged = (await collateralState(2n))[2]
		expect(charged).toBe(shares / 10n)
		expect((await collateralState(2n))[0]).toBe(cashBefore - charged)
		expect((await question(2n, 1n))[0]).toMatchObject({ wholeUnits: (shares * 9n) / 10n, outcomeSupplyAttoShares: shares, resolutionFeeCharged: true })
		expect((await question(2n, 2n))[0]).toMatchObject({ wholeUnits: shares, resolutionFeeCharged: false })
		// A later schedule of the same question never charges again.
		const deadline = 3 * 86_400 + 10
		await scheduleWithFee(2n, 1n, deadline, (shares * 1_000_000_000n) / 10n)
		expect((await collateralState(2n))[2]).toBe(charged)
		expect((await question(2n, 1n))[0].wholeUnits).toBe((shares * 9n) / 10n)
		// The charged question still finalizes with its remaining cash.
		await freeze(2n, deadline + 1)
		expect(await quote(2n, 1n, shares)).toEqual([(shares * 9n) / 10n, (shares * 9n) / 10n])
		await redeem(2n, 1n, shares, deadline + 1)
		await redeem(2n, 2n, shares, deadline + 1)
		expect((await collateralState(2n)).slice(0, 2)).toEqual([0n, 0n])
	})

	test('a resolution fee charged over lazy holding fees inherited across a fork takes exactly its units', async () => {
		const shares = 10n ** 18n
		await mint(1n, 1n, shares)
		await mint(1n, 2n, shares)
		const start = Number((await collateralState(1n))[3])
		const nativeTime = Number(await client.readContract({ ...target(), functionName: 'feeTimestamp', args: [1n] }))
		// A slow holding stream leaves lazily charged units on question 1 when the collateral state forks.
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [1n, 1n, 1_000n * 1_000_000_000n, nativeTime + 100_000, start] }))
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'checkpointFees', args: [1n, start + 50] }))
		await seal(1n, start + 100)
		await child(1n, await client.readContract({ ...target(), functionName: 'requiredForkCash', args: [1n] }))
		const later = start + 300
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'checkpointFees', args: [2n, later] }))
		const unitsBefore = (await question(2n, 1n))[0].wholeUnits
		const otherBefore = (await question(2n, 2n))[0].wholeUnits
		const collateralStateUnitsBefore = (await collateralState(2n))[1]
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'scheduleFinality', args: [2n, 1n, 0, later, (shares * 1_000_000_000n) / 10n] }))
		expect((await question(2n, 1n))[0].wholeUnits).toBe(unitsBefore - shares / 10n)
		expect((await question(2n, 2n))[0].wholeUnits).toBe(otherBefore)
		expect((await collateralState(2n))[1]).toBe(collateralStateUnitsBefore - shares / 10n)
	})

	test('the resolution fee stops at the backing floor and a collateral state in runoff leaves the question uncharged until it is funded', async () => {
		await deployLedgerWithFees(10n ** 12n)
		const supply = 10n ** 18n
		const reserve = 10n ** 12n
		await mint(1n, 1n, supply)
		await mint(1n, 2n, supply)
		await scheduleWithFee(1n, 1n, 0, 10n ** 40n)
		expect((await question(1n, 1n))[0]).toMatchObject({ wholeUnits: reserve, resolutionFeeCharged: true })
		expect((await collateralState(1n))[2]).toBe(supply - reserve)
		expect(await quote(1n, 1n, supply)).toEqual([reserve, reserve])
		await seal(1n)
		await child(1n, supply)
		expect(await client.readContract({ ...target(), functionName: 'isCashFunded', args: [2n] })).toBe(false)
		await scheduleWithFee(2n, 2n, 0, supply * 1_000_000_000n)
		// A skipped charge is not recorded, so a schedule after recapitalization still collects it (#1877).
		expect((await question(2n, 2n))[0]).toMatchObject({ wholeUnits: supply, resolutionFeeCharged: false })
		expect((await collateralState(2n))[2]).toBe(0n)
		await repair(2n, (await client.readContract({ ...target(), functionName: 'requiredForkCash', args: [1n] })) - supply)
		expect(await client.readContract({ ...target(), functionName: 'isCashFunded', args: [2n] })).toBe(true)
		await scheduleWithFee(2n, 2n, 0, supply * 1_000_000_000n)
		const charged = (await collateralState(2n))[2]
		expect(charged).toBeGreaterThan(0n)
		expect((await question(2n, 2n))[0]).toMatchObject({ wholeUnits: supply - charged, resolutionFeeCharged: true })
		// The recorded charge is never repeated.
		await scheduleWithFee(2n, 2n, 0, supply * 1_000_000_000n)
		expect((await collateralState(2n))[2]).toBe(charged)
	})

	test('I-RESOLUTION-FEE the resolution charge escrows only whole raw cash and a later holding charge releases its fractional carry (#1872)', async () => {
		const shares = 10n ** 18n
		const half = 500_000_000n
		await mint(1n, 1n, shares)
		await mint(1n, 2n, shares)
		const start = Number((await collateralState(1n))[3])
		// Half a raw unit above a tenth of question 1's weight; the collateral state prices one unit at one scaled unit.
		await scheduleWithFee(1n, 1n, 0, (shares * 1_000_000_000n) / 10n + half)
		expect((await question(1n, 1n))[0]).toMatchObject({ resolutionFeeCharged: true })
		expect((await collateralState(1n)).slice(0, 3)).toEqual([2n * shares - shares / 10n, 2n * shares - shares / 10n, shares / 10n])
		// Another question's holding stream earns the other half a raw unit, and that collection escrows the whole unit.
		const nativeTime = Number(await client.readContract({ ...target(), functionName: 'feeTimestamp', args: [1n] }))
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [1n, 2n, half, nativeTime + 100, start] }))
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'checkpointFees', args: [1n, start + 1] }))
		expect((await collateralState(1n))[2]).toBe(shares / 10n + 1n)
	})

	test('I-RESOLUTION-FEE the carried fraction of one resolution charge is released by another question’s resolution charge (#1872)', async () => {
		const shares = 10n ** 18n
		const half = 500_000_000n
		await mint(1n, 1n, shares)
		await mint(1n, 2n, shares)
		await scheduleWithFee(1n, 1n, 0, (shares * 1_000_000_000n) / 10n + half)
		expect((await collateralState(1n))[2]).toBe(shares / 10n)
		// Half a raw unit of question 2's own fee completes the carried half, so its charge escrows one whole unit.
		await scheduleWithFee(1n, 2n, 0, half)
		expect((await question(1n, 2n))[0]).toMatchObject({ resolutionFeeCharged: true })
		expect((await collateralState(1n))[2]).toBe(shares / 10n + 1n)
	})

	test('a child inherits a charged question and charges only questions its parent never charged, after an inherited deadline too', async () => {
		const shares = 10n ** 18n
		await mint(1n, 1n, shares)
		await mint(1n, 2n, shares)
		await scheduleWithFee(1n, 1n, 0, (shares * 1_000_000_000n) / 10n)
		expect((await collateralState(1n))[2]).toBe(shares / 10n)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'collectFees', args: [1n, shares / 10n] }))
		await seal(1n)
		await child(1n, shares + (shares * 9n) / 10n)
		expect((await question(2n, 1n))[0].resolutionFeeCharged).toBe(true)
		await scheduleWithFee(2n, 1n, 0, (shares * 1_000_000_000n) / 10n)
		expect((await collateralState(2n))[2]).toBe(0n)
		// An inherited fixed deadline schedules question 2 without a charge; its first report charges it.
		const deadline = 3 * 86_400 + 10
		await schedule(2n, 2n, deadline)
		expect((await question(2n, 2n))[0]).toMatchObject({ resolutionFeeCharged: false, finalAfter: BigInt(deadline) })
		await scheduleWithFee(2n, 2n, deadline + 5, (shares * 1_000_000_000n) / 10n)
		expect((await question(2n, 2n))[0]).toMatchObject({ wholeUnits: (shares * 9n) / 10n, resolutionFeeCharged: true, finalAfter: BigInt(deadline + 5) })
		expect((await collateralState(2n))[2]).toBe(shares / 10n)
		// The moved deadline carries the charged units: nothing matures at the old deadline.
		await freeze(2n, deadline + 1)
		expect(await quote(2n, 2n, shares)).toEqual([(shares * 9n) / 10n, (shares * 9n) / 10n])
		await freeze(2n, deadline + 6)
		await redeem(2n, 2n, shares, deadline + 6)
		await redeem(2n, 1n, shares, deadline + 6)
		expect((await collateralState(2n)).slice(0, 2)).toEqual([0n, 0n])
	})

	test('underfunded forks preserve all inherited supply before migration and pause entry and fees', async () => {
		await mint(1n, 1n, 100n)
		await mint(1n, 2n, 200n)
		await seal(1n)
		await child(1n, 150n)
		expect((await question(2n, 1n))[0].outcomeSupplyAttoShares).toBe(100n)
		expect(await quote(2n, 1n, 40n)).toEqual([20n, 40n])
		await expect(mint(2n, 1n, 10n)).rejects.toThrow('Settlement in runoff')
		await fee(2n, 1n, 1n)
		expect((await collateralState(2n))[2]).toBe(0n)
		await expect(redeem(1n, 1n, 1n)).rejects.toThrow('Use child collateral state')
		await redeem(2n, 1n, 40n)
		expect((await collateralState(2n)).slice(0, 2)).toEqual([130n, 260n])
		await expect(mint(2n, 2n, 20n)).rejects.toThrow('Settlement in runoff')
		expect((await collateralState(2n)).slice(0, 2)).toEqual([130n, 260n])
		expect((await question(1n, 1n))[0].outcomeSupplyAttoShares).toBe(100n)
	})

	test('an underfunded fork chain preserves the funding target through zero and partially funded descendants', async () => {
		await mint(1n, 17n, 12347n)
		await mint(1n, 18n, 1251n)
		const fundingTarget = await client.readContract({ ...target(), functionName: 'requiredCash', args: [1n] })
		expect(fundingTarget).toBe(13598n)
		let parent = 1n
		for (const funding of [fundingTarget - 1n, 0n, fundingTarget / 2n, 1n, 0n, fundingTarget - 1n, fundingTarget]) {
			expect(await client.readContract({ ...target(), functionName: 'requiredForkCash', args: [parent] })).toBe(fundingTarget)
			await seal(parent)
			await child(parent, funding)
			const id = parent + 1n
			expect(await client.readContract({ ...target(), functionName: 'requiredCash', args: [id] })).toBe(fundingTarget)
			expect(await client.readContract({ ...target(), functionName: 'isCashFunded', args: [id] })).toBe(funding === fundingTarget)
			expect((await client.readContract({ ...target(), functionName: 'scaledQuestion', args: [id, 17n] }))[0].outcomeSupplyAttoShares).toBe(12347n)
			parent = id
		}
	})
	test('I-MIN-CASH near-cap funding targets survive underfunded inheritance and funded minting', async () => {
		const scale = 1_000_000_000n
		const limit = 1n << 128n
		const deposit = (limit - 1n) / scale - 10n
		await mint(1n, 1n, deposit)
		await seal(1n)
		await child(1n, deposit - 1n)
		expect(await client.readContract({ ...target(), functionName: 'requiredCash', args: [2n] })).toBe(deposit)
		await seal(2n)
		await child(2n, 0n)
		expect(await client.readContract({ ...target(), functionName: 'requiredForkCash', args: [3n] })).toBe(deposit)
		await repair(3n, deposit)
		await mint(3n, 2n, 1n)
		expect(await client.readContract({ ...target(), functionName: 'requiredCash', args: [3n] })).toBe(deposit + 1n)
		expect(await client.readContract({ ...target(), functionName: 'isCashFunded', args: [3n] })).toBe(true)
	})
	test('I-MIN-CASH funded snapshots drop fee carry and retain a non-unit target through runoff forks', async () => {
		for (const id of [1n, 2n]) {
			await mint(1n, id, 100n)
			await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [1n, id, 600_000_000n, 100, 0] }))
		}
		await freeze(1n, 1)
		expect(await client.readContract({ ...target(), functionName: 'scaledUnits', args: [1n] })).toBe(198_800_000_000n)
		expect(await client.readContract({ ...target(), functionName: 'requiredCash', args: [1n] })).toBe(199n)
		expect(await client.readContract({ ...target(), functionName: 'requiredForkCash', args: [1n] })).toBe(199n)
		// #2013 The parent still prices at par after deducting the fractional fee carry.
		const capacity = (collateralStateId: bigint) => client.readContract({ ...target(), functionName: 'mintCapacity', args: [collateralStateId] })
		const unitsLeft = (1n << 128n) - 198_800_000_000n
		expect(await capacity(1n)).toBe((unitsLeft - 1n) / 1_000_000_000n)
		await seal(1n, 1)
		expect(await capacity(1n)).toBe(0n)
		await child(1n, 198n)
		expect(await client.readContract({ ...target(), functionName: 'requiredCash', args: [2n] })).toBe(199n)
		expect(await capacity(2n)).toBe(0n)
		await seal(2n, 1)
		await child(2n, 0n)
		expect(await client.readContract({ ...target(), functionName: 'requiredForkCash', args: [3n] })).toBe(199n)
		await repair(3n, 199n)
		// Dropping the parent's carry leaves 199 raw units backing 198.8 billion units.
		const maximum = (unitsLeft * 199n - 1n) / 198_800_000_000n
		expect(await capacity(3n)).toBe(maximum)
		const quoteMint = (cash: bigint) => client.readContract({ ...target(), functionName: 'quoteMint', args: [3n, 3n, cash] })
		expect(await quoteMint(maximum)).toBe(maximum)
		await expect(quoteMint(maximum + 1n)).rejects.toThrow('Settlement units too large')
		await mint(3n, 3n, 5n)
		expect(await client.readContract({ ...target(), functionName: 'requiredCash', args: [3n] })).toBe(204n)
		expect(await client.readContract({ ...target(), functionName: 'isCashFunded', args: [3n] })).toBe(true)
	})
	test('last redemption pays the exact residual across partial burns and zero-funded descendants', async () => {
		await mint(1n, 1n, 7n)
		await mint(1n, 2n, 4n)
		await seal(1n)
		await child(1n, 5n)
		expect(await quote(2n, 1n, 3n)).toEqual([1n, 3n])
		await redeem(2n, 1n, 3n)
		expect(await quote(2n, 2n, 4n)).toEqual([2n, 4n])
		await redeem(2n, 2n, 4n)
		expect(await quote(2n, 1n, 4n)).toEqual([2n, 4n])
		await redeem(2n, 1n, 4n)
		expect((await collateralState(2n)).slice(0, 2)).toEqual([0n, 0n])
		await child(1n, 0n)
		await redeem(3n, 1n, 7n)
		await redeem(3n, 2n, 4n)
		expect((await collateralState(3n)).slice(0, 2)).toEqual([0n, 0n])
	})

	test('current and projected live redemption quotes agree on rounding, zero burns and invalid burns', async () => {
		await mint(1n, 1n, 101n)
		await mint(1n, 2n, 57n)
		await fee(1n, 1n, 7n)
		const timestamp = (await collateralState(1n))[3]
		for (const shares of [0n, 1n, 50n, 101n]) {
			const current = await quote(1n, 1n, shares)
			const projected = [...(await client.readContract({ ...target(), functionName: 'previewRedemptionWithFeeCutoff', args: [1n, 1n, shares, timestamp, timestamp] }))]
			expect(projected).toEqual(current)
		}
		await expect(quote(1n, 1n, 102n)).rejects.toThrow('Invalid outcome burn')
		await expect(client.readContract({ ...target(), functionName: 'previewRedemptionWithFeeCutoff', args: [1n, 1n, 102n, timestamp, timestamp] })).rejects.toThrow('Invalid outcome burn')
	})

	test('exhausted questions quote zero without making invalid burns payable', async () => {
		await mint(1n, 1n, 100n)
		await mint(1n, 2n, 200n)
		await expect(quote(1n, 1n, 101n)).rejects.toThrow('Invalid outcome burn')
		await redeem(1n, 1n, 100n)
		expect(await quote(1n, 1n, 100n)).toEqual([0n, 0n])
		await expect(redeem(1n, 1n, 100n)).rejects.toThrow('Invalid outcome burn')
		expect(await quote(1n, 2n, 200n)).toEqual([200n, 200n])
		const [empty] = await client.readContract({ ...target(), functionName: 'scaledQuestion', args: [1n, 1n] })
		expect(empty.units).toBe(0n)
		expect(empty.outcomeSupplyAttoShares).toBe(0n)
		await mint(1n, 1n, 17n)
		expect(await quote(1n, 1n, 17n)).toEqual([17n, 17n])
		await redeem(1n, 1n, 17n)
		expect(await quote(1n, 2n, 200n)).toEqual([200n, 200n])
	})

	test('partial burns of nearly exhausted ETH units round down and the last burn clears the collateral state', async () => {
		const shares = 10n ** 18n
		await mint(1n, 1n, shares)
		await fee(1n, 1n, shares - 1n)
		await seal(1n)
		await child(1n, 0n)
		expect(await quote(2n, 1n, shares / 2n)).toEqual([0n, 1n])
		await redeem(2n, 1n, shares / 2n)
		await redeem(2n, 1n, shares / 4n)
		await redeem(2n, 1n, shares / 4n)
		expect((await collateralState(2n)).slice(0, 2)).toEqual([0n, 0n])
	})

	test.each([false, true])('partial claims and moved deadlines keep shared finality consistent (named: %s)', async named => {
		const shares = 10n ** 18n
		await forkTwoFeeBearingQuestions(shares)
		const deadline = 3 * 86_400 + 10
		await schedule(2n, 1n, deadline)
		await schedule(2n, 2n, deadline)
		await redeem(2n, 1n, shares / 2n)
		await redeem(2n, 2n, shares / 4n)
		await schedule(2n, 1n, deadline + 100)
		if (named) await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'finalizeQuestion', args: [2n, 2n, deadline + 1] }))
		await freeze(2n, deadline + 1)
		await freeze(2n, deadline + 101)
		await redeem(2n, 1n, shares / 2n, deadline + 101)
		await redeem(2n, 2n, (3n * shares) / 4n, deadline + 101)
		expect((await collateralState(2n)).slice(0, 2)).toEqual([0n, 0n])
	})

	test('precision bounds reject oversized collateral states before modular accounting', async () => {
		const scale = 1n << 128n
		await expect(mint(1n, 1n, scale)).rejects.toThrow('Settlement cash too large')
		const maximumRaw = (scale - 1n) / 1_000_000_000n
		await expect(mint(1n, 1n, maximumRaw + 1n)).rejects.toThrow('Settlement units too large')
		await mint(1n, 1n, maximumRaw)
		await seal(1n)
		await child(1n, 0n)
		expect((await question(2n, 1n))[0].outcomeSupplyAttoShares).toBe(maximumRaw)
	})

	test('cash-funded child collateral states mint old and fresh questions for collateral alone', async () => {
		await mint(1n, 1n, 100n)
		await seal(1n)
		await child(1n, 100n)
		expect((await client.simulateContract({ ...target(), functionName: 'mint', args: [2n, 1n, 100n, 0] })).result).toBe(100n)
		await mint(2n, 2n, 100n)
		await fee(2n, 1n, 1n)
		expect((await collateralState(2n)).slice(0, 3)).toEqual([199n, 199n, 1n])
	})

	test('a finalized claim stays in its source tranche across another fork', async () => {
		await mint(1n, 1n, 100n)
		await mint(1n, 2n, 200n)
		await seal(1n)
		await child(1n, 150n)
		const deadline = 3 * 86_400 + 10
		await schedule(2n, 1n, deadline)
		await freeze(2n, deadline + 1)
		await seal(2n, deadline + 1)
		await child(2n, 50n)
		await expect(redeem(3n, 1n, 100n, deadline + 1)).rejects.toThrow('Use source final claim')
		await redeem(2n, 1n, 100n, deadline + 1)
		await redeem(3n, 2n, 200n, deadline + 1)
	})

	test('trader shares exhaust their inherited cash basket', async () => {
		await mint(1n, 1n, 100n)
		await expect(redeem(1n, 1n, 101n)).rejects.toThrow('Invalid outcome burn')
		await seal(1n)
		await child(1n, 50n)
		expect(await quote(2n, 1n, 100n)).toEqual([50n, 100n])
		await redeem(2n, 1n, 100n)
		expect((await collateralState(2n)).slice(0, 2)).toEqual([0n, 0n])
	})
	test('a fully chosen child preserves cash after a fractional redemption carries its dust to fees', async () => {
		await mint(1n, 1n, 100n)
		await mint(1n, 2n, 100n)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [1n, 1n, 600_000_000n, 100, 0] }))
		await freeze(1n, 1)
		await redeem(1n, 1n, 1n, 1)
		const cash = (await collateralState(1n))[0]
		// #1827: the dropped fraction joins the fee carry instead of raising the remaining units' value.
		expect(cash).toBe((await collateralState(1n))[1])
		await seal(1n, 1)
		await child(1n, cash)
		expect((await collateralState(2n))[0]).toBe(cash)
		expect(await client.readContract({ ...target(), functionName: 'scaledUnits', args: [2n] })).toBe(await client.readContract({ ...target(), functionName: 'scaledUnits', args: [1n] }))
		await redeem(2n, 1n, 99n, 1)
		await redeem(2n, 2n, 100n, 1)
		expect((await collateralState(2n)).slice(0, 2)).toEqual([0n, 0n])
	})

	test('fractional streams preserve exact aggregate claim units and carry cash dust across checkpoints', async () => {
		await mint(1n, 1n, 100n)
		await mint(1n, 2n, 100n)
		for (const id of [1n, 2n]) await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [1n, id, 600_000_000n, 100, 0] }))
		for (const timestamp of [1, 2, 3]) {
			await freeze(1n, timestamp)
			const [a] = await client.readContract({ ...target(), functionName: 'scaledQuestion', args: [1n, 1n] })
			const [b] = await client.readContract({ ...target(), functionName: 'scaledQuestion', args: [1n, 2n] })
			expect(a.units + b.units).toBe(await client.readContract({ ...target(), functionName: 'scaledUnits', args: [1n] }))
			expect((await collateralState(1n))[2]).toBe((BigInt(timestamp) * 12n) / 10n)
			// The 1:1 target plus fractional fee carry still requires the remaining raw cash.
			expect(await client.readContract({ ...target(), functionName: 'requiredCash', args: [1n] })).toBe((await collateralState(1n))[0])
		}
		const first = (await client.simulateContract({ ...target(), functionName: 'redeem', args: [1n, 1n, 100n, 3] })).result[0]
		await redeem(1n, 1n, 100n, 3)
		const second = (await client.simulateContract({ ...target(), functionName: 'redeem', args: [1n, 2n, 100n, 3] })).result[0]
		await redeem(1n, 2n, 100n, 3)
		expect(first + second + (await collateralState(1n))[2]).toBe(200n)
		expect(await client.readContract({ ...target(), functionName: 'scaledUnits', args: [1n] })).toBe(0n)
	})

	test('minimum backing floor prevents fee exhaustion and keeps proportional entry available', async () => {
		await deployLedgerWithFees(10n ** 12n)
		const supply = 10n ** 18n
		const reserve = 10n ** 12n
		await mint(1n, 1n, supply)
		await fee(1n, 1n, supply - reserve + 1n)
		expect((await question(1n, 1n))[0].wholeUnits).toBe(supply)
		await fee(1n, 1n, supply - reserve)
		expect(await quote(1n, 1n, supply)).toEqual([reserve, reserve])
		await mint(1n, 1n, reserve)
		expect((await question(1n, 1n))[0]).toMatchObject({ wholeUnits: 2n * reserve, outcomeSupplyAttoShares: 2n * supply })
		await redeem(1n, 1n, supply)
		await fee(1n, 1n, 1n)
		expect((await question(1n, 1n))[0].wholeUnits).toBe(reserve)
		await redeem(1n, 1n, supply)
		await mint(1n, 1n, 10n)
		expect((await question(1n, 1n))[0].outcomeSupplyAttoShares).toBe(10n)
	})

	test('lazy fee streams stop above the backing floor without a question checkpoint', async () => {
		await deployLedgerWithFees(10n ** 12n)
		const supply = 10n ** 18n
		const rate = 10n ** 12n
		await mint(1n, 1n, supply)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [1n, 1n, rate * 1_000_000_000n, 1_000_000, 0] }))
		await freeze(1n, 1_000_000)
		expect((await collateralState(1n)).slice(0, 3)).toEqual([rate, rate, supply - rate])
		expect((await question(1n, 1n))[0].wholeUnits).toBe(rate)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [1n, 1n, rate * 1_000_000_000n, 1_000_001, 1_000_000] }))
		expect((await question(1n, 1n))[0].scaledFeeCashPerSecond).toBe(0n)
	})

	test('rounded backing floors survive partial burns, replacement and later finality', async () => {
		const minimum = 37n * 10n ** 16n
		await deployLedgerWithFees(minimum)
		await mint(1n, 1n, 101n)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [1n, 1n, 9n * 1_000_000_000n, 100, 0] }))
		await redeem(1n, 1n, 13n, 3)
		await freeze(1n, 100)
		const state = (await question(1n, 1n))[0]
		const reserve = (state.outcomeSupplyAttoShares * minimum + 10n ** 18n - 1n) / 10n ** 18n
		expect(state.wholeUnits).toBeGreaterThanOrEqual(reserve)
		expect((await collateralState(1n))[0]).toBe(state.wholeUnits)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [1n, 1n, 1n * 1_000_000_000n, 200, 100] }))
		await freeze(1n, 200)
		const finalBacking = (await question(1n, 1n))[0].wholeUnits
		// Whole-second streams may leave less than one raw unit above the floor.
		expect(finalBacking).toBeGreaterThanOrEqual(reserve)
		expect(finalBacking).toBeLessThanOrEqual(reserve + 1n)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [1n, 1n, 0n * 1_000_000_000n, 0, 200] }))
		await schedule(1n, 1n, 201, 200)
		await freeze(1n, 202)
		expect(await quote(1n, 1n, state.outcomeSupplyAttoShares)).toEqual([finalBacking, finalBacking])
		await redeem(1n, 1n, state.outcomeSupplyAttoShares, 202)
	})

	test('individual finalization and fork sealing reserve disjoint claims at a shared deadline', async () => {
		await mint(1n, 1n, 100n)
		await mint(1n, 2n, 200n)
		await mint(1n, 3n, 300n)
		for (const id of [1n, 2n]) await schedule(1n, id, 100)
		const finalize = (timestamp: number) => writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'finalizeQuestion', args: [1n, 1n, timestamp] }))
		await finalize(100)
		expect((await question(1n, 1n))[1]).toBe(0n)
		await finalize(101)
		const frozen = (await question(1n, 1n))[1]
		expect(frozen).not.toBe(0n)
		expect((await question(1n, 2n))[1]).toBe(0n)
		expect((await collateralState(1n)).slice(0, 2)).toEqual([500n, 500n])
		await seal(1n, 101)
		expect((await collateralState(1n)).slice(0, 2)).toEqual([300n, 300n])
		expect((await question(1n, 1n))[1]).toBe(frozen)
		expect((await question(1n, 2n))[1]).not.toBe(0n)
		await child(1n, 300n)
		expect(await quote(2n, 1n, 100n)).toEqual([0n, 0n])
		expect(await quote(2n, 2n, 200n)).toEqual([0n, 0n])
		expect(await quote(2n, 3n, 300n)).toEqual([300n, 300n])
		await redeem(1n, 1n, 100n, 101)
		await redeem(1n, 2n, 200n, 101)
		expect(await quote(1n, 1n, 100n)).toEqual([0n, 0n])
	})

	test('bulk freezes carry their watermark through burns and sibling forks without reserving prior claims again', async () => {
		for (const id of [1n, 2n, 3n]) {
			await mint(1n, id, 100n)
			await schedule(1n, id, Number(id) * 100)
		}
		const reserve = (id: bigint) => client.readContract({ ...target(), functionName: 'frozenStates', args: [id] })
		await freeze(1n, 101)
		const [, first] = await question(1n, 1n)
		await redeem(1n, 1n, 40n, 150)
		await seal(1n, 200)
		expect([...(await reserve(first))]).toEqual([60n, 60_000_000_000n, 1n])
		expect((await collateralState(1n)).slice(0, 2)).toEqual([200n, 200n])

		// The second deadline equals the fork time. Both children inherit it live.
		await child(1n, 200n)
		await child(1n, 100n)
		for (const [id, payout] of [
			[2n, 100n],
			[3n, 50n],
		] as const) {
			await freeze(id, 201)
			const [, second] = await question(id, 2n)
			expect([...(await reserve(second))]).toEqual([payout, 100_000_000_000n, id])
			await redeem(id, 2n, 100n, 250)
			await freeze(id, 301)
			const [, third] = await question(id, 3n)
			expect([...(await reserve(third))]).toEqual([payout, 100_000_000_000n, id])
			expect((await collateralState(id)).slice(0, 2)).toEqual([0n, 0n])
			expect(await quote(id, 1n, 60n)).toEqual([0n, 0n])
		}
		expect([...(await reserve(first))]).toEqual([60n, 60_000_000_000n, 1n])
		await redeem(1n, 1n, 60n, 200)
		expect([...(await reserve(first))]).toEqual([0n, 0n, 1n])
	})

	test('frozen-claim and child-collateral state events report units in the same descaled measure as totals and redemptions', async () => {
		const settlementEvents = async (hash: Hash) => (await client.getTransactionReceipt({ hash })).logs.map(log => decodeEventLog({ abi: artifact.abi, data: log.data, topics: log.topics }))
		const frozenClaims = async (hash: Hash) => {
			for (const event of await settlementEvents(hash)) if (event.eventName === 'FinalClaimsFrozen') return event.args
			throw new Error('Missing FinalClaimsFrozen event')
		}
		const redemption = async (hash: Hash) => {
			for (const event of await settlementEvents(hash)) if (event.eventName === 'SettlementRedeemed') return event.args
			throw new Error('Missing SettlementRedeemed event')
		}
		const createdCollateralState = async (hash: Hash) => {
			for (const event of await settlementEvents(hash)) if (event.eventName === 'CollateralStateCreated') return event.args
			throw new Error('Missing CollateralStateCreated event')
		}
		await mint(1n, 1n, 100n)
		await mint(1n, 2n, 300n)
		await schedule(1n, 1n, 100)
		const frozen = await frozenClaims(await freeze(1n, 101))
		expect((await collateralState(1n))[1]).toBe(300n)
		expect(frozen.collateralStateId).toBe(1n)
		expect(frozen.frozenStateId).toBe(1n)
		expect(frozen.wholeUnits).toBe(100n)
		expect(frozen.rawCash).toBe(100n)
		const redeemed = await redemption(await redeem(1n, 1n, 100n, 101))
		expect(redeemed.wholeUnits).toBe(frozen.wholeUnits)
		await seal(1n, 101)
		const created = await createdCollateralState(await child(1n, 300n))
		expect(created.collateralStateId).toBe(2n)
		expect(created.sourceStateId).toBe(1n)
		expect(created.wholeUnits).toBe((await collateralState(2n))[1])
		expect(created.wholeUnits).toBe(300n)
	})

	test('strict finality cutoff preserves finalized parent money and interrupts equal-deadline claims', async () => {
		await mint(1n, 1n, 100n)
		await mint(1n, 2n, 200n)
		await mint(1n, 3n, 300n)
		await schedule(1n, 1n, 99)
		await schedule(1n, 2n, 100)
		await seal(1n, 100)
		expect((await collateralState(1n)).slice(0, 2)).toEqual([500n, 500n])
		expect((await question(1n, 1n))[1]).toBe(1n)
		expect((await question(1n, 2n))[1]).toBe(0n)
		await child(1n, 250n)
		await expect(redeem(2n, 1n, 100n, 100)).rejects.toThrow('Use source final claim')
		await redeem(1n, 1n, 100n, 100)
		expect(await quote(2n, 1n, 100n)).toEqual([0n, 0n])
		expect([...(await client.readContract({ ...target(), functionName: 'frozenStates', args: [1n] }))]).toEqual([0n, 0n, 1n])
		expect((await collateralState(2n)).slice(0, 2)).toEqual([250n, 500n])
		await freeze(2n, 100)
		expect((await collateralState(2n)).slice(0, 2)).toEqual([250n, 500n])
		expect((await question(2n, 2n))[1]).toBe(0n)
		await freeze(2n, 101)
		expect((await collateralState(2n)).slice(0, 2)).toEqual([150n, 300n])
		expect((await question(2n, 2n))[1]).toBe(2n)
		expect(await quote(2n, 2n, 200n)).toEqual([100n, 200n])
	})

	test('a real partial maturity on a full timestamp path does not charge the caller for copied ancestors', async () => {
		for (let bit = 0; bit < 48; bit++) {
			const questionId = BigInt(bit + 1)
			await mint(1n, questionId, 1n)
			await schedule(1n, questionId, Number(1n << BigInt(bit)))
		}
		const hash = await freeze(1n, 2)
		const gas = (await client.waitForTransactionReceipt({ hash })).gasUsed
		if (process.env['COMMITMENT_REPORT_GAS'] === '1') console.log({ partialTimestampMaturityGas: gas })
		expect(gas).toBeLessThan(600_000n)
		expect((await collateralState(1n)).slice(0, 2)).toEqual([47n, 47n])
		expect(await quote(1n, 1n, 1n)).toEqual([1n, 1n])
		expect((await question(1n, 2n))[1]).toBe(0n)
	})

	test('#2003 a partial redemption leaves the unpaid winning shares eligible for repair', async () => {
		await mint(1n, 1n, 100n)
		await seal(1n, 0)
		await child(1n, 50n)
		const cutoff = 3 * 86_400 + 2
		await schedule(2n, 1n, cutoff - 1)
		await redeem(2n, 1n, 20n, cutoff)
		// The unpaid shares leave the underwritten basket but keep their claim on a donation.
		expect((await collateralState(2n))[0]).toBe(0n)
		expect((await question(2n, 1n))[1]).not.toBe(0n)
		expect(await quote(2n, 1n, 80n)).toEqual([40n, 80n])
		await repair(2n, 40n)
		expect(await quote(2n, 1n, 80n)).toEqual([80n, 80n])
		expect((await collateralState(2n))[0]).toBe(0n)
	})

	describe('#2039 mature claims in an underfunded collateral state', () => {
		const cutoff = 3 * 86_400 + 2
		const finalize = (id: bigint) => writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'finalizeQuestion', args: [2n, id, cutoff] }))
		const deficit = () => client.readContract({ ...target(), functionName: 'repairDeficit', args: [2n] })
		const repairEvent = async (hash: Hash) => {
			const events = (await client.getTransactionReceipt({ hash })).logs.map(log => decodeEventLog({ abi: artifact.abi, data: log.data, topics: log.topics }))
			return events.find(event => event.eventName === 'CollateralStateRepaired')?.args
		}
		const reserve = async (id: bigint) => [...(await client.readContract({ ...target(), functionName: 'frozenStates', args: [id] }))]
		/** Questions 1 and 2 mature with 100 and 200 units; question 3 keeps 300 live units. The child holds half of par. */
		const impair = async (cash = 300n) => {
			for (const id of [1n, 2n, 3n]) await mint(1n, id, id * 100n)
			await seal(1n, 0)
			await child(1n, cash)
			for (const id of [1n, 2n]) await schedule(2n, id, cutoff - 1)
		}

		test('each finalization leaves the active basket at the current rate and joins one repairable reserve', async () => {
			await impair()
			await finalize(1n)
			expect((await collateralState(2n)).slice(0, 2)).toEqual([250n, 500n])
			const [, reserveId] = await question(2n, 1n)
			await finalize(2n)
			expect((await collateralState(2n)).slice(0, 2)).toEqual([150n, 300n])
			expect((await question(2n, 2n))[1]).toBe(reserveId)
			expect(await reserve(reserveId)).toEqual([150n, 300_000_000_000n, 2n])
			// A repeated call changes nothing, and the donation owed is unchanged throughout.
			await finalize(1n)
			expect(await reserve(reserveId)).toEqual([150n, 300_000_000_000n, 2n])
			expect(await deficit()).toBe(300n)
			await redeem(2n, 2n, 100n, cutoff)
			expect(await quote(2n, 2n, 100n)).toEqual([50n, 100n])
			expect(await deficit()).toBe(250n)
			// The reserve still holds 200 units and the basket 300, both at half rate.
			expect(await repairEvent(await repair(2n, 250n))).toEqual({ collateralStateId: 2n, rawCash: 250n, reserveRawCash: 100n })
			expect(await deficit()).toBe(0n)
			expect((await collateralState(2n)).slice(0, 2)).toEqual([300n, 300n])
			for (const [id, shares] of [
				[1n, 100n],
				[2n, 100n],
				[3n, 300n],
			] as const) {
				expect(await quote(2n, id, shares)).toEqual([shares, shares])
				await redeem(2n, id, shares, cutoff)
			}
			expect(await reserve(reserveId)).toEqual([0n, 0n, 2n])
			expect((await collateralState(2n)).slice(0, 2)).toEqual([0n, 0n])
		})

		test('a repair before any finalization reports no reserve share', async () => {
			await impair()
			expect(await repairEvent(await repair(2n, 300n))).toEqual({ collateralStateId: 2n, rawCash: 300n, reserveRawCash: 0n })
		})

		test('a redemption is priced against the reserve it joins, not against its own release', async () => {
			await impair(305n)
			await finalize(1n)
			// Question 1 released 50 for 100 units. Question 2 releases 102 for 200 units, so the joined
			// reserve holds 152 for 300 units, and 200 of those are worth 101.
			expect(await quote(2n, 2n, 200n)).toEqual([101n, 200n])
			await redeem(2n, 2n, 200n, cutoff)
			const [, reserveId] = await question(2n, 1n)
			expect(await reserve(reserveId)).toEqual([51n, 100_000_000_000n, 2n])
		})

		test('a redemption previews exactly what joining the shared reserve pays', async () => {
			await impair()
			await finalize(1n)
			for (const shares of [1n, 33n, 67n, 199n, 200n]) {
				const preview = await client.readContract({ ...target(), functionName: 'previewRedemptionWithFeeCutoff', args: [2n, 2n, shares, cutoff, cutoff] })
				const { result } = await client.simulateContract({ ...target(), functionName: 'redeem', args: [2n, 2n, shares, cutoff] })
				expect([...preview]).toEqual(result.slice(0, 2))
			}
		})

		test('an emptied basket reopens at par while the reserve stays repairable', async () => {
			await impair()
			for (const id of [1n, 2n]) await finalize(id)
			const [, reserveId] = await question(2n, 1n)
			await redeem(2n, 3n, 300n, cutoff)
			expect((await collateralState(2n)).slice(0, 2)).toEqual([0n, 0n])
			expect(await deficit()).toBe(150n)
			await mint(2n, 4n, 70n)
			await schedule(2n, 4n, cutoff)
			// A funded claim keeps its own par reserve, so it never shares the earlier loss.
			await freeze(2n, cutoff + 1)
			const [, fundedId] = await question(2n, 4n)
			expect(fundedId).not.toBe(reserveId)
			expect(await reserve(fundedId)).toEqual([70n, 70_000_000_000n, 2n])
			expect(await deficit()).toBe(150n)
			expect(await repairEvent(await repair(2n, 150n))).toEqual({ collateralStateId: 2n, rawCash: 150n, reserveRawCash: 150n })
			expect(await quote(2n, 1n, 100n)).toEqual([100n, 100n])
			expect(await quote(2n, 2n, 200n)).toEqual([200n, 200n])
			expect((await collateralState(2n)).slice(0, 2)).toEqual([0n, 0n])
		})

		test('a fork seal leaves the reserve at its source and passes children only the live claims', async () => {
			await impair()
			await finalize(1n)
			const [, reserveId] = await question(2n, 1n)
			await seal(2n, cutoff)
			// The bulk freeze adds the other mature claim to the same reserve.
			expect((await question(2n, 2n))[1]).toBe(reserveId)
			expect(await reserve(reserveId)).toEqual([150n, 300_000_000_000n, 2n])
			expect(await client.readContract({ ...target(), functionName: 'requiredForkCash', args: [2n] })).toBe(300n)
			await child(2n, 150n)
			expect((await collateralState(3n)).slice(0, 2)).toEqual([150n, 300n])
			for (const id of [1n, 2n]) {
				expect(await quote(3n, id, 100n)).toEqual([0n, 0n])
				expect(await client.readContract({ ...target(), functionName: 'hasLiveForkRecoveryRight', args: [2n, id, cutoff] })).toBe(false)
			}
			expect(await client.readContract({ ...target(), functionName: 'repairDeficit', args: [3n] })).toBe(150n)
			await redeem(2n, 1n, 100n, cutoff)
			await redeem(2n, 2n, 200n, cutoff)
			expect(await reserve(reserveId)).toEqual([0n, 0n, 2n])
		})
	})

	test('runoff redemptions preview exactly and conserve the residual through maturity', async () => {
		await mint(1n, 1n, 3n)
		await mint(1n, 2n, 1n)
		await seal(1n, 0)
		await child(1n, 2n)
		const cutoff = 3 * 86_400 + 2
		await schedule(2n, 1n, cutoff - 1)
		for (const timestamp of [cutoff - 1, cutoff]) {
			await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'checkpointFees', args: [2n, timestamp] }))
			for (const shares of [1n, 2n, 3n]) {
				const preview = await client.readContract({ ...target(), functionName: 'previewRedemptionWithFeeCutoff', args: [2n, 1n, shares, timestamp, timestamp] })
				const { result } = await client.simulateContract({ ...target(), functionName: 'redeem', args: [2n, 1n, shares, timestamp] })
				expect([...preview]).toEqual(result.slice(0, 2))
				// Maturity first reserves floor(1.5) raw units, so a partial burn can round down once more.
				if (shares === 2n) expect(preview[0]).toBe(timestamp === cutoff ? 0n : 1n)
				if (shares === 3n) expect(preview[0]).toBe(1n)
			}
		}
		const [cash] = await client.readContract({ ...target(), functionName: 'redemptionValueAtCheckpoint', args: [2n, 1n, 2n] })
		expect(cash).toBe(0n)
		await redeem(2n, 1n, 2n, cutoff)
		const [residual] = await client.readContract({ ...target(), functionName: 'redemptionValueAtCheckpoint', args: [2n, 1n, 1n] })
		const [remainingCash] = await collateralState(2n)
		// The last burn takes the whole reserve, so no rounding stays behind.
		expect(residual).toBe(1n)
		expect(cash + residual + remainingCash).toBe(2n)
	})

	test('named and fork-bulk finality preserve custody with bounded rounding dust', async () => {
		for (const id of [1n, 2n, 3n, 4n]) await mint(1n, id, 1_000n)
		await seal(1n, 0)
		await child(1n, 2_002n)
		const cutoff = 3 * 86_400 + 2
		for (const id of [1n, 2n]) await schedule(2n, id, cutoff - 1)
		await schedule(2n, 3n, cutoff)
		const ethereum = getAnvilWindowEthereum()
		const prior = await ethereum.anvilSnapshot()
		const settle = async (named: boolean) => {
			if (named) {
				for (const id of [1n, 2n]) {
					await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'finalizeQuestion', args: [2n, id, cutoff] }))
				}
			}
			await seal(2n, cutoff)
			const frozenIds = await Promise.all([1n, 2n, 3n, 4n].map(async id => (await question(2n, id))[1]))
			expect(frozenIds.slice(0, 2).every(id => id !== 0n)).toBe(true)
			expect(frozenIds.slice(2)).toEqual([0n, 0n])
			const frozen = await Promise.all([...new Set(frozenIds.slice(0, 2))].map(id => client.readContract({ ...target(), functionName: 'frozenStates', args: [id] })))
			const [liveCash] = await collateralState(2n)
			expect(frozen.reduce((sum, [cash]) => sum + cash, liveCash)).toBe(2_002n)
			return { liveCash }
		}
		const named = await settle(true)
		await ethereum.anvilRevert(prior)
		const bulk = await settle(false)
		// Each named checkpoint leaves at most one more raw unit of rounding with the live claims.
		expect(named.liveCash - bulk.liveCash).toBeLessThanOrEqual(1n)
		expect(named.liveCash).toBeGreaterThanOrEqual(bulk.liveCash)
		expect(bulk.liveCash).toBe(1_001n)
	})

	test('the first child finalization stays within budget on a full-depth shared deadline path', async () => {
		for (let bit = 0; bit < 48; bit++) {
			const id = BigInt(bit + 1)
			await mint(1n, id, 1n)
			await schedule(1n, id, Number(1n << BigInt(bit)))
		}
		// Keep the deepest leaf populated when one claim is finalized. That
		// forces the write to copy the path instead of pruning its last node.
		await mint(1n, 49n, 1n)
		await schedule(1n, 49n, 3)
		await mint(1n, 50n, 1n)
		await schedule(1n, 50n, 2)
		await seal(1n, 0)
		await child(1n, 50n)
		const hash = await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'finalizeQuestion', args: [2n, 2n, 3 * 86_400 + 1] }))
		const gas = (await client.getTransactionReceipt({ hash })).gasUsed
		if (process.env['COMMITMENT_REPORT_GAS'] === '1') console.log({ fullDepthChildFinalizationGas: gas })
		expect(gas).toBeLessThan(3_000_000n)
		expect((await question(2n, 2n))[1]).not.toBe(0n)
		expect((await question(2n, 50n))[1]).toBe(0n)
		expect((await question(1n, 2n))[1]).toBe(0n)
	})

	test('lifetime finality prefixes can exceed live precision bounds while inherited claims remain exact', async () => {
		const maximum = ((1n << 128n) - 1n) / 1_000_000_000n
		await mint(1n, 1n, maximum)
		await schedule(1n, 1n, 10)
		await freeze(1n, 11)
		await redeem(1n, 1n, maximum, 11)
		expect((await collateralState(1n)).slice(0, 2)).toEqual([0n, 0n])
		await mint(1n, 2n, maximum, 12)
		await schedule(1n, 2n, 20, 12)
		await schedule(1n, 2n, 0, 12)
		await freeze(1n, 21)
		expect((await collateralState(1n)).slice(0, 2)).toEqual([maximum, maximum])
		await schedule(1n, 2n, 30, 21)
		await freeze(1n, 31)
		expect((await collateralState(1n)).slice(0, 2)).toEqual([0n, 0n])
		expect(await quote(1n, 2n, maximum)).toEqual([maximum, maximum])
		await freeze(1n, 31)
		await seal(1n, 31)
		await child(1n, 0n)
		await mint(2n, 3n, maximum, 31)
		const deadline = 31 + 3 * 86_400 + 1
		await schedule(2n, 3n, deadline, 31)
		await freeze(2n, deadline + 1)
		expect((await collateralState(2n)).slice(0, 2)).toEqual([0n, 0n])
		expect(await quote(2n, 3n, maximum)).toEqual([maximum, maximum])
		expect(await quote(2n, 2n, maximum)).toEqual([0n, 0n])
		expect(await quote(1n, 2n, maximum)).toEqual([maximum, maximum])
	})

	test('zero-unit final claims stay in the source when a fork has no funded final tranche', async () => {
		await mint(1n, 1n, 100n)
		await redeem(1n, 1n, 100n)
		await schedule(1n, 1n, 99)
		expect(await client.readContract({ ...target(), functionName: 'hasLiveForkRecoveryRight', args: [1n, 1n, 100] })).toBe(false)
		await seal(1n, 100)
		expect((await question(1n, 1n))[1]).toBe(0n)
		expect(await client.readContract({ ...target(), functionName: 'hasLiveForkRecoveryRight', args: [1n, 1n, 0] })).toBe(false)
	})

	test('fork recovery eligibility preserves exact cutoffs without adding a child response floor', async () => {
		const live = (collateralStateId: bigint, questionId: bigint, timestamp: number) =>
			client.readContract({ address, abi: parseAbi(['function hasLiveForkRecoveryRight(uint64 collateralStateId,uint256 questionId,uint48 forkTimestamp) view returns(bool)']), functionName: 'hasLiveForkRecoveryRight', args: [collateralStateId, questionId, timestamp] })
		await mint(1n, 1n, 100n)
		await mint(1n, 2n, 200n)
		await mint(1n, 3n, 300n)
		await schedule(1n, 1n, 99)
		await schedule(1n, 2n, 100)
		expect(await live(1n, 1n, 100)).toBe(false)
		expect(await live(1n, 2n, 100)).toBe(true)
		expect(await live(1n, 3n, 100)).toBe(true)
		expect(await live(1n, 4n, 100)).toBe(false)
		await seal(1n, 100)
		expect(await live(1n, 1n, 100)).toBe(false)
		expect(await live(1n, 2n, 1_000_000)).toBe(true)
		await child(1n, 250n)
		expect(await live(2n, 1n, 101)).toBe(false)
		expect(await live(2n, 2n, 100)).toBe(true)
		expect(await live(2n, 2n, 101)).toBe(false)
		expect(await live(2n, 2n, 101 + 3 * 86_400)).toBe(false)
		await seal(2n, 100)
		expect(await live(2n, 2n, 1_000_000)).toBe(true)
	})

	test('same-deadline aggregation, canceled deadlines and partial redemption preserve frozen budgets', async () => {
		await mint(1n, 1n, 100n)
		await mint(1n, 2n, 200n)
		await fee(1n, 2n, 20n)
		await schedule(1n, 1n, 50)
		await schedule(1n, 2n, 50)
		await redeem(1n, 1n, 10n)
		await schedule(1n, 2n, 0)
		await freeze(1n, 50)
		expect((await collateralState(1n)).slice(0, 3)).toEqual([270n, 270n, 20n])
		await freeze(1n, 51)
		expect((await collateralState(1n)).slice(0, 3)).toEqual([180n, 180n, 20n])
		await expect(schedule(1n, 1n, 100, 51)).rejects.toThrow('Final claim fees closed')
		await expect(fee(1n, 1n, 1n, 51)).rejects.toThrow('Final claim fees closed')
		await redeem(1n, 1n, 90n, 51)
		expect((await collateralState(1n)).slice(0, 3)).toEqual([180n, 180n, 20n])
	})

	test('nested branches isolate current state without replaying ancestors', async () => {
		await mint(1n, 1n << 255n, 100n)
		await mint(1n, (1n << 255n) + 1n, 100n)
		let current = 1n
		for (let depth = 0; depth < 12; depth++) {
			await seal(current)
			await child(current, 200n - BigInt(depth) * 2n)
			current++
			await redeem(current, 1n << 255n, 1n)
			await redeem(current, (1n << 255n) + 1n, 1n)
		}
		expect((await question(current, 1n << 255n))[0].outcomeSupplyAttoShares).toBe(88n)
		expect((await question(1n, 1n << 255n))[0].outcomeSupplyAttoShares).toBe(100n)
		const estimate = await client.estimateContractGas({ ...target(), functionName: 'redeem', args: [current, 1n << 255n, 1n, 0] })
		expect(estimate).toBeLessThan(500_000n)
	})

	test('unauthorized callers cannot create virtual funding or consume claims', async () => {
		const outsider = createWriteClient(getAnvilWindowEthereum(), TEST_ADDRESSES[1])
		await expect(writeContractAndWait(outsider, () => outsider.writeContract({ ...target(), functionName: 'mint', args: [1n, 1n, 100n, 0] }))).rejects.toThrow('Only settlement authority')
		await expect(writeContractAndWait(outsider, () => outsider.writeContract({ ...target(), functionName: 'createChildCollateralState', args: [1n, 0n] }))).rejects.toThrow('Only settlement authority')
	})

	test('aggregate time fees materialize question units once and preserve replacement boundaries', async () => {
		await mint(1n, 1n, 1_000n)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [1n, 1n, 7n * 1_000_000_000n, 100, 0] }))
		await freeze(1n, 40)
		expect((await collateralState(1n)).slice(0, 3)).toEqual([720n, 720n, 280n])
		expect((await question(1n, 1n))[0].wholeUnits).toBe(720n)
		await mint(1n, 2n, 200n, 40)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [1n, 2n, 2n * 1_000_000_000n, 100, 40] }))
		await freeze(1n, 80)
		expect((await question(1n, 1n))[0].wholeUnits).toBe(440n)
		expect((await question(1n, 2n))[0].wholeUnits).toBe(120n)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [1n, 1n, 3n * 1_000_000_000n, 140, 80] }))
		await freeze(1n, 140)
		expect((await collateralState(1n)).slice(0, 3)).toEqual([340n, 340n, 860n])
		expect((await question(1n, 1n))[0].wholeUnits).toBe(260n)
		expect((await question(1n, 2n))[0].wholeUnits).toBe(80n)
		await redeem(1n, 1n, 1_000n, 140)
		await redeem(1n, 2n, 200n, 140)
		expect((await collateralState(1n)).slice(0, 3)).toEqual([0n, 0n, 860n])
	})

	test('runoff never charges paused fees even after the old stream expires', async () => {
		await mint(1n, 1n, 1_000n)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [1n, 1n, 10n * 1_000_000_000n, 90, 0] }))
		await seal(1n, 20)
		await child(1n, 400n)
		await freeze(2n, 60)
		expect((await question(2n, 1n))[0].wholeUnits).toBe(800n)
		await freeze(2n, 1_000)
		expect((await collateralState(2n)).slice(0, 3)).toEqual([400n, 800n, 0n])
		await child(1n, 0n)
		await freeze(3n, 1_000)
		expect((await question(3n, 1n))[0].wholeUnits).toBe(800n)
		expect((await collateralState(3n)).slice(0, 3)).toEqual([0n, 800n, 0n])
	})

	test('an explicit pause skips future fees and a full burn removes future stream liability', async () => {
		await mint(1n, 1n, 1_000n)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [1n, 1n, 10n * 1_000_000_000n, 100, 0] }))
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'setFeeAccrualEnabled', args: [1n, false, 30] }))
		await freeze(1n, 70)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'setFeeAccrualEnabled', args: [1n, true, 70] }))
		await freeze(1n, 90)
		expect((await question(1n, 1n))[0].wholeUnits).toBe(500n)
		expect((await collateralState(1n)).slice(0, 3)).toEqual([500n, 500n, 500n])
		await redeem(1n, 1n, 1_000n, 90)
		await freeze(1n, 1_000)
		expect((await collateralState(1n)).slice(0, 3)).toEqual([0n, 0n, 500n])
	})

	test('fee clock example counts only funded seconds while finality waits for pool time', async () => {
		const enabled = (id: bigint, on: boolean, time: number) => writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'setFeeAccrualEnabled', args: [id, on, time] }))
		await mint(1n, 1n, 1_000n, 100)
		await mint(1n, 2n, 100n, 100)
		await schedule(1n, 2n, 135, 100)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [1n, 1n, 1_000_000_000n, 205, 100] }))
		await enabled(1n, false, 110)
		await enabled(1n, true, 120)
		await seal(1n, 130)
		expect((await collateralState(1n)).slice(0, 3)).toEqual([1_080n, 1_080n, 20n])

		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'createChildCollateralState', args: [1n, 1_080n] }))
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'setFeeClock', args: [2n, 200] }))
		await enabled(2n, true, 130)
		await freeze(2n, 135)
		expect((await collateralState(2n)).slice(0, 3)).toEqual([1_075n, 1_075n, 5n])
		expect((await question(2n, 1n))[0].wholeUnits).toBe(975n)
		expect((await question(2n, 2n))[1]).toBe(0n)
		await freeze(2n, 136)
		expect((await collateralState(2n)).slice(0, 3)).toEqual([975n, 975n, 5n])
		expect((await question(2n, 2n))[1]).not.toBe(0n)
	})

	test('native fee deadlines expire during fork pauses and never back-charge across two forks or runoff', async () => {
		const clockAbi = parseAbi(['function setFeeClock(uint64 collateralStateId,uint48 nativeTimestamp)', 'function feeTimestamp(uint64 collateralStateId) view returns(uint48)'])
		const enabled = (collateralStateId: bigint, on: boolean, time: number) => writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'setFeeAccrualEnabled', args: [collateralStateId, on, time] }))
		const clock = (collateralStateId: bigint, time: number) => writeContractAndWait(client, () => client.writeContract({ address, abi: clockAbi, functionName: 'setFeeClock', args: [collateralStateId, time] }))
		const checkProjectedRedemption = async (collateralStateId: bigint, timestamp: number, expectedCash: bigint) => {
			const args = [collateralStateId, 2n, 1_000n, timestamp] as const
			const preview = await client.readContract({ ...target(), functionName: 'previewRedemptionWithFeeCutoff', args: [...args, timestamp] })
			const execution = await client.simulateContract({ ...target(), functionName: 'redeem', args })
			expect(preview[0]).toBe(expectedCash)
			expect(execution.result[0]).toBe(preview[0])
		}
		await mint(1n, 1n, 1_000n)
		await mint(1n, 2n, 1_000n)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [1n, 1n, 1n * 1_000_000_000n, 200, 0] }))
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [1n, 2n, 2n * 1_000_000_000n, 500, 0] }))
		await seal(1n, 100)
		await child(1n, 1_700n)
		await enabled(2n, false, 100)
		await clock(2n, 400)
		await enabled(2n, true, 100)
		await checkProjectedRedemption(2n, 150, 700n)
		await freeze(2n, 150)
		expect((await question(2n, 1n))[0].wholeUnits).toBe(900n)
		expect((await question(2n, 2n))[0].wholeUnits).toBe(700n)
		await expect(clock(2n, 500)).rejects.toThrow('Pause fees before clock change')
		await seal(2n, 150)
		await child(2n, 1_000n)
		await enabled(3n, false, 150)
		await clock(3n, 475)
		await enabled(3n, true, 150)
		await checkProjectedRedemption(3n, 200, 437n)
		await freeze(3n, 160)
		expect((await question(3n, 2n))[0].wholeUnits).toBe(700n)
		await freeze(3n, 200)
		expect(await client.readContract({ address, abi: clockAbi, functionName: 'feeTimestamp', args: [3n] })).toBe(525n)
		expect((await question(3n, 1n))[0].wholeUnits).toBe(900n)
		expect((await question(3n, 2n))[0].wholeUnits).toBe(700n)
		expect((await collateralState(3n)).slice(0, 3)).toEqual([1_000n, 1_600n, 0n])
		await schedule(3n, 2n, 300, 200)
		await enabled(3n, false, 200)
		await expect(clock(3n, 524)).rejects.toThrow('Fee clock cannot go backwards')
	})

	test('a prepared child may hold a future native fee anchor while accrual stays disabled', async () => {
		const clockAbi = parseAbi(['function setFeeClock(uint64 collateralStateId,uint48 nativeTimestamp)', 'function feeTimestamp(uint64 collateralStateId) view returns(uint48)'])
		await seal(1n)
		await child(1n, 0n)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'setFeeAccrualEnabled', args: [2n, false, 0] }))
		const future = Number((await client.getBlock()).timestamp) + 100
		await writeContractAndWait(client, () => client.writeContract({ address, abi: clockAbi, functionName: 'setFeeClock', args: [2n, future] }))
		expect(await client.readContract({ address, abi: clockAbi, functionName: 'feeTimestamp', args: [2n] })).toBe(BigInt(future))
		await expect(writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'setFeeAccrualEnabled', args: [2n, true, 0] }))).rejects.toThrow('Fee activation is in the future')
	})

	test('a bound finality schedule stops the time fee instead of hiding future deductions', async () => {
		await mint(1n, 1n, 1_000n)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [1n, 1n, 5n * 1_000_000_000n, 100, 0] }))
		await schedule(1n, 1n, 80, 40)
		expect((await client.readContract({ ...target(), functionName: 'scaledQuestion', args: [1n, 1n] }))[0].unitsPerSecond).toBe(0n)
		await freeze(1n, 81)
		expect((await collateralState(1n)).slice(0, 3)).toEqual([0n, 0n, 200n])
		expect(await quote(1n, 1n, 1_000n)).toEqual([800n, 800n])
	})
})

describe('Statoblast: immutable settlement Patricia roots', () => {
	const { getAnvilWindowEthereum, setBaselineSnapshot } = useIsolatedAnvilNode()
	let client: WriteClient
	let address: Address
	const target = () => ({ abi: mapArtifact.abi, address })
	// A synthetic 256-level key path exceeds the per-transaction gas cap; production keys are far shallower, so stress writes may set gas.
	const set = (root: bigint, key: bigint, value: bigint, gas?: bigint) => writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'set', args: [root, key, value], ...(gas === undefined ? {} : { gas }) }))
	const get = (root: bigint, key: bigint) => client.readContract({ ...target(), functionName: 'get', args: [root, key] })
	const floor = (root: bigint, key: bigint) => client.readContract({ ...target(), functionName: 'floor', args: [root, key] })

	beforeAll(async () => {
		const ethereum = getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		client = createWriteClient(ethereum, TEST_ADDRESSES[0])
		const receipt = await client.waitForTransactionReceipt({ hash: await client.sendTransaction({ data: `0x${mapArtifact.evm.bytecode.object}` }) })
		if (receipt.contractAddress === undefined) throw new Error('Persistent map deployment address missing')
		address = receipt.contractAddress
		await setBaselineSnapshot()
	})

	test('full-width keys, replacements, deletions and predecessor reads preserve old snapshots', async () => {
		const high = 1n << 255n
		await set(0n, high, 7n)
		await set(1n, 0n, 3n)
		await set(2n, high + 1n, 11n)
		await set(3n, 99n, 13n)
		await set(4n, high, 17n)
		await set(5n, 99n, 0n)
		expect(await get(4n, high)).toBe(7n)
		expect(await get(6n, high)).toBe(17n)
		expect(await floor(6n, high - 1n)).toBe(3n)
		expect(await floor(6n, high)).toBe(17n)
		expect(await floor(6n, (1n << 256n) - 1n)).toBe(11n)
		expect(await floor(4n, high - 1n)).toBe(13n)
		expect(await get(4n, 99n)).toBe(13n)
		expect(await get(6n, 99n)).toBe(0n)
	})

	test('constant-work frozen history appends match sorted ceilings across immutable fork snapshots', async () => {
		const histories: { timestamp: number; value: bigint }[][] = [[]]
		let seed = 31n
		let maximumGas = 0n
		for (let index = 1; index <= 150; index++) {
			seed = (seed * 1664525n + 1013904223n) % (1n << 32n)
			const parent = index > 128 && index % 3 === 0 ? Number(seed % BigInt(histories.length)) : index - 1
			const prior = histories[parent]
			if (prior === undefined) throw new Error('Missing frozen history model')
			const timestamp = (prior.at(-1)?.timestamp ?? 0) + 1 + Number(seed % 13n)
			const value = (1n << 248n) + BigInt(index)
			const hash = await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'appendFrozen', args: [BigInt(parent), timestamp, value] }))
			await set(BigInt(parent), BigInt(timestamp), value)
			expect(await client.readContract({ ...target(), functionName: 'frozenRoots', args: [BigInt(index)] })).toBe(BigInt(index))
			const gas = (await client.waitForTransactionReceipt({ hash })).gasUsed
			if (gas > maximumGas) maximumGas = gas
			const entries = [...prior, { timestamp, value }]
			histories.push(entries)
			for (const root of [parent, index]) {
				const model = histories[root]
				if (model === undefined) throw new Error('Missing frozen fork model')
				for (const cutoff of [0, timestamp, timestamp + 1, Number(seed % BigInt(timestamp + 1))]) {
					const expected = model.find(entry => entry.timestamp >= cutoff)?.value ?? 0n
					expect(await client.readContract({ ...target(), functionName: 'floor', args: [BigInt(root), BigInt(cutoff)] })).toBe(model.filter(entry => entry.timestamp <= cutoff).at(-1)?.value ?? 0n)
					expect(await client.readContract({ ...target(), functionName: 'frozenCeiling', args: [BigInt(root), cutoff] })).toBe(expected)
				}
			}
		}
		expect(maximumGas).toBeLessThan(200_000n)
		if (process.env['COMMITMENT_REPORT_GAS'] === '1') console.log({ frozenHistoryMaximumAppendGas: maximumGas })
		const last = histories.at(-1)?.at(-1)
		if (last === undefined) throw new Error('Missing latest frozen checkpoint')
		await expect(writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'appendFrozen', args: [150n, last.timestamp, 1n] }))).rejects.toThrow('Frozen checkpoints must advance')
		const maximumTime = Number((1n << 48n) - 1n)
		const maximumValue = (1n << 256n) - 1n
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'appendFrozen', args: [150n, maximumTime, maximumValue] }))
		expect(await client.readContract({ ...target(), functionName: 'frozenCeiling', args: [151n, maximumTime] })).toBe(maximumValue)
		expect(await client.readContract({ ...target(), functionName: 'frozenCeiling', args: [150n, maximumTime] })).toBe(0n)
	})

	test('maximum uint48 timestamp depth preserves replacement and production fee-history reads', async () => {
		await set(0n, 0n, 1n)
		for (let bit = 0; bit < 48; bit++) await set(BigInt(bit + 1), 1n << BigInt(bit), 1n)
		const replacement = await client.waitForTransactionReceipt({ hash: await set(49n, 0n, 2n) })
		expect(replacement.gasUsed).toBeLessThanOrEqual(16_777_216n)
		expect(await get(50n, 0n)).toBe(2n)
		expect(await get(49n, 0n)).toBe(1n)
		expect(await floor(50n, 0n)).toBe(2n)
		expect(await floor(50n, (1n << 48n) - 1n)).toBe(1n)
		if (process.env['COMMITMENT_REPORT_GAS'] === '1') console.log({ timestampDepth: 48, replacementGas: replacement.gasUsed })
	})

	test('mixed immutable updates agree with independent sorted-map lookups and prefix boundaries', async () => {
		const values = new Map<bigint, bigint>()
		const snapshots = [new Map<bigint, bigint>()]
		let seed = 19n
		let root = 0n
		for (let index = 0; index < 48; index++) {
			seed = (seed * 6364136223846793005n + 1442695040888963407n) % (1n << 64n)
			const key = (seed % 97n) << BigInt(index % 192)
			const value = BigInt(index + 1)
			await set(root, key, value)
			root++
			values.set(key, value)
			snapshots.push(new Map(values))
		}
		const keys = [...values.keys()].sort((a, b) => {
			if (a === b) return 0
			return a < b ? -1 : 1
		})
		for (const key of keys.filter((_, index) => index % 4 === 0)) {
			const expectedValue = values.get(key)
			if (expectedValue === undefined) throw new Error('Missing test value')
			expect(await get(root, key)).toBe(expectedValue)
			for (const snapshot of [0, 17, 31, Number(root)]) {
				const model = snapshots[snapshot]
				if (model === undefined) throw new Error('Missing persistent map snapshot')
				for (const cutoff of [key - 1n, key, key + 1n, (1n << 256n) - 1n]) {
					if (cutoff < 0n) continue
					const predecessor = [...model.keys()].filter(candidate => candidate <= cutoff).reduce<bigint | undefined>((best, candidate) => (best === undefined || candidate > best ? candidate : best), undefined)
					expect(await floor(BigInt(snapshot), cutoff)).toBe(predecessor === undefined ? 0n : (model.get(predecessor) ?? 0n))
				}
			}
		}
	})

	test('adversarial keys exercise the full 256-bit path without a historical traversal', async () => {
		await set(0n, 0n, 1n)
		let root = 1n
		for (let bit = 0; bit < 256; bit++) {
			await set(root, 1n << BigInt(bit), 1n)
			root++
		}
		expect(await get(root, 1n << 255n)).toBe(1n)
		const gas = await client.estimateContractGas({ ...target(), functionName: 'set', args: [root, 0n, 2n] })
		expect(gas).toBeLessThan(25_000_000n)
		await set(root, 0n, 2n, 25_000_000n)
		expect(await get(root + 1n, 0n)).toBe(2n)
		expect(await get(root, 0n)).toBe(1n)
		expect(await floor(root + 1n, 0n)).toBe(2n)
		expect(await floor(root, 0n)).toBe(1n)
		expect(await floor(root + 1n, (1n << 256n) - 1n)).toBe(1n)
		await set(root + 1n, 0n, 0n, 25_000_000n)
		expect(await get(root + 2n, 0n)).toBe(0n)
		expect(await floor(root + 2n, 0n)).toBe(0n)
		expect(await floor(root + 2n, 1n)).toBe(1n)
		expect(await get(root + 1n, 0n)).toBe(2n)
	})
})
