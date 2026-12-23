import { readOwnerCollateral } from '../../testSupport/capitalLens'
import { beforeAll, describe, expect, test } from 'bun:test'
import { decodeEventLog, parseAbi, toEventSelector, type Address } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as artifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact,
	test_statoblast_UnderwriterLedgerHarness_UnderwriterLedgerHarness as harnessArtifact,
	ReputationToken_ReputationToken as tokenArtifact,
} from '../../types/contractArtifact'
import { useIsolatedAnvilNode } from '../../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { setupTestAccounts } from '../../testSupport/simulator/utils/utilities'
import { deployUnderwriterLedgerHarness, fundCapitalOwners } from './securityPoolCapitalTestComponents'
import { collateralBalance, burnedCollateralBalance, receiptBurns } from './burnEvidence'

const E = 10n ** 18n

describe('Statoblast: individual shared-custody capital', () => {
	const { getAnvilWindowEthereum, setBaselineSnapshot } = useIsolatedAnvilNode()
	let alice: WriteClient
	let bob: WriteClient
	let keeper: WriteClient
	let ledger: Address
	let index: Address
	let harness: Address
	let token: Address
	const account = (client: WriteClient) => alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'ownerAccount', args: [client.account.address] })
	const position = (id: bigint) => alice.readContract({ abi: indexArtifact.abi, address: index, functionName: 'accountOf', args: [id] })
	const price = async (amount: bigint, duration = 100_000) => {
		const now = (await alice.getBlock()).timestamp
		return writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setPrice', args: [amount, Number(now) + duration] }))
	}
	const demand = (amount: bigint) => writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setDemandForPurchase', args: [amount] }))
	const deposit = (client: WriteClient, amount: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address: ledger, functionName: 'deposit', args: [amount] }))
	const authorize = async (client: WriteClient, commitment: bigint) => {
		await writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address: ledger, functionName: 'setCommitment', args: [commitment] }))
		const owner = await account(client)
		if (owner.positionId === 0n) throw new Error('Authorized position missing')
		return owner.positionId
	}
	const setCommitment = (client: WriteClient, commitment: bigint, gasPrice?: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address: ledger, functionName: 'setCommitment', args: [commitment], ...(gasPrice === undefined ? {} : { gasPrice }) }))
	const repSupply = () => alice.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'totalSupply' })
	const withdraw = (client: WriteClient, amount: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address: ledger, functionName: 'withdrawPrincipal', args: [amount, client.account.address] }))

	beforeAll(async () => {
		const ethereum = getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		alice = createWriteClient(ethereum, TEST_ADDRESSES[0])
		bob = createWriteClient(ethereum, TEST_ADDRESSES[1])
		keeper = createWriteClient(ethereum, TEST_ADDRESSES[2])
		const deployment = await deployUnderwriterLedgerHarness(alice)
		harness = deployment.harness
		ledger = deployment.ledger
		token = deployment.token
		index = deployment.index
		await fundCapitalOwners(alice, deployment, [alice, bob, keeper], 10_000n * E)
		await price(E)
		await setBaselineSnapshot()
	})

	test('imported capacity cannot back purchases before the first accepted price', async () => {
		const fresh = await deployUnderwriterLedgerHarness(alice)
		const controller = { abi: harnessArtifact.abi, address: fresh.harness }
		await writeContractAndWait(alice, () => alice.writeContract({ ...controller, functionName: 'beginImport' }))
		await writeContractAndWait(alice, () => alice.writeContract({ ...controller, functionName: 'importChoices', args: [0n, 1n, false] }))
		await writeContractAndWait(alice, () => alice.writeContract({ ...controller, functionName: 'finishImport', args: [0n] }))
		const price = await alice.readContract({ abi: artifact.abi, address: fresh.ledger, functionName: 'conservativePrice' })
		expect(price).toBe(0n)
		expect(await alice.readContract({ abi: indexArtifact.abi, address: fresh.index, functionName: 'coveredCommitmentForNewDemand', args: [price] })).toBe(20n * E)
		const purchase = () => alice.simulateContract({ ...controller, functionName: 'setDemandForPurchase', args: [E] })
		await expect(purchase()).rejects.toThrow('Sale price too old')
		const until = Number((await alice.getBlock()).timestamp + 100_000n)
		await writeContractAndWait(alice, () => alice.writeContract({ ...controller, functionName: 'setPrice', args: [E, until] }))
		await purchase()
	})

	test('remaining active capacity tracks demand, queued reductions and price expiry', async () => {
		const capacity = () => alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'remainingActiveCapacity' })
		await deposit(alice, 210n * E)
		await authorize(alice, 100n * E)
		await demand(80n * E)
		expect(await capacity()).toBe(20n * E)
		await setCommitment(alice, 50n * E)
		expect(await capacity()).toBe(0n)
		await demand(30n * E)
		expect(await capacity()).toBe(20n * E)
		await expect(demand(50n * E + 1n)).rejects.toThrow('Covered commitment insufficient')
		await demand(50n * E)
		expect(await capacity()).toBe(0n)
		await demand(0n)
		expect(await capacity()).toBe(50n * E)
		await getAnvilWindowEthereum().advanceTime(100_001n)
		expect(await capacity()).toBe(50n * E)
		await demand(50n * E)
		expect(await capacity()).toBe(0n)
		await expect(demand(50n * E + 1n)).rejects.toThrow('Covered commitment insufficient')
	})

	test('principal alone authorizes underwriting without an ETH execution deposit', async () => {
		await deposit(alice, 210n * E)
		const id = await authorize(alice, 100n * E)
		expect((await position(id)).commitment).toBe(100n * E)
		expect(await collateralBalance(alice, harness, ledger)).toBe(0n)
	})
	test('#1552 anyone serves exactly the requested reduction once it is ready', async () => {
		await deposit(alice, 210n * E)
		await deposit(bob, 210n * E)
		const id = await authorize(alice, 100n * E)
		await authorize(bob, 100n * E)
		await demand(190n * E)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: artifact.abi, address: ledger, functionName: 'setCommitment', args: [0n] }))
		// Not ready: execution leaves the request queued.
		await writeContractAndWait(keeper, () => keeper.writeContract({ abi: artifact.abi, address: ledger, functionName: 'tryExecuteReduction', args: [id] }))
		expect((await position(id)).commitment).toBe(100n * E)
		await demand(100n * E)
		await writeContractAndWait(keeper, () => keeper.writeContract({ abi: artifact.abi, address: ledger, functionName: 'tryExecuteReduction', args: [id] }))
		expect((await position(id)).commitment).toBe(0n)
		// An unknown position has no request to serve.
		await writeContractAndWait(keeper, () => keeper.writeContract({ abi: artifact.abi, address: ledger, functionName: 'tryExecuteReduction', args: [999n] }))
	})
	test('ReductionExecuted reports the amount removed and no released REP for a partial reduction', async () => {
		await deposit(alice, 210n * E)
		const id = await authorize(alice, 100n * E)
		await demand(100n * E)
		await setCommitment(alice, 70n * E)
		await demand(70n * E)
		const hash = await writeContractAndWait(keeper, () => keeper.writeContract({ abi: artifact.abi, address: ledger, functionName: 'tryExecuteReduction', args: [id] }))
		const receipt = await keeper.getTransactionReceipt({ hash })
		const event = artifact.abi.find(item => item.type === 'event' && item.name === 'ReductionExecuted')
		if (event === undefined) throw new Error('Missing ReductionExecuted event ABI')
		const logs = receipt.logs.filter(log => log.address.toLowerCase() === ledger.toLowerCase() && log.topics[0] === toEventSelector(event))
		expect(logs.map(log => decodeEventLog({ abi: [event], topics: log.topics, data: log.data }).args)).toEqual([{ releasedAttoRep: 0n, commitmentReductionRawCollateral: 30n * E }])
		expect((await position(id)).commitment).toBe(70n * E)
	})

	test('partial reduction reprices retained principal before the next capacity query', async () => {
		await deposit(alice, 210n * E)
		const id = await authorize(alice, 100n * E)
		const before = await position(id)
		await demand(100n * E)
		await setCommitment(alice, 50n * E)
		expect((await position(id)).commitment).toBe(100n * E)

		await demand(50n * E)
		await writeContractAndWait(keeper, () => keeper.writeContract({ abi: artifact.abi, address: ledger, functionName: 'tryExecuteReduction', args: [id] }))
		const after = await position(id)
		expect(after.rep).toBe(before.rep)
		expect(after.commitment).toBe(50n * E)
		expect(after.maxHealthyPrice).toBe(2n * before.maxHealthyPrice)
		const capacity = (atPrice: bigint) => keeper.readContract({ abi: indexArtifact.abi, address: index, functionName: 'coveredCommitmentForNewDemand', args: [atPrice] })
		expect(await capacity(after.maxHealthyPrice)).toBe(after.commitment)
		// Above the ceiling coverage falls gradually instead of dropping to zero.
		expect(await capacity(after.maxHealthyPrice + 1n)).toBeLessThan(after.commitment)
	})

	test('#1326 ready principal is quoted and withdrawn without processing other owners', async () => {
		await deposit(alice, 210n * E)
		await deposit(bob, 210n * E)
		await authorize(alice, 100n * E)
		const otherId = await authorize(bob, 100n * E)
		await demand(200n * E)
		await setCommitment(alice, 0n)
		await demand(100n * E)
		const collateral = await readOwnerCollateral(alice, ledger, alice.account.address)
		expect(collateral[2]).toBe(210n * E)
		await withdraw(alice, collateral[2])
		expect((await position(otherId)).commitment).toBe(100n * E)
		expect((await readOwnerCollateral(alice, ledger, alice.account.address))[0]).toBe(0n)
	})

	test('covered commitment earns more per unit below full coverage, and the uncovered part is burned', async () => {
		await deposit(alice, 105n * E)
		const aliceId = await authorize(alice, 100n * E)
		await demand(100n * E)
		await price(2n * E)
		await deposit(bob, 63n * E)
		const bobId = await authorize(bob, 30n * E)
		// Alice covers 50 and bob 30 of a demand of 100, so covered units earn 0.8 * 1.1 of the fees.
		expect((await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'totals' }))[2]).toBe(80n * E)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'fundFees', value: 100n * E }))
		await getAnvilWindowEthereum().request({ method: 'evm_increaseTime', params: [86_401] })
		await getAnvilWindowEthereum().request({ method: 'evm_mine' })
		await writeContractAndWait(bob, () => bob.writeContract({ abi: artifact.abi, address: ledger, functionName: 'checkpoint' }))
		const earned = async (client: WriteClient, id: bigint) => (await account(client)).feesRawCollateral + (await position(id)).feesRawCollateral
		const close = (actual: bigint, expected: bigint) => {
			expect(actual).toBeGreaterThanOrEqual(expected - 10n)
			expect(actual).toBeLessThanOrEqual(expected + 10n)
		}
		close(await earned(alice, aliceId), 55n * E)
		close(await earned(bob, bobId), 33n * E)
		close(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'pendingBurnCash' }), 12n * E)
	})

	test('a fork choice preserves principal and leaves no ETH funding to transfer', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		const capacity = () => alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'remainingActiveCapacity' })
		expect(await capacity()).toBe(100n * E)
		const forkTime = (await alice.getBlock()).timestamp
		await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setFork', args: [forkTime] }))
		expect(await capacity()).toBe(0n)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'exportChoice', args: [alice.account.address] }))
		expect(await position(id)).toMatchObject({ rep: 105n * E, commitment: 100n * E })
		expect(await collateralBalance(alice, harness, ledger)).toBe(0n)
		await expect(withdraw(alice, E)).rejects.toThrow('Capital universe inactive')
	})

	test('records a standalone change to the authorized owner health target (#1418)', async () => {
		await deposit(alice, 200n * E)
		const setTarget = (target: bigint) => writeContractAndWait(alice, () => alice.writeContract({ abi: artifact.abi, address: ledger, functionName: 'setHealthTarget', args: [target] }))
		await setTarget(15_000n)
		await authorize(alice, 100n * E)
		const receipt = await alice.getTransactionReceipt({ hash: await setTarget(12_000n) })
		expect((await account(alice)).targetHealthFactorBps).toBe(12_000n)
		const [event] = parseAbi(['event HealthTargetSet(address indexed owner, uint256 targetHealthFactorBps)'])
		if (event === undefined) throw new Error('Missing health target event ABI')
		const abi = [event]
		expect(receipt.logs.filter(log => log.topics[0] === toEventSelector(event)).map(log => decodeEventLog({ abi, topics: log.topics, data: log.data }).args)).toEqual([{ owner: alice.account.address, targetHealthFactorBps: 12_000n }])
	})

	test('personal health targets and exact principal survive other owners entering and leaving', async () => {
		await deposit(alice, 110n * E)
		await deposit(bob, 400n * E)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: artifact.abi, address: ledger, functionName: 'setHealthTarget', args: [12_000n] }))
		await expect(authorize(alice, 100n * E)).rejects.toThrow('Chosen health target unmet')
		await deposit(alice, 16n * E)
		const a = await authorize(alice, 100n * E)
		await deposit(alice, 74n * E)
		const b = await authorize(bob, 100n * E)
		await withdraw(bob, 295n * E)
		expect((await account(alice)).freeAttoRep).toBe(0n)
		expect((await position(a)).rep).toBe(200n * E)
		expect((await position(b)).rep).toBe(105n * E)
		expect(await alice.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [ledger] })).toBe(305n * E)
	})

	test('increasing authorized capacity needs only sufficient REP collateral', async () => {
		await deposit(alice, 200n * E)
		const id = await authorize(alice, 100n * E)
		await authorize(alice, 120n * E + 1n)
		expect((await position(id)).commitment).toBe(120n * E + 1n)
		expect(await collateralBalance(alice, harness, ledger)).toBe(0n)
	})

	test('returned demand closes reduction into exact cash and unrelated deficits cannot seize that cash', async () => {
		await deposit(alice, 210n * E)
		await deposit(bob, 105n * E)
		const a = await authorize(alice, 100n * E)
		await authorize(bob, 100n * E)
		await demand(200n * E)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: artifact.abi, address: ledger, functionName: 'setCommitment', args: [0n] }))
		await demand(100n * E)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: artifact.abi, address: ledger, functionName: 'tryExecuteReduction', args: [a] }))
		expect((await position(a)).releasedRep).toBe(210n * E)
		await price(2n * E)
		await withdraw(alice, 210n * E)
		expect((await account(alice)).freeAttoRep).toBe(0n)
	})

	test('#1332 stale prepaid income stays with old healthy commitments', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await price(E, 100)
		const initialEth = await collateralBalance(alice, harness, ledger)
		const initialRep = await alice.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [ledger] })
		const burnedBefore = await burnedCollateralBalance(alice, harness)
		const supplyBefore = await repSupply()
		const harnessBefore = await collateralBalance(alice, harness, harness)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'fundFees', value: 86_400n * E }))
		await getAnvilWindowEthereum().advanceTime(200n)
		const refresh = await price(E)
		const refreshBurns = await receiptBurns(alice, refresh)
		expect(refreshBurns.unassignedRawCollateral).toBe(0n)
		expect(await burnedCollateralBalance(alice, harness)).toBe(burnedBefore + refreshBurns.unassignedRawCollateral)
		expect(await collateralBalance(alice, harness, harness)).toBe(harnessBefore)
		const before = await position(id)
		expect(before.feesRawCollateral).toBeGreaterThanOrEqual(200n * E)
		await getAnvilWindowEthereum().advanceTime(86_401n)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: artifact.abi, address: ledger, functionName: 'checkpoint' }))
		const after = await position(id)
		expect(after.feesRawCollateral).toBe(86_400n * E)
		// All income remains assigned to the backing that earned it.
		expect(after.feesRawCollateral + (await burnedCollateralBalance(alice, harness)) - burnedBefore).toBe(86_400n * E)
		expect(await repSupply()).toBe(supplyBefore)
		expect(await collateralBalance(alice, harness, harness)).toBe(harnessBefore)
		expect(await collateralBalance(alice, harness, ledger)).toBe(initialEth + after.feesRawCollateral)
		expect(await alice.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [ledger] })).toBe(initialRep)
	})

	for (const forked of [false, true]) {
		test(`fees vesting past the 31-day price grace ${forked ? 'are still paid after a fork inside it' : 'are burned'}`, async () => {
			await deposit(alice, 105n * E)
			const id = await authorize(alice, 100n * E)
			await price(E, 100)
			await getAnvilWindowEthereum().advanceTime(30n * 86_400n + 43_200n)
			await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'fundFees', value: 86_400n * E }))
			if (forked) {
				const forkTime = (await alice.getBlock()).timestamp
				await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setFork', args: [forkTime] }))
			}
			await getAnvilWindowEthereum().advanceTime(2n * 86_400n)
			await writeContractAndWait(keeper, () => keeper.writeContract({ abi: artifact.abi, address: ledger, functionName: 'checkpoint' }))
			const { feesRawCollateral } = await position(id)
			expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'pendingBurnCash' })).toBe(86_400n * E - feesRawCollateral)
			if (forked) expect(feesRawCollateral).toBe(86_400n * E)
			else {
				// Half the day's vesting falls inside the grace.
				expect(feesRawCollateral).toBeGreaterThan(43_000n * E)
				expect(feesRawCollateral).toBeLessThan(43_400n * E)
			}
		})
	}

	for (const mode of ['stale', 'unhealthy', 'empty'] as const) {
		test(`terminal ${mode} fee income goes to frozen commitments and burns only without underwriting (#1574)`, async () => {
			await deposit(alice, 105n * E)
			const id = mode === 'empty' ? 0n : await authorize(alice, 100n * E)
			await price(mode === 'unhealthy' ? 2n * E : E, mode === 'stale' ? 100 : 100_000)
			const originalEth = await collateralBalance(alice, harness, ledger)
			const originalRep = await alice.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [ledger] })
			const burnedBefore = await burnedCollateralBalance(alice, harness)
			const supplyBefore = await repSupply()
			await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'fundFees', value: 86_400n * E }))
			await getAnvilWindowEthereum().advanceTime(200n)
			const forkTime = (await alice.getBlock()).timestamp
			await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setFork', args: [forkTime] }))
			if (mode !== 'empty') {
				await writeContractAndWait(keeper, () => keeper.writeContract({ abi: artifact.abi, address: ledger, functionName: 'checkpoint' }))
				const atFork = await position(id)
				expect(atFork.feesRawCollateral).toBeGreaterThan(0n)
				expect(atFork.feesRawCollateral).toBeLessThan(86_400n * E)
				await getAnvilWindowEthereum().advanceTime(600n)
				await writeContractAndWait(keeper, () => keeper.writeContract({ abi: artifact.abi, address: ledger, functionName: 'checkpoint' }))
				const stillVesting = await position(id)
				expect(stillVesting.feesRawCollateral).toBeGreaterThan(atFork.feesRawCollateral)
				expect(stillVesting.feesRawCollateral).toBeLessThan(86_400n * E)
			}
			await getAnvilWindowEthereum().advanceTime(86_401n)
			await writeContractAndWait(keeper, () => keeper.writeContract({ abi: artifact.abi, address: ledger, functionName: 'checkpoint' }))
			const earned = await position(id)
			expect(earned.feesRawCollateral).toBe(mode === 'empty' ? 0n : 86_400n * E)
			expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'pendingBurnCash' })).toBe(86_400n * E - earned.feesRawCollateral)
			expect(await burnedCollateralBalance(alice, harness)).toBe(burnedBefore)
			await writeContractAndWait(keeper, () => keeper.writeContract({ abi: artifact.abi, address: ledger, functionName: 'flushBurn' }))
			expect(await burnedCollateralBalance(alice, harness)).toBe(burnedBefore + 86_400n * E - earned.feesRawCollateral)
			expect(await collateralBalance(alice, harness, ledger)).toBe(originalEth + earned.feesRawCollateral)
			// A late resolution fee follows the same frozen commitments, never a new provider.
			await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'fundResolutionFees', value: E }))
			await getAnvilWindowEthereum().advanceTime(3n * 86_400n + 1n)
			await writeContractAndWait(keeper, () => keeper.writeContract({ abi: artifact.abi, address: ledger, functionName: 'checkpoint' }))
			const final = await position(id)
			expect(final.feesRawCollateral).toBe(mode === 'empty' ? 0n : 86_401n * E)
			expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'pendingBurnCash' })).toBe(mode === 'empty' ? E : 0n)
			expect(await alice.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [ledger] })).toBe(originalRep)
			expect(await repSupply()).toBe(supplyBefore)
		})
	}

	test('an extreme adverse price cannot hold principal that no demand relies on', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await price(((1n << 256n) - 1n) / 4n)
		await setCommitment(alice, 0n)
		expect(await position(id)).toMatchObject({ rep: 0n, commitment: 0n, releasedRep: 105n * E })
		expect((await readOwnerCollateral(alice, ledger, alice.account.address))[2]).toBe(105n * E)
	})

	test('an adverse price holds principal while one unit of demand is uncovered', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await demand(E)
		await price(1_000n * E)
		await setCommitment(alice, 0n)
		expect(await position(id)).toMatchObject({ rep: 105n * E, commitment: 100n * E })
		expect((await readOwnerCollateral(alice, ledger, alice.account.address))[2]).toBe(0n)
	})

	test('#1333 healthy unused commitment earns vesting rewards and can reduce without an occupancy requirement', async () => {
		await deposit(alice, 105n * E)
		const a = await authorize(alice, 100n * E)
		await demand(100n * E)
		await deposit(bob, 945n * E)
		const b = await authorize(bob, 900n * E)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'demandRawCollateral' })).toBe(100n * E)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'fundFees', value: 86_400n * E }))
		await getAnvilWindowEthereum().advanceTime(100n)
		await setCommitment(bob, 0n)
		const latecomer = await account(bob)
		const incumbent = (await account(alice)).feesRawCollateral + (await position(a)).feesRawCollateral
		expect(latecomer.feesRawCollateral).toBeGreaterThan(incumbent * 8n)
		expect(await position(b)).toMatchObject({ commitment: 0n, releasedRep: 945n * E })
		const walletBefore = await alice.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [bob.account.address] })
		await withdraw(bob, 945n * E)
		expect(await alice.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [bob.account.address] })).toBe(walletBefore + 945n * E)
		expect((await account(bob)).feesRawCollateral).toBe(latecomer.feesRawCollateral)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'demandRawCollateral' })).toBe(100n * E)
	})

	test('income with no outstanding commitment cannot be captured by a later authorization', async () => {
		await deposit(alice, 105n * E)
		const burnedBefore = await burnedCollateralBalance(alice, harness)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'fundFees', value: 86_400n * E }))
		await getAnvilWindowEthereum().advanceTime(200n)
		const id = await authorize(alice, 100n * E)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'pendingBurnCash' })).toBeGreaterThan(0n)
		expect(await burnedCollateralBalance(alice, harness)).toBe(burnedBefore)
		const burnHash = await writeContractAndWait(keeper, () => keeper.writeContract({ abi: artifact.abi, address: ledger, functionName: 'flushBurn' }))
		const burned = (await burnedCollateralBalance(alice, harness)) - burnedBefore
		expect(burned).toBeGreaterThan(0n)
		expect((await receiptBurns(alice, burnHash)).unassignedRawCollateral).toBe(burned)
		expect((await position(id)).feesRawCollateral).toBe(0n)
		for (let i = 0; i < 3; i++) {
			await getAnvilWindowEthereum().advanceTime(100n)
			await writeContractAndWait(keeper, () => keeper.writeContract({ abi: artifact.abi, address: ledger, functionName: 'checkpoint' }))
		}
		await getAnvilWindowEthereum().advanceTime(86_101n)
		await writeContractAndWait(keeper, () => keeper.writeContract({ abi: artifact.abi, address: ledger, functionName: 'checkpoint' }))
		const earned = (await position(id)).feesRawCollateral
		expect(earned).toBeLessThan(86_400n * E)
		expect(earned + (await burnedCollateralBalance(alice, harness)) - burnedBefore).toBe(86_400n * E)
		expect(await collateralBalance(alice, harness, ledger)).toBe(earned)
	})

	test('covered commitments earn equally through stale time, and an uncovered part earns nothing', async () => {
		await deposit(alice, 105n * E)
		await deposit(bob, 210n * E)
		const a = await authorize(alice, 100n * E)
		const b = await authorize(bob, 100n * E)
		await price(E, 1000)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'fundFees', value: 86400n * E }))
		await getAnvilWindowEthereum().advanceTime(1100n)
		await price(2n * E)
		const oldA = (await position(a)).feesRawCollateral
		const oldB = (await position(b)).feesRawCollateral
		expect(oldA).toBe(oldB)
		expect(oldB).toBeGreaterThanOrEqual(550n * E)
		expect(oldB).toBeLessThan(552n * E)
		await getAnvilWindowEthereum().advanceTime(100n)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: artifact.abi, address: ledger, functionName: 'checkpoint' }))
		// Alice's REP now covers half of her commitment, so she earns half as much as Bob.
		const gainA = (await position(a)).feesRawCollateral - oldA
		const gainB = (await position(b)).feesRawCollateral - oldB
		expect(gainB).toBeGreaterThanOrEqual(66n * E)
		expect(gainB).toBeLessThan(68n * E)
		expect(gainB - 2n * gainA).toBeLessThanOrEqual(2n)
	})
})
