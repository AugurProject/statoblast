import { readOwnerCollateral } from '../../testSupport/capitalLens'
import { liquidationProgress, takeoverRequest } from '../../testSupport/simulator/utils/contracts/takeover'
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
	// Start below one REP per collateral to exercise a later adverse report.
	const salePrice = (3n * E) / 5n
	const sellBeforeDecline = async (amount: bigint) => {
		await price(salePrice)
		await demand(amount)
	}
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
		expect(await alice.readContract({ abi: indexArtifact.abi, address: fresh.index, functionName: 'healthyCommitmentForNewDemand', args: [price] })).toBe(20n * E)
		const purchase = () => alice.simulateContract({ ...controller, functionName: 'setDemandForPurchase', args: [E] })
		await expect(purchase()).rejects.toThrow('Healthy commitment insufficient')
		const until = Number((await alice.getBlock()).timestamp + 100_000n)
		await writeContractAndWait(alice, () => alice.writeContract({ ...controller, functionName: 'setPrice', args: [E, until] }))
		await purchase()
	})

	test('remaining active capacity tracks demand and queued reductions, and survives price expiry', async () => {
		const capacity = () => alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'remainingActiveCapacity' })
		await deposit(alice, 210n * E)
		await authorize(alice, 100n * E)
		await demand(80n * E)
		expect(await capacity()).toBe(20n * E)
		await setCommitment(alice, 50n * E)
		expect(await capacity()).toBe(0n)
		await demand(30n * E)
		expect(await capacity()).toBe(20n * E)
		await expect(demand(50n * E + 1n)).rejects.toThrow('Healthy commitment insufficient')
		await demand(50n * E)
		expect(await capacity()).toBe(0n)
		await demand(0n)
		expect(await capacity()).toBe(50n * E)
		await getAnvilWindowEthereum().advanceTime(100_001n)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'isPriceValid' })).toBe(false)
		expect(await capacity()).toBe(50n * E)
		await demand(50n * E)
		expect(await capacity()).toBe(0n)
		await expect(demand(50n * E + 1n)).rejects.toThrow('Healthy commitment insufficient')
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
		const capacity = (atPrice: bigint) => keeper.readContract({ abi: indexArtifact.abi, address: index, functionName: 'healthyCommitmentForNewDemand', args: [atPrice] })
		expect(await capacity(after.maxHealthyPrice)).toBe(after.commitment)
		expect(await capacity(after.maxHealthyPrice + 1n)).toBe((200n * E * E) / (after.maxHealthyPrice + 1n))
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

	test('oracle uncertainty cannot create distress without a real price decline', async () => {
		await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setPriceError', args: [500_000n] }))
		await price(E)
		const required = await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'requiredRep', args: [100n * E, 10_000n] })
		await deposit(alice, required)
		const id = await authorize(alice, 100n * E)
		await price((E * 1_005n) / 1_000n)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBe(0n)
		expect((await position(id)).commitment).toBe(100n * E)
		expect((await account(keeper)).feesRawCollateral).toBe(0n)
	})

	test('opposite ends of the correction band cannot create liquidation or a takeover clock', async () => {
		await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setPriceError', args: [500_000n] }))
		await price((E * 95n) / 100n)
		const required = await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'requiredRep', args: [100n * E, 10_000n] })
		expect(required).toBe(105n * E)
		await deposit(alice, required)
		const id = await authorize(alice, 100n * E)
		// Sell at full utilization, then move between the two correction limits.
		await price((salePrice * 95n) / 100n)
		await demand(100n * E)
		await price((E * 95n) / 100n)
		await price((E * 105n) / 100n)
		expect((await position(id)).commitment).toBe(100n * E)
		expect((await account(keeper)).feesRawCollateral).toBe(0n)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBe(0n)
		await deposit(keeper, 1_000n * E)
		await expect(writeContractAndWait(keeper, async () => keeper.sendTransaction(await takeoverRequest(keeper, ledger, id, 100n * E, 0n, 1_000n * E)))).rejects.toThrow('Adverse observation missing')
	})

	test.each([false, true])('the fully backed provider earns every fee whether the partly backed one queues or not (queued %s)', async queued => {
		await deposit(alice, 105n * E)
		await deposit(bob, 210n * E)
		const a = await authorize(alice, 100n * E)
		const b = await authorize(bob, 100n * E)
		const fees = 150n * E
		await sellBeforeDecline(fees)
		if (queued) await setCommitment(alice, 0n)
		expect((await position(a)).queued !== (await position(b)).queued).toBe(queued)
		await price(2n * E)
		// Alice still backs 50 units, but only Bob’s 100 fully backed units earn.
		expect(await alice.readContract({ abi: indexArtifact.abi, address: index, functionName: 'healthyCommitment', args: [2n * E] })).toBe(150n * E)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'fundFees', value: fees }))
		await getAnvilWindowEthereum().advanceTime(86_401n)
		await writeContractAndWait(bob, () => bob.writeContract({ abi: artifact.abi, address: ledger, functionName: 'checkpoint' }))
		const burn = await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'pendingBurnCash' })
		expect(burn).toBe(0n)
		expect((await position(a)).feesRawCollateral).toBe(0n)
		expect((await position(b)).feesRawCollateral).toBe(fees)
	})

	test('a partly backed position earns nothing and the fully backed one receives every fee', async () => {
		await deposit(alice, 105n * E)
		const aliceId = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E)
		await price(2n * E)
		await deposit(bob, 3n * E)
		const bobId = await authorize(bob, E)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [aliceId] })).toBeGreaterThan(0n)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [bobId] })).toBe(0n)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'fundFees', value: 101n * E }))
		await getAnvilWindowEthereum().request({ method: 'evm_increaseTime', params: [86_401] })
		await getAnvilWindowEthereum().request({ method: 'evm_mine' })
		await writeContractAndWait(bob, () => bob.writeContract({ abi: artifact.abi, address: ledger, functionName: 'checkpoint' }))
		// Alice backs 50 of her 100 units, so Bob’s single fully backed unit earns everything.
		const aliceFees = (await account(alice)).feesRawCollateral + (await position(aliceId)).feesRawCollateral
		const bobFees = (await account(bob)).feesRawCollateral + (await position(bobId)).feesRawCollateral
		const burn = await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'pendingBurnCash' })
		expect(aliceFees).toBe(0n)
		expect(bobFees).toBe(101n * E)
		expect(burn).toBe(0n)
	})

	test('a fork choice preserves principal and leaves no ETH funding to transfer', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		const capacity = () => alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'remainingActiveCapacity' })
		expect(await capacity()).toBe(80n * E)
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
		// Bob keeps 105 REP at the price plus the 20% withdrawal buffer.
		await withdraw(bob, (1_075n * E) / 4n)
		expect((await account(alice)).freeAttoRep).toBe(0n)
		expect((await position(a)).rep).toBe(200n * E)
		expect((await position(b)).rep).toBe((525n * E) / 4n)
		expect(await alice.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [ledger] })).toBe((1_325n * E) / 4n)
	})

	test('only a deposit that restores full backing interrupts a running auction, even after the price expires', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E)
		await price(2n * E, 20)
		const started = await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })
		expect(started).toBeGreaterThan(0n)
		const rescue = (await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'requiredRep', args: [100n * E, 10_000n] })) - 105n * E
		expect(rescue).toBeGreaterThan(0n)
		await expect(writeContractAndWait(alice, () => alice.writeContract({ abi: artifact.abi, address: ledger, functionName: 'depositAndSetHealthTarget', args: [rescue - 1n, 12_000n] }))).rejects.toThrow('Chosen health target unmet')
		// One unit short leaves liquidation and its clock running, before and after expiry.
		await deposit(alice, rescue - 2n)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBe(started)
		await getAnvilWindowEthereum().advanceTime(21n)
		await deposit(alice, 1n)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBe(started)
		await deposit(keeper, 1_000n * E)
		const takeover = await takeoverRequest(keeper, ledger, id, 100n * E, 0n, 1_000n * E)
		await deposit(alice, 1n)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'isPriceValid' })).toBe(false)
		expect(await position(id)).toMatchObject({ rep: 105n * E + rescue, commitment: 100n * E })
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBe(0n)
		await expect(writeContractAndWait(keeper, () => keeper.sendTransaction(takeover))).rejects.toThrow('Adverse observation missing')
		// The expired price protects nothing: a worse report reopens liquidation on a new clock.
		await price(3n * E)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBe((await alice.getBlock()).timestamp)
	})

	test('an ignored liquidation still costs the whole pledge after the price expires', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E)
		await price(2n * E, 20)
		await deposit(keeper, 1_000n * E)
		await getAnvilWindowEthereum().advanceTime(7201n)
		await writeContractAndWait(keeper, async () => keeper.sendTransaction(await takeoverRequest(keeper, ledger, id, 100n * E, 105n * E, 1_000n * E)))
		expect((await position(id)).rep).toBe(0n)
	})

	test('an expired price restores backing but cannot raise the health target', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E)
		await price(2n * E, 20)
		await getAnvilWindowEthereum().advanceTime(21n)
		const recover = (target: bigint) => writeContractAndWait(alice, () => alice.writeContract({ abi: artifact.abi, address: ledger, functionName: 'depositAndSetHealthTarget', args: [200n * E, target] }))
		await expect(recover(12_000n)).rejects.toThrow('Capital price stale')
		await recover(10_000n)
		expect((await position(id)).rep).toBe(305n * E)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBe(0n)
	})

	test('security pool underbacking blocks pledged withdrawals until another healthy owner supplies capacity', async () => {
		await deposit(alice, 105n * E)
		await deposit(bob, 300n * E)
		const a = await authorize(alice, 100n * E)
		await authorize(bob, 100n * E)
		await sellBeforeDecline(200n * E)
		await price((15n * E) / 10n)
		await expect(withdraw(bob, 90n * E)).rejects.toThrow('Security pool backing insufficient')
		await deposit(keeper, 210n * E)
		await authorize(keeper, 100n * E)
		await withdraw(bob, 90n * E)
		expect((await position(a)).rep).toBe(105n * E)
		expect((await account(bob)).freeAttoRep).toBe(0n)
		await demand(200n * E)
	})

	test('minimal removal of unbacked commitment consumes only spare nominal commitments and never another vault principal', async () => {
		await deposit(alice, 105n * E)
		await deposit(bob, 210n * E)
		const a = await authorize(alice, 100n * E)
		const b = await authorize(bob, 100n * E)
		await demand(150n * E)
		await price(2n * E)
		await setCommitment(alice, 50n * E)
		expect((await position(a)).commitment).toBe(50n * E)
		expect((await position(a)).queued).toBe(false)
		expect((await position(a)).rep).toBe(105n * E)
		expect((await position(b)).rep).toBe(210n * E)
		expect((await position(b)).commitment).toBe(100n * E)
	})

	test('an owner reduction removes exactly the rounded-up deficit, pays no one and leaves the residual fully backed', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await price(3n * E)
		const walletBefore = await alice.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [alice.account.address] })
		const ledgerRepBefore = await alice.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [ledger] })
		const ownerBefore = await account(alice)
		// The ledger multiplier is 10_500 bps, so 105 REP supports floor(100 / 3) ETH of K.
		const supported = (100n * E * E) / (3n * E)
		expect(supported * 3n).toBeLessThan(100n * E)
		const hash = await setCommitment(alice, supported)
		const remaining = await position(id)
		const removed = 100n * E - remaining.commitment
		expect(removed).toBe(100n * E - supported)
		expect(remaining.commitment).toBe(supported)
		expect(remaining.rep).toBe(105n * E)
		const required = await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'requiredRep', args: [remaining.commitment, 10_000n] })
		expect(remaining.rep).toBeGreaterThanOrEqual(required)
		expect(remaining.maxHealthyPrice).toBeGreaterThanOrEqual(3n * E)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBe(0n)
		const removals = (await alice.getTransactionReceipt({ hash })).logs
			.filter(log => log.address.toLowerCase() === ledger.toLowerCase())
			.map(log => decodeEventLog({ abi: artifact.abi, data: log.data, topics: log.topics }))
			.filter(log => log.eventName === 'UnbackedCommitmentRemoved')
		expect(removals.map(log => log.args)).toEqual([{ positionId: id, removedCommitment: removed }])
		// Nobody is paid: no REP or ETH fee credit, no wallet transfer, no principal leaves the vault.
		expect(await account(alice)).toEqual(ownerBefore)
		expect((await account(keeper)).feesRawCollateral).toBe(0n)
		expect(await alice.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [alice.account.address] })).toBe(walletBefore)
		expect(await alice.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [ledger] })).toBe(ledgerRepBefore)
		// Repeating the reduced value only keeps the healthy commitment.
		await setCommitment(alice, supported)
		expect(await position(id)).toMatchObject({ rep: 105n * E, commitment: supported, queued: false })
		expect(await account(alice)).toEqual(ownerBefore)
	})

	test('a shortage queues the entire owner reduction and keeps the position in liquidation despite nominal spare', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(80n * E)
		await price(3n * E)
		const supported = (100n * E * E) / (3n * E)
		await setCommitment(alice, supported)
		expect(await position(id)).toMatchObject({ rep: 105n * E, commitment: 100n * E, targetCommitment: supported })
		expect((await position(id)).queued).toBe(true)
		const totals = await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'totals' })
		expect(totals[1]).toBe(100n * E)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBeGreaterThan(0n)
	})

	test('a reduction request first cuts a deficit below the minimum and queues the rest', async () => {
		const minimumK = E / 1_000n
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E - minimumK + 1n)
		await price(E + 1n)
		await setCommitment(alice, 100n * E - minimumK)
		// The cut covers only the 100-unit deficit and ends the liquidation. The rest waits.
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBe(0n)
		expect(await position(id)).toMatchObject({ commitment: 100n * E - 100n, targetCommitment: 100n * E - minimumK, rep: 105n * E })
		await demand(100n * E - minimumK)
		// The exit also has to leave the pool its safety buffer.
		await deposit(alice, 27n * E)
		await setCommitment(alice, 100n * E - minimumK)
		expect(await position(id)).toMatchObject({ commitment: 100n * E - minimumK, targetCommitment: 0n, rep: 132n * E })
		expect((await account(keeper)).feesRawCollateral).toBe(0n)
	})

	test('increasing authorized capacity needs only sufficient REP collateral', async () => {
		await deposit(alice, 200n * E)
		const id = await authorize(alice, 100n * E)
		await authorize(alice, 120n * E + 1n)
		expect((await position(id)).commitment).toBe(120n * E + 1n)
		expect(await collateralBalance(alice, harness, ledger)).toBe(0n)
	})

	test('a takeover reward moves only source principal and adds no nominal commitment', async () => {
		await deposit(alice, 105n * E)
		await deposit(bob, 210n * E)
		await deposit(keeper, 500n * E)
		const a = await authorize(alice, 100n * E)
		const b = await authorize(bob, 100n * E)
		await sellBeforeDecline(200n * E)
		await price(2n * E)
		await getAnvilWindowEthereum().advanceTime(7201n)
		await expect(writeContractAndWait(keeper, async () => keeper.sendTransaction(await takeoverRequest(keeper, ledger, a, 50n * E, 0n, 1n)))).rejects.toThrow('Receiver collateral insufficient')
		await writeContractAndWait(keeper, async () => keeper.sendTransaction(await takeoverRequest(keeper, ledger, a, 50n * E, 0n, 500n * E)))
		expect((await position(b)).rep).toBe(210n * E)
		expect((await position(a)).rep).toBe((105n * E) / 2n)
		expect((await position(a)).commitment).toBe(50n * E)
		expect((await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'totals' }))[1]).toBe(200n * E)
		expect((await account(keeper)).freeAttoRep).toBe(0n)
		expect((await position((await account(keeper)).positionId)).rep).toBe((1105n * E) / 2n)
		expect((await account(keeper)).feesRawCollateral).toBe(0n)
		await expect(demand(201n * E)).rejects.toThrow('Healthy commitment insufficient')
	})

	test('#1255 an active keeper can repair a queued source without inheriting its reduction', async () => {
		await deposit(alice, 105n * E)
		await deposit(keeper, 1_000n * E)
		const source = await authorize(alice, 100n * E)
		const receiver = await authorize(keeper, 100n * E)
		await sellBeforeDecline(200n * E)
		await setCommitment(alice, 99n * E)
		expect((await position(source)).queued).toBe(true)
		await price(2n * E)
		await getAnvilWindowEthereum().advanceTime(7201n)
		await writeContractAndWait(keeper, async () => keeper.sendTransaction(await takeoverRequest(keeper, ledger, source, 50n * E, 0n, 0n)))
		expect(await position(receiver)).toMatchObject({ commitment: 150n * E, queued: false, targetCommitment: 0n })
		expect(await position(source)).toMatchObject({ rep: (105n * E) / 2n, commitment: 50n * E, queued: false })
	})

	test('a takeover into an existing receiver requires its entire chosen health target without pledging new principal', async () => {
		await deposit(alice, 105n * E)
		await deposit(bob, 210n * E)
		await deposit(keeper, 210n * E)
		await writeContractAndWait(keeper, () => keeper.writeContract({ abi: artifact.abi, address: ledger, functionName: 'setHealthTarget', args: [15_000n] }))
		const source = await authorize(alice, 100n * E)
		await authorize(bob, 100n * E)
		const receiver = await authorize(keeper, 100n * E)
		await sellBeforeDecline(300n * E)
		await price(2n * E)
		await getAnvilWindowEthereum().advanceTime(7201n)
		const takeover = (maximumOwn: bigint) => writeContractAndWait(keeper, async () => keeper.sendTransaction(await takeoverRequest(keeper, ledger, source, 50n * E, 0n, maximumOwn)))
		await expect(takeover(0n)).rejects.toThrow('Receiver collateral insufficient')
		expect((await position(receiver)).rep).toBe(210n * E)
		await deposit(keeper, 210n * E - 1n)
		await expect(takeover(0n)).rejects.toThrow('Receiver collateral insufficient')
		await deposit(keeper, 1n)
		await takeover(0n)
		expect(await position(receiver)).toMatchObject({ rep: (945n * E) / 2n, commitment: 150n * E })
		expect((await account(keeper)).freeAttoRep).toBe(0n)
		expect((await position(source)).rep).toBe((105n * E) / 2n)
		expect((await position(source)).commitment).toBe(50n * E)
	})

	test('reauthorization cannot reset the original auction', async () => {
		await deposit(alice, 105n * E)
		await deposit(keeper, 1_000n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E)
		await price(2n * E)
		const previousStart = await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })
		expect(previousStart).toBeGreaterThan(0n)
		await price(2n * E)
		await expect(authorize(alice, 100n * E)).rejects.toThrow('Chosen health target unmet')
		await getAnvilWindowEthereum().advanceTime(3601n)
		await price(2n * E)
		const nextStart = await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })
		expect(nextStart).toBe(previousStart)
		const takeover = async () => writeContractAndWait(keeper, async () => keeper.sendTransaction(await takeoverRequest(keeper, ledger, id, 50n * E, 0n, 1_000n * E)))
		await getAnvilWindowEthereum().advanceTime(3601n)
		await takeover()
		expect((await position(id)).rep).toBe((105n * E) / 2n)
	})

	test('a liquidating receiver can accept a transfer only if it ends fully backed', async () => {
		await deposit(alice, 105n * E)
		await deposit(keeper, 180n * E)
		const source = await authorize(alice, 100n * E)
		const receiver = await authorize(keeper, 100n * E)
		await sellBeforeDecline(200n * E)
		await price(2n * E)
		const previousStart = await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [receiver] })
		expect(previousStart).toBeGreaterThan(0n)
		await getAnvilWindowEthereum().advanceTime(3601n)
		await expect(writeContractAndWait(keeper, async () => keeper.sendTransaction(await takeoverRequest(keeper, ledger, source, 50n * E, 0n, 0n)))).rejects.toThrow('Receiver collateral insufficient')
		// The keeper now covers its own commitment. Alice's position still needs a transfer.
		await price((5n * E) / 4n)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [receiver] })).toBe(0n)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [source] })).toBe(previousStart)
		await writeContractAndWait(keeper, async () => keeper.sendTransaction(await takeoverRequest(keeper, ledger, source, 50n * E, 0n, 0n)))
		const repaired = await position(source)
		const enlarged = await position(receiver)
		expect(enlarged.commitment).toBeGreaterThan(100n * E)
		expect(enlarged.rep).toBeGreaterThan(180n * E)
		expect(enlarged.rep + repaired.rep).toBe(285n * E)
		expect(enlarged.commitment + repaired.commitment).toBe(200n * E)
	})

	test('a paid partial takeover inside the price uncertainty band keeps the original auction through expiry and a deeper report', async () => {
		await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setPriceError', args: [500_000n] }))
		await price(E)
		await deposit(alice, 130n * E)
		const id = await authorize(alice, 100n * E)
		await deposit(keeper, 1_000n * E)
		await authorize(keeper, 15n * E)
		await deposit(bob, 1_000n * E)
		await demand(100n * E)

		const clockStart = () => alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })
		const paidSoFar = async () => (await liquidationProgress(alice, index, id)).paidAttoRep
		const terms = () => alice.readContract({ abi: indexArtifact.abi, address: index, functionName: 'liquidationTerms', args: [id] })
		await price((143n * E) / 100n, 60)
		const started = await clockStart()
		expect(started).toBeGreaterThan(0n)
		const [liquidation, conservative] = await terms()
		await getAnvilWindowEthereum().advanceTime(10n)
		await writeContractAndWait(bob, async () => bob.sendTransaction(await takeoverRequest(bob, ledger, id, 2n * E, 0n, 1_000n * E)))

		// The remainder would no longer trigger liquidation, but it is still below the repair threshold.
		const { maxHealthyPrice } = await position(id)
		expect(maxHealthyPrice).toBeGreaterThanOrEqual(liquidation)
		expect(maxHealthyPrice).toBeLessThan(conservative)
		expect(await clockStart()).toBe(started)
		const paid = await paidSoFar()
		expect(paid).toBeGreaterThan(0n)
		await getAnvilWindowEthereum().advanceTime(600n)
		expect(await clockStart()).toBe(started)
		await price(2n * E)
		// The deeper shortage moves the clock later without ending the auction.
		const moved = await clockStart()
		expect(moved).toBeGreaterThan(started)
		expect(moved).toBeLessThan((await alice.getBlock()).timestamp)
		expect(await paidSoFar()).toBe(paid)
		const [renewedTrigger, renewedPrice] = await terms()
		expect(renewedTrigger).toBe(liquidation)
		expect(renewedPrice).toBeGreaterThan(conservative)
		await deposit(alice, E)
		expect(await clockStart()).toBe(moved)
		expect(await paidSoFar()).toBe(paid)
	})

	test('an adverse renewal updates the repair price, keeps the trigger and ages only the earlier shortage', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E)
		await price(2n * E, 20)
		const previousStart = await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })
		await deposit(alice, E)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBe(previousStart)
		await getAnvilWindowEthereum().advanceTime(21n)
		await deposit(alice, E)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'isPriceValid' })).toBe(false)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBe(previousStart)
		await price(3n * E)
		// The added shortage starts at age zero, so the age is averaged over the whole shortage.
		const observedAt = (await alice.getBlock()).timestamp
		const shortageAt = async (repairPrice: bigint) => 100n * E - (await alice.readContract({ abi: indexArtifact.abi, address: index, functionName: 'healthyCommitment', args: [repairPrice] }))
		const expectedElapsed = ((observedAt - previousStart) * (await shortageAt(2n * E))) / (await shortageAt(3n * E))
		const nextStart = observedAt - expectedElapsed
		expect(expectedElapsed).toBeGreaterThan(0n)
		expect(expectedElapsed).toBeLessThan(observedAt - previousStart)
		expect((await liquidationProgress(alice, index, id)).elapsed).toBe(expectedElapsed)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBe(nextStart)
		// The deposit backs the position at 2 REP but not at 3, so the first report still marks the start.
		await deposit(alice, 105n * E)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBe(nextStart)
		expect((await alice.readContract({ abi: indexArtifact.abi, address: index, functionName: 'liquidationTerms', args: [id] })).slice(0, 2)).toEqual([2n * E, 3n * E])
	})

	test.each([0n, 100n * E])('#1253 and #2041 an expired price pays the elapsed reward for a transfer, leaves a covered cut to the owner, and clears distress at demand %s', async amount => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(amount)
		await deposit(bob, 1_000n * E)
		await price(2n * E, 20)
		const started = await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })
		expect(started).toBeGreaterThan(0n)
		await getAnvilWindowEthereum().advanceTime(1800n)
		const takeover = () => writeContractAndWait(bob, async () => bob.sendTransaction(await takeoverRequest(bob, ledger, id, 100n * E, 0n, 1_000n * E)))
		if (amount === 0n) {
			await expect(takeover()).rejects.toThrow('Backing already covers demand')
			await writeContractAndWait(alice, () => alice.writeContract({ abi: artifact.abi, address: ledger, functionName: 'settleFreeCut', args: [id] }))
		} else {
			await takeover()
		}
		const elapsed = (await alice.getBlock()).timestamp - started
		const reward = amount === 0n ? 0n : (105n * E * elapsed) / 7200n
		const repaired = await position(id)
		expect(repaired.commitment).toBeLessThan(100n * E)
		expect(repaired.commitment).toBeGreaterThan(0n)
		expect(repaired.rep).toBe(105n * E - reward)
		const clockStart = () => alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })
		expect(await clockStart()).toBe(0n)
		expect(await liquidationProgress(alice, index, id)).toEqual({ elapsed: 0n, paidAttoRep: 0n })
		await getAnvilWindowEthereum().advanceTime(3601n)
		await price(3n * E)
		expect(await clockStart()).toBe((await alice.getBlock()).timestamp)
		expect(await liquidationProgress(alice, index, id)).toEqual({ elapsed: 0n, paidAttoRep: 0n })
	})

	test('oracle-only recovery restarts the distress clock on a later price decline', async () => {
		await deposit(alice, 105n * E)
		await deposit(keeper, 1_000n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E)
		await price(2n * E)
		const trigger = (await alice.getBlock()).timestamp
		await getAnvilWindowEthereum().advanceTime(3601n)
		await price(E)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBe(0n)
		await price(3n * E)
		const relapse = (await alice.getBlock()).timestamp
		expect(relapse).toBeGreaterThan(trigger)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBe(relapse)
		const takeover = async () => writeContractAndWait(keeper, async () => keeper.sendTransaction(await takeoverRequest(keeper, ledger, id, 50n * E, 0n, 1_000n * E)))
		await getAnvilWindowEthereum().advanceTime(7201n)
		await takeover()
		expect((await position(id)).rep).toBe((105n * E) / 2n)
	})

	test('a price-only recovery clears the public liquidation timer', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E)
		await price(2n * E)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBeGreaterThan(0n)
		await price(E)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBe(0n)
		expect((await liquidationProgress(alice, index, id)).elapsed).toBe(0n)
	})

	test('same-block oracle recovery and relapse start a new liquidation interval', async () => {
		await deposit(alice, 105n * E)
		await deposit(keeper, 1_000n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E)
		await price(2n * E)
		const previousStart = await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })
		await getAnvilWindowEthereum().advanceTime(100n)
		const now = (await alice.getBlock()).timestamp
		await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'checkpointAndSetPrices', args: [E, 3n * E, Number(now) + 100_000] }))
		const nextStart = await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })
		expect(nextStart).toBeGreaterThan(previousStart)
		expect(nextStart).toBe((await alice.getBlock()).timestamp)
		const takeover = async () => writeContractAndWait(keeper, async () => keeper.sendTransaction(await takeoverRequest(keeper, ledger, id, 50n * E, 0n, 1_000n * E)))
		await getAnvilWindowEthereum().advanceTime(7201n)
		await takeover()
		expect((await position(id)).rep).toBe((105n * E) / 2n)
	})

	test('oracle updates that never restore health preserve the distress interval', async () => {
		await deposit(alice, 105n * E)
		await deposit(keeper, 1_000n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E)
		await price(3n * E)
		const started = await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })
		await getAnvilWindowEthereum().advanceTime(7201n)
		await price(2n * E)
		await price(3n * E)
		// The clock counts at most the full duration, so it can stand later than the first report but not below that duration.
		const resumed = await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })
		expect(resumed).toBeGreaterThanOrEqual(started)
		expect((await alice.getBlock()).timestamp - resumed).toBeGreaterThanOrEqual(7198n)
		await getAnvilWindowEthereum().advanceTime(2n)
		await writeContractAndWait(keeper, async () => keeper.sendTransaction(await takeoverRequest(keeper, ledger, id, 50n * E, 0n, 1_000n * E)))
		expect((await position(id)).rep).toBe((105n * E) / 2n)
	})

	test('partial takeover rounding that restores source health clears its previous interval', async () => {
		await deposit(alice, 105n * E - 1n)
		await deposit(keeper, 1_000n * E)
		await price(E - 1n)
		const id = await authorize(alice, 100n * E)
		const receiver = await authorize(keeper, E)
		await price(salePrice - 1n)
		await demand(101n * E)
		await price(E)
		await getAnvilWindowEthereum().advanceTime(7201n)
		// A one-attoREP shortfall caps the vested reward at two. A full
		// repair would transfer three units. Taking two pays floor(4/3),
		// which leaves the remaining commitment exactly backed.
		await writeContractAndWait(keeper, async () => keeper.sendTransaction(await takeoverRequest(keeper, ledger, id, 2n, 1n, 1_000n * E)))
		const remaining = 100n * E - 2n
		expect(await position(id)).toMatchObject({ rep: 105n * E - 2n, commitment: remaining, maxHealthyPrice: E })
		expect(await position(receiver)).toMatchObject({ rep: 1_000n * E + 1n, commitment: E + 2n })
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBe(0n)
		await price(2n * E)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBe((await alice.getBlock()).timestamp)
		const takeover = async () => writeContractAndWait(keeper, async () => keeper.sendTransaction(await takeoverRequest(keeper, ledger, id, remaining, 0n, 1_000n * E)))
		await getAnvilWindowEthereum().advanceTime(7201n)
		await takeover()
		expect((await position(id)).commitment).toBe(0n)
		expect((await position(id)).rep).toBe(0n)
	})

	test('returned demand closes reduction into exact cash and unrelated deficits cannot seize that cash', async () => {
		await deposit(alice, 210n * E)
		await deposit(bob, 105n * E)
		const a = await authorize(alice, 100n * E)
		await authorize(bob, 100n * E)
		await sellBeforeDecline(200n * E)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: artifact.abi, address: ledger, functionName: 'setCommitment', args: [0n] }))
		await demand(100n * E)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: artifact.abi, address: ledger, functionName: 'tryExecuteReduction', args: [a] }))
		expect((await position(a)).rep).toBe(0n)
		expect((await account(alice)).freeAttoRep).toBe(210n * E)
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

	for (const mode of ['stale', 'unhealthy', 'empty'] as const) {
		test(`terminal ${mode} fee income follows frozen eligibility (#1574)`, async () => {
			await deposit(alice, 105n * E)
			const id = mode === 'empty' ? 0n : await authorize(alice, 100n * E)
			if (mode === 'unhealthy') await sellBeforeDecline(100n * E)
			await price(mode === 'unhealthy' ? 2n * E : E, mode === 'stale' ? 100 : 100_000)
			const originalEth = await collateralBalance(alice, harness, ledger)
			const originalRep = await alice.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [ledger] })
			const burnedBefore = await burnedCollateralBalance(alice, harness)
			const supplyBefore = await repSupply()
			await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'fundFees', value: 86_400n * E }))
			await getAnvilWindowEthereum().advanceTime(200n)
			const forkTime = (await alice.getBlock()).timestamp
			await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setFork', args: [forkTime] }))
			if (mode === 'stale') {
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
			// A lone vault earns everything even without full backing. Only a pool without vaults burns.
			const earnedPerUnit = { empty: 0n, unhealthy: E, stale: E }[mode]
			expect(earned.feesRawCollateral).toBe(86_400n * earnedPerUnit)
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
			expect(final.feesRawCollateral).toBe(86_401n * earnedPerUnit)
			expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'pendingBurnCash' })).toBe(E - earnedPerUnit)
			expect(await alice.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [ledger] })).toBe(originalRep)
			expect(await repSupply()).toBe(supplyBefore)
		})
	}

	test('a full-utilization takeover needs no unpaid timer-start transaction', async () => {
		await deposit(alice, 105n * E)
		await deposit(bob, 1_000n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E)
		await price(2n * E)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBeGreaterThan(0n)
		await getAnvilWindowEthereum().advanceTime(3_601n)
		await writeContractAndWait(bob, async () => bob.sendTransaction(await takeoverRequest(bob, ledger, id, 100n * E, 0n, 1_000n * E)))
		expect((await account(keeper)).feesRawCollateral).toBe(0n)
		expect((await account(bob)).feesRawCollateral).toBe(0n)
	})

	test('retrying a queued reduction during a shortage preserves REP and commitment', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(90n * E)
		await price(2n * E)
		const before = await position(id)
		await setCommitment(alice, 50n * E)
		expect(await position(id)).toMatchObject({ rep: before.rep, commitment: 100n * E, targetCommitment: 50n * E })
		await setCommitment(alice, 50n * E)
		expect(await position(id)).toMatchObject({ rep: before.rep, commitment: 100n * E, targetCommitment: 50n * E })
	})

	test('an extreme adverse price queues the full exit without overflowing unfunded backing', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(99n * E)
		await price(((1n << 128n) - 1n) * E) // The highest price a funded report can set.
		await setCommitment(alice, 0n)
		expect(await position(id)).toMatchObject({ rep: 105n * E, commitment: 100n * E, targetCommitment: 0n })
	})

	test('a full exit cuts down to the minimum commitment and keeps the pledged REP (#1364)', async () => {
		const minimum = E / 1_000n
		const commitment = minimum + 1n
		const required = await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'requiredRep', args: [commitment, 10_000n] })
		await deposit(alice, required)
		const id = await authorize(alice, commitment)
		await demand(1n)
		await price((12n * E) / 10n)

		await setCommitment(alice, 0n)

		expect(await position(id)).toMatchObject({ rep: required, commitment: minimum, queued: true, targetCommitment: 0n })
		expect((await account(alice)).freeAttoRep).toBe(0n)
	})

	test('a partial reduction cuts only the deficit when it is below the minimum (#1449)', async () => {
		const minimum = E / 1_000n
		const commitment = 2n * minimum
		const required = await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'requiredRep', args: [commitment, 10_000n] })
		await deposit(alice, required)
		const id = await authorize(alice, commitment)
		// Healthy positions cover demand up to price 2; a healthy exit leaves no healthy spare and queues.
		await deposit(bob, 210n * E)
		await authorize(bob, 100n * E)
		await deposit(keeper, (21n * E) / 10n)
		const queued = await authorize(keeper, E)
		await demand((1005n * E) / 10n)
		await price((101n * E) / 100n)
		await setCommitment(keeper, 0n)
		expect((await position(queued)).targetCommitment).toBe(0n)
		expect((await position(queued)).commitment).toBeGreaterThan(0n)

		await setCommitment(alice, minimum)

		expect(await position(id)).toMatchObject({ rep: required, commitment: (commitment * 100n) / 101n, targetCommitment: minimum })
		expect((await account(alice)).freeAttoRep).toBe(0n)
	})

	for (const spareLeft of ['ample', 'exactly the deficit'] as const)
		test(`a covered deficit below the minimum is cut by its owner, frees no supported REP and rejects a second address (#2053, spare: ${spareLeft})`, async () => {
			const minimum = E / 1_000n
			const commitment = 3n * minimum
			const required = await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'requiredRep', args: [commitment, 10_000n] })
			await deposit(alice, required)
			const id = await authorize(alice, commitment)
			await deposit(bob, 210n * E)
			await authorize(bob, 100n * E)
			const supported = (commitment * 100n) / 112n
			expect(commitment - supported).toBeLessThan(minimum)
			const cutOwn = () => writeContractAndWait(alice, () => alice.writeContract({ abi: artifact.abi, address: ledger, functionName: 'settleFreeCut', args: [id] }))
			const removeFromSecondAddress = () => writeContractAndWait(keeper, async () => keeper.sendTransaction(await takeoverRequest(keeper, ledger, id, 1n, 0n, 0n)))
			const demandAtDeficit = 100n * E + supported
			await price(salePrice)
			const snapshot = await getAnvilWindowEthereum().anvilSnapshot()
			await demand(demandAtDeficit + 1n)
			await price((112n * E) / 100n)
			// Spare one attoETH short of the deficit cannot restore the position, and the caller has no REP for a takeover.
			await expect(removeFromSecondAddress()).rejects.toThrow('Receiver collateral insufficient')
			expect(await position(id)).toMatchObject({ rep: required, commitment })

			await demand(0n)
			await expect(removeFromSecondAddress()).rejects.toThrow('Backing already covers demand')
			await cutOwn()
			expect(await position(id)).toMatchObject({ rep: required, commitment: supported, queued: false })
			expect((await account(keeper)).positionId).toBe(0n)
			expect((await account(alice)).freeAttoRep).toBe(0n)
			await getAnvilWindowEthereum().anvilRevert(snapshot)
			await demand(spareLeft === 'ample' ? 90n * E : demandAtDeficit)
			await price((112n * E) / 100n)
			await expect(removeFromSecondAddress()).rejects.toThrow('Backing already covers demand')
			await cutOwn()

			expect(await position(id)).toMatchObject({ rep: required, commitment: supported, queued: false })
			expect((await account(alice)).freeAttoRep).toBe(0n)
			expect((await account(keeper)).positionId).toBe(0n)
			expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBe(0n)
			// Rounding may leave a few attoREP above the requirement. Nothing else is withdrawable.
			expect((await readOwnerCollateral(alice, ledger, alice.account.address))[2]).toBeLessThanOrEqual(2n)
			await expect(withdraw(alice, minimum / 100n)).rejects.toThrow('Owner collateral too low')
		})

	for (const { commitmentBps, priceBps } of [
		{ commitmentBps: 30_000n, priceBps: 20_000n },
		{ commitmentBps: 28_000n, priceBps: 16_000n },
	])
		test(`an owner reduction past its deficit cuts the deficit and queues the rest below the minimum (commitment ${commitmentBps}, price ${priceBps})`, async () => {
			const minimum = E / 1_000n
			const commitment = (minimum * commitmentBps) / 10_000n
			const required = await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'requiredRep', args: [commitment, 10_000n] })
			await deposit(alice, required)
			const id = await authorize(alice, commitment)
			await deposit(bob, 420n * E)
			await authorize(bob, 100n * E)
			const supported = (commitment * 10_000n) / priceBps
			expect(commitment - supported).toBeGreaterThanOrEqual(minimum)
			expect(supported - minimum).toBeLessThan(minimum)
			// A healthy provider asks first and waits. Total spare still covers Alice's whole reduction.
			await deposit(keeper, (42n * E) / 10n)
			const queued = await authorize(keeper, E)
			await demand((1005n * E) / 10n)
			await setCommitment(keeper, 0n)
			await price((E * priceBps) / 10_000n)

			await setCommitment(alice, minimum)

			expect(await position(id)).toMatchObject({ rep: required, commitment: supported, targetCommitment: minimum })
			expect(await position(queued)).toMatchObject({ commitment: E, targetCommitment: 0n })
			expect((await account(alice)).freeAttoRep).toBe(0n)
			await expect(withdraw(alice, minimum / 100n)).rejects.toThrow('Owner collateral too low')
		})

	test('with zero demand an extreme adverse price permits a queued exit but no keeper payment', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await price(((1n << 128n) - 1n) * E) // The highest price a funded report can set.
		await setCommitment(alice, 0n)
		expect(await position(id)).toMatchObject({ rep: 0n, commitment: 0n })
		expect((await account(keeper)).freeAttoRep).toBe(0n)
		// The finished exit credits its owner at once.
		expect((await account(alice)).freeAttoRep).toBe(105n * E)
		expect((await readOwnerCollateral(alice, ledger, alice.account.address))[2]).toBe(105n * E)
		expect(await alice.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [ledger] })).toBe(105n * E)
	})

	test('later demand release allows full repair without repeated cuts consuming more than the deficit', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(90n * E)
		await price(2n * E)
		const baseline = await getAnvilWindowEthereum().anvilSnapshot()
		await demand(0n)
		await setCommitment(alice, 50n * E)
		const combined = await position(id)
		expect(combined).toMatchObject({ rep: 105n * E, commitment: 50n * E, targetCommitment: 0n, queued: false })
		await getAnvilWindowEthereum().anvilRevert(baseline)
		await setCommitment(alice, 50n * E)
		expect(await position(id)).toMatchObject({ rep: 105n * E, commitment: 100n * E, targetCommitment: 50n * E })
		// Retrying cannot consume nominal spare while demand exceeds backing.
		await setCommitment(alice, 50n * E)
		expect(await position(id)).toMatchObject({ rep: 105n * E, commitment: 100n * E, targetCommitment: 50n * E })
		await demand(0n)
		// With demand fully backed, retrying completes the same reduction.
		await setCommitment(alice, 50n * E)
		expect(await position(id)).toMatchObject({ rep: combined.rep, commitment: combined.commitment, queued: combined.queued })
		for (let i = 0; i < 3; i++) await setCommitment(alice, 50n * E)
		expect(await position(id)).toMatchObject({ rep: combined.rep, commitment: combined.commitment })
		expect((await account(keeper)).feesRawCollateral).toBe(0n)
	})

	test('a higher transaction gas price changes neither the removal outcome nor any account fees', async () => {
		const minimumK = E / 1_000n
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E - minimumK)
		await price(E + 1n)
		await setCommitment(alice, 100n * E - minimumK, 2_000_000_000n)
		// Only the 100-unit deficit is cut at once. The rest queues.
		expect(await position(id)).toMatchObject({ rep: 105n * E, commitment: 100n * E - 100n, targetCommitment: 100n * E - minimumK })
		expect((await account(keeper)).feesRawCollateral).toBe(0n)
	})

	test('a higher transaction gas price changes neither a whole-minimum removal nor any account fees', async () => {
		const minimumK = E / 1_000n
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E - 10n * minimumK)
		// The deficit is just under ten minimums, so backing covers demand and the owner can cut one minimum.
		await price(E + E / 10_000n)
		const baseline = await getAnvilWindowEthereum().anvilSnapshot()
		const outcomes = []
		for (const gasPrice of [undefined, 2_000_000_000n]) {
			await setCommitment(alice, 100n * E - minimumK, gasPrice)
			outcomes.push({ position: await position(id), keeper: await account(keeper), bob: await account(bob) })
			if (gasPrice === undefined) await getAnvilWindowEthereum().anvilRevert(baseline)
		}
		expect(outcomes[0]?.position).toMatchObject({ rep: 105n * E, commitment: 100n * E - minimumK, queued: false })
		expect(outcomes[1]).toEqual(outcomes[0])
		expect(outcomes[1]?.keeper.feesRawCollateral).toBe(0n)
	})

	test('a renewed price preserves reward limits and principal conservation (#1325)', async () => {
		await deposit(alice, 105n * E)
		await deposit(bob, 1_000n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E)
		await price(2n * E, 20)
		expect((await account(bob)).feesRawCollateral).toBe(0n)
		await getAnvilWindowEthereum().advanceTime(21n)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'isPriceValid' })).toBe(false)
		await price(2n * E)
		await expect(writeContractAndWait(bob, async () => bob.sendTransaction(await takeoverRequest(bob, ledger, id, 100n * E, 106n * E, 1_000n * E)))).rejects.toThrow('Takeover reward below minimum')
		await writeContractAndWait(bob, async () => bob.sendTransaction(await takeoverRequest(bob, ledger, id, 100n * E, 0n, 1_000n * E)))
		expect((await position(id)).rep).toBeLessThanOrEqual(105n * E)
		expect((await position(id)).rep + (await position((await account(bob)).positionId)).rep).toBe(1105n * E)
		expect((await account(keeper)).feesRawCollateral).toBe(0n)
		expect((await account(bob)).feesRawCollateral).toBe(0n)
	})

	test('#1333 healthy unused commitment earns vesting rewards and can reduce without an occupancy requirement', async () => {
		await deposit(alice, 105n * E)
		const a = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E)
		await deposit(bob, 945n * E)
		const b = await authorize(bob, 900n * E)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'demandRawCollateral' })).toBe(100n * E)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'fundFees', value: 86_400n * E }))
		await getAnvilWindowEthereum().advanceTime(100n)
		await setCommitment(bob, 0n)
		const latecomer = await account(bob)
		const incumbent = (await account(alice)).feesRawCollateral + (await position(a)).feesRawCollateral
		expect(latecomer.feesRawCollateral).toBeGreaterThan(incumbent * 8n)
		expect(await position(b)).toMatchObject({ commitment: 0n, rep: 0n })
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

	test('stale time preserves equal fees and removing unsupported commitment restores a share of new ones', async () => {
		await deposit(alice, 105n * E)
		await deposit(bob, 210n * E)
		const a = await authorize(alice, 100n * E)
		const b = await authorize(bob, 100n * E)
		await price(E, 1000)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'fundFees', value: 86400n * E }))
		await getAnvilWindowEthereum().advanceTime(1100n)
		await price(2n * E)
		const adverseAt = (await alice.getBlock()).timestamp
		const oldA = (await position(a)).feesRawCollateral
		const oldB = (await position(b)).feesRawCollateral
		expect(oldA).toBeGreaterThan(0n)
		expect(oldA).toBe(oldB)
		// Repricing puts Alice in distress without changing either outstanding commitment.
		expect(oldB).toBeGreaterThanOrEqual(550n * E)
		expect(oldB).toBeLessThan(552n * E)
		await getAnvilWindowEthereum().advanceTime(100n)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: artifact.abi, address: ledger, functionName: 'checkpoint' }))
		const distressedA = await position(a)
		expect(distressedA.commitment).toBe(100n * E)
		const earnedA = distressedA.feesRawCollateral - oldA
		// Fully backed commitment covers demand. No fee burns, and Bob receives everything
		// until Alice cuts her commitment to the 50 units she backs.
		const vested = ((await alice.getBlock()).timestamp - adverseAt) * E
		expect(vested).toBeGreaterThanOrEqual(100n * E)
		expect(earnedA).toBe(0n)
		expect((await position(b)).feesRawCollateral - oldB).toBe(vested)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'pendingBurnCash' })).toBe(0n)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: artifact.abi, address: ledger, functionName: 'settleFreeCut', args: [a] }))
		const restoredA = await position(a)
		expect(restoredA.commitment).toBe(50n * E)
		expect(restoredA.feesRawCollateral).toBeGreaterThanOrEqual(distressedA.feesRawCollateral)
		const restoredB = await position(b)
		const settledAt = (await alice.getBlock()).timestamp
		expect(restoredA.feesRawCollateral + restoredB.feesRawCollateral - oldA - oldB).toBe((settledAt - adverseAt) * E)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'pendingBurnCash' })).toBe(0n)
		await getAnvilWindowEthereum().advanceTime(100n)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: artifact.abi, address: ledger, functionName: 'checkpoint' }))
		const after = ((await alice.getBlock()).timestamp - settledAt) * E
		expect(after).toBeGreaterThanOrEqual(100n * E)
		const laterA = (await position(a)).feesRawCollateral - restoredA.feesRawCollateral
		// The raw unit lost to rounding goes to one of the two positions.
		expect(laterA - after / 3n).toBeLessThanOrEqual(1n)
		expect((await position(b)).feesRawCollateral - restoredB.feesRawCollateral).toBe(after - laterA)
		expect(await alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'pendingBurnCash' })).toBe(0n)
	})
})
