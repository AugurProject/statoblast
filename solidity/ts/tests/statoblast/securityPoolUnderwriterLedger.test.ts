import { takeoverRequest } from '../../testSupport/simulator/utils/contracts/takeover'
import { describe, expect, test } from 'bun:test'
import { decodeEventLog, parseAbi, toEventSelector } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as artifact } from '../../types/contractArtifact'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { capitalUnit as E, useCapitalTestFixture } from './securityPoolCapitalTestFixture'
import { collateralBalance, burnedCollateralBalance, receiptBurns } from './burnEvidence'

const alice = 0
const bob = 1
const keeper = 2

describe('Statoblast: individual shared-custody capital', () => {
	const f = useCapitalTestFixture(E, { priceDurationSeconds: 100_000n, funded: true })
	const {
		getAnvilWindowEthereum,
		client,
		timestamp,
		price,
		priceError,
		demand,
		fundFees,
		owner,
		position,
		ownerCollateral,
		requiredRep,
		liquidationStarted,
		liquidationTerms,
		readLedger,
		totals,
		repBalance,
		deposit,
		withdraw,
		setCommitment,
		authorize,
		setHealthTarget,
		settleFreeCut,
		tryExecuteReduction,
		checkpoint,
		takeOver,
	} = f
	// Start below one REP per collateral to exercise a later adverse report.
	const salePrice = (3n * E) / 5n
	const sellBeforeDecline = async (amount: bigint) => {
		await price(salePrice)
		await demand(amount)
	}
	const repSupply = () => client().readContract({ ...f.token, functionName: 'totalSupply' })
	const ledgerCollateral = () => collateralBalance(client(), f.harness.address, f.capital.address)
	const harnessCollateral = () => collateralBalance(client(), f.harness.address, f.harness.address)
	const burnedCollateral = () => burnedCollateralBalance(client(), f.harness.address)

	test('imported capacity cannot back purchases before the first accepted price', async () => {
		const fresh = await f.deploy()
		const controller = { ...f.harness, address: fresh.address }
		await writeContractAndWait(client(), () => client().writeContract({ ...controller, functionName: 'beginImport' }))
		await writeContractAndWait(client(), () => client().writeContract({ ...controller, functionName: 'importChoices', args: [0n, 1n, false] }))
		await writeContractAndWait(client(), () => client().writeContract({ ...controller, functionName: 'finishImport', args: [0n] }))
		const price = await client().readContract({ ...f.capital, address: fresh.ledger, functionName: 'conservativePrice' })
		expect(price).toBe(0n)
		expect(await client().readContract({ ...f.commitments, address: fresh.index, functionName: 'healthyCommitmentForNewDemand', args: [price] })).toBe(20n * E)
		const purchase = () => client().simulateContract({ ...controller, functionName: 'setDemandForPurchase', args: [E] })
		await expect(purchase()).rejects.toThrow('Healthy commitment insufficient')
		const until = Number((await timestamp()) + 100_000n)
		await writeContractAndWait(client(), () => client().writeContract({ ...controller, functionName: 'setPrice', args: [E, until] }))
		await purchase()
	})

	test('remaining active capacity tracks demand and queued reductions, and survives price expiry', async () => {
		const capacity = () => readLedger('remainingActiveCapacity')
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
		expect(await readLedger('isPriceValid')).toBe(false)
		expect(await capacity()).toBe(50n * E)
		await demand(50n * E)
		expect(await capacity()).toBe(0n)
		await expect(demand(50n * E + 1n)).rejects.toThrow('Healthy commitment insufficient')
	})

	test('principal alone authorizes underwriting without an ETH execution deposit', async () => {
		await deposit(alice, 210n * E)
		const id = await authorize(alice, 100n * E)
		expect((await position(id)).commitment).toBe(100n * E)
		expect(await ledgerCollateral()).toBe(0n)
	})
	test('#1552 anyone serves exactly the requested reduction once it is ready', async () => {
		await deposit(alice, 210n * E)
		await deposit(bob, 210n * E)
		const id = await authorize(alice, 100n * E)
		await authorize(bob, 100n * E)
		await demand(190n * E)
		await setCommitment(alice, 0n)
		// Not ready: execution leaves the request queued.
		await tryExecuteReduction(keeper, id)
		expect((await position(id)).commitment).toBe(100n * E)
		await demand(100n * E)
		await tryExecuteReduction(keeper, id)
		expect((await position(id)).commitment).toBe(0n)
		// An unknown position has no request to serve.
		await tryExecuteReduction(keeper, 999n)
	})
	test('ReductionExecuted reports the amount removed and no released REP for a partial reduction', async () => {
		await deposit(alice, 210n * E)
		const id = await authorize(alice, 100n * E)
		await demand(100n * E)
		await setCommitment(alice, 70n * E)
		await demand(70n * E)
		const hash = await tryExecuteReduction(keeper, id)
		const receipt = await client().getTransactionReceipt({ hash })
		const event = artifact.abi.find(item => item.type === 'event' && item.name === 'ReductionExecuted')
		if (event === undefined) throw new Error('Missing ReductionExecuted event ABI')
		const logs = receipt.logs.filter(log => log.address.toLowerCase() === f.capital.address.toLowerCase() && log.topics[0] === toEventSelector(event))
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
		await tryExecuteReduction(keeper, id)
		const after = await position(id)
		expect(after.rep).toBe(before.rep)
		expect(after.commitment).toBe(50n * E)
		expect(after.maxHealthyPrice).toBe(2n * before.maxHealthyPrice)
		const capacity = (atPrice: bigint) => client().readContract({ ...f.commitments, functionName: 'healthyCommitmentForNewDemand', args: [atPrice] })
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
		const { withdrawable } = await ownerCollateral(alice)
		expect(withdrawable).toBe(210n * E)
		await withdraw(alice, withdrawable)
		expect((await position(otherId)).commitment).toBe(100n * E)
		expect((await ownerCollateral(alice)).principal).toBe(0n)
	})

	test('oracle uncertainty cannot create distress without a real price decline', async () => {
		await priceError(500_000n)
		await price(E)
		const required = await requiredRep(100n * E)
		await deposit(alice, required)
		const id = await authorize(alice, 100n * E)
		await price((E * 1_005n) / 1_000n)
		expect(await liquidationStarted(id)).toBe(0n)
		expect((await position(id)).commitment).toBe(100n * E)
		expect((await owner(keeper)).feesRawCollateral).toBe(0n)
	})

	test('opposite ends of the correction band cannot create liquidation or a takeover clock', async () => {
		await priceError(500_000n)
		await price((E * 95n) / 100n)
		const required = await requiredRep(100n * E)
		expect(required).toBe(105n * E)
		await deposit(alice, required)
		const id = await authorize(alice, 100n * E)
		// Sell at full utilization, then move between the two correction limits.
		await price((salePrice * 95n) / 100n)
		await demand(100n * E)
		await price((E * 95n) / 100n)
		await price((E * 105n) / 100n)
		expect((await position(id)).commitment).toBe(100n * E)
		expect((await owner(keeper)).feesRawCollateral).toBe(0n)
		expect(await liquidationStarted(id)).toBe(0n)
		await deposit(keeper, 1_000n * E)
		await expect(takeOver(keeper, id, 100n * E, 0n, 1_000n * E)).rejects.toThrow('Adverse observation missing')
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
		expect(await client().readContract({ ...f.commitments, functionName: 'healthyCommitment', args: [2n * E] })).toBe(150n * E)
		await fundFees(fees)
		await getAnvilWindowEthereum().advanceTime(86_401n)
		await checkpoint(bob)
		const burn = await readLedger('pendingBurnCash')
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
		expect(await liquidationStarted(aliceId)).toBeGreaterThan(0n)
		expect(await liquidationStarted(bobId)).toBe(0n)
		await fundFees(101n * E)
		await getAnvilWindowEthereum().request({ method: 'evm_increaseTime', params: [86_401] })
		await getAnvilWindowEthereum().request({ method: 'evm_mine' })
		await checkpoint(bob)
		// Alice backs 50 of her 100 units, so Bob’s single fully backed unit earns everything.
		const aliceFees = (await owner(alice)).feesRawCollateral + (await position(aliceId)).feesRawCollateral
		const bobFees = (await owner(bob)).feesRawCollateral + (await position(bobId)).feesRawCollateral
		const burn = await readLedger('pendingBurnCash')
		expect(aliceFees).toBe(0n)
		expect(bobFees).toBe(101n * E)
		expect(burn).toBe(0n)
	})

	test('a fork choice preserves principal and leaves no ETH funding to transfer', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		const capacity = () => readLedger('remainingActiveCapacity')
		expect(await capacity()).toBe(80n * E)
		const forkTime = await timestamp()
		await writeContractAndWait(client(), () => client().writeContract({ ...f.harness, functionName: 'setFork', args: [forkTime] }))
		expect(await capacity()).toBe(0n)
		await writeContractAndWait(client(), () => client().writeContract({ ...f.harness, functionName: 'exportChoice', args: [client(alice).account.address] }))
		expect(await position(id)).toMatchObject({ rep: 105n * E, commitment: 100n * E })
		expect(await ledgerCollateral()).toBe(0n)
		await expect(withdraw(alice, E)).rejects.toThrow('Capital universe inactive')
	})

	test('records a standalone change to the authorized owner health target (#1418)', async () => {
		await deposit(alice, 200n * E)
		const setTarget = (target: bigint) => setHealthTarget(alice, target)
		await setTarget(15_000n)
		await authorize(alice, 100n * E)
		const receipt = await client().getTransactionReceipt({ hash: await setTarget(12_000n) })
		expect((await owner(alice)).targetHealthFactorBps).toBe(12_000n)
		const [event] = parseAbi(['event HealthTargetSet(address indexed owner, uint256 targetHealthFactorBps)'])
		if (event === undefined) throw new Error('Missing health target event ABI')
		const abi = [event]
		expect(receipt.logs.filter(log => log.topics[0] === toEventSelector(event)).map(log => decodeEventLog({ abi, topics: log.topics, data: log.data }).args)).toEqual([{ owner: client(alice).account.address, targetHealthFactorBps: 12_000n }])
	})

	test('personal health targets and exact principal survive other owners entering and leaving', async () => {
		await deposit(alice, 110n * E)
		await deposit(bob, 400n * E)
		await setHealthTarget(alice, 12_000n)
		await expect(authorize(alice, 100n * E)).rejects.toThrow('Chosen health target unmet')
		await deposit(alice, 16n * E)
		const a = await authorize(alice, 100n * E)
		await deposit(alice, 74n * E)
		const b = await authorize(bob, 100n * E)
		// Bob keeps 105 REP at the price plus the 20% withdrawal buffer.
		await withdraw(bob, (1_075n * E) / 4n)
		expect((await owner(alice)).freeAttoRep).toBe(0n)
		expect((await position(a)).rep).toBe(200n * E)
		expect((await position(b)).rep).toBe((525n * E) / 4n)
		expect(await repBalance(f.capital.address)).toBe((1_325n * E) / 4n)
	})

	test('only a deposit that restores full backing interrupts a running auction, even after the price expires', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E)
		await price(2n * E, 20n)
		const started = await liquidationStarted(id)
		expect(started).toBeGreaterThan(0n)
		const rescue = (await requiredRep(100n * E)) - 105n * E
		expect(rescue).toBeGreaterThan(0n)
		await expect(writeContractAndWait(client(alice), () => client(alice).writeContract({ ...f.capital, functionName: 'depositAndSetHealthTarget', args: [rescue - 1n, 12_000n] }))).rejects.toThrow('Chosen health target unmet')
		// One unit short leaves liquidation and its clock running, before and after expiry.
		await deposit(alice, rescue - 2n)
		expect(await liquidationStarted(id)).toBe(started)
		await getAnvilWindowEthereum().advanceTime(21n)
		await deposit(alice, 1n)
		expect(await liquidationStarted(id)).toBe(started)
		await deposit(keeper, 1_000n * E)
		const takeover = await takeoverRequest(client(keeper), f.capital.address, id, 100n * E, 0n, 1_000n * E)
		await deposit(alice, 1n)
		expect(await readLedger('isPriceValid')).toBe(false)
		expect(await position(id)).toMatchObject({ rep: 105n * E + rescue, commitment: 100n * E })
		expect(await liquidationStarted(id)).toBe(0n)
		await expect(writeContractAndWait(client(keeper), () => client(keeper).sendTransaction(takeover))).rejects.toThrow('Adverse observation missing')
		// The expired price protects nothing: a worse report reopens liquidation on a new clock.
		await price(3n * E)
		expect(await liquidationStarted(id)).toBe(await timestamp())
	})

	test('an ignored liquidation still costs the whole pledge after the price expires', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E)
		await price(2n * E, 20n)
		await deposit(keeper, 1_000n * E)
		await getAnvilWindowEthereum().advanceTime(7201n)
		await takeOver(keeper, id, 100n * E, 105n * E, 1_000n * E)
		expect((await position(id)).rep).toBe(0n)
	})

	test('an expired price restores backing but cannot raise the health target', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E)
		await price(2n * E, 20n)
		await getAnvilWindowEthereum().advanceTime(21n)
		const recover = (target: bigint) => writeContractAndWait(client(alice), () => client(alice).writeContract({ ...f.capital, functionName: 'depositAndSetHealthTarget', args: [200n * E, target] }))
		await expect(recover(12_000n)).rejects.toThrow('Capital price stale')
		await recover(10_000n)
		expect((await position(id)).rep).toBe(305n * E)
		expect(await liquidationStarted(id)).toBe(0n)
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
		expect((await owner(bob)).freeAttoRep).toBe(0n)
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
		const walletBefore = await repBalance(client(alice).account.address)
		const ledgerRepBefore = await repBalance(f.capital.address)
		const ownerBefore = await owner(alice)
		// The ledger multiplier is 10_500 bps, so 105 REP supports floor(100 / 3) ETH of K.
		const supported = (100n * E * E) / (3n * E)
		expect(supported * 3n).toBeLessThan(100n * E)
		const hash = await setCommitment(alice, supported)
		const remaining = await position(id)
		const removed = 100n * E - remaining.commitment
		expect(removed).toBe(100n * E - supported)
		expect(remaining.commitment).toBe(supported)
		expect(remaining.rep).toBe(105n * E)
		const required = await requiredRep(remaining.commitment)
		expect(remaining.rep).toBeGreaterThanOrEqual(required)
		expect(remaining.maxHealthyPrice).toBeGreaterThanOrEqual(3n * E)
		expect(await liquidationStarted(id)).toBe(0n)
		const removals = (await client().getTransactionReceipt({ hash })).logs
			.filter(log => log.address.toLowerCase() === f.capital.address.toLowerCase())
			.map(log => decodeEventLog({ abi: artifact.abi, data: log.data, topics: log.topics }))
			.filter(log => log.eventName === 'UnbackedCommitmentRemoved')
		expect(removals.map(log => log.args)).toEqual([{ positionId: id, removedCommitment: removed }])
		// Nobody is paid: no REP or ETH fee credit, no wallet transfer, no principal leaves the vault.
		expect(await owner(alice)).toEqual(ownerBefore)
		expect((await owner(keeper)).feesRawCollateral).toBe(0n)
		expect(await repBalance(client(alice).account.address)).toBe(walletBefore)
		expect(await repBalance(f.capital.address)).toBe(ledgerRepBefore)
		// Repeating the reduced value only keeps the healthy commitment.
		await setCommitment(alice, supported)
		expect(await position(id)).toMatchObject({ rep: 105n * E, commitment: supported, queued: false })
		expect(await owner(alice)).toEqual(ownerBefore)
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
		expect((await totals()).commitment).toBe(100n * E)
		expect(await liquidationStarted(id)).toBeGreaterThan(0n)
	})

	test('a reduction request first cuts a deficit below the minimum and queues the rest', async () => {
		const minimumK = E / 1_000n
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E - minimumK + 1n)
		await price(E + 1n)
		await setCommitment(alice, 100n * E - minimumK)
		// The cut covers only the 100-unit deficit and ends the liquidation. The rest waits.
		expect(await liquidationStarted(id)).toBe(0n)
		expect(await position(id)).toMatchObject({ commitment: 100n * E - 100n, targetCommitment: 100n * E - minimumK, rep: 105n * E })
		await demand(100n * E - minimumK)
		// The exit also has to leave the pool its safety buffer.
		await deposit(alice, 27n * E)
		await setCommitment(alice, 100n * E - minimumK)
		expect(await position(id)).toMatchObject({ commitment: 100n * E - minimumK, targetCommitment: 0n, rep: 132n * E })
		expect((await owner(keeper)).feesRawCollateral).toBe(0n)
	})

	test('increasing authorized capacity needs only sufficient REP collateral', async () => {
		await deposit(alice, 200n * E)
		const id = await authorize(alice, 100n * E)
		await authorize(alice, 120n * E + 1n)
		expect((await position(id)).commitment).toBe(120n * E + 1n)
		expect(await ledgerCollateral()).toBe(0n)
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
		await expect(takeOver(keeper, a, 50n * E, 0n, 1n)).rejects.toThrow('Receiver collateral insufficient')
		await takeOver(keeper, a, 50n * E, 0n, 500n * E)
		expect((await position(b)).rep).toBe(210n * E)
		expect((await position(a)).rep).toBe((105n * E) / 2n)
		expect((await position(a)).commitment).toBe(50n * E)
		expect((await totals()).commitment).toBe(200n * E)
		expect((await owner(keeper)).freeAttoRep).toBe(0n)
		expect((await position((await owner(keeper)).positionId)).rep).toBe((1105n * E) / 2n)
		expect((await owner(keeper)).feesRawCollateral).toBe(0n)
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
		await takeOver(keeper, source, 50n * E, 0n, 0n)
		expect(await position(receiver)).toMatchObject({ commitment: 150n * E, queued: false, targetCommitment: 0n })
		expect(await position(source)).toMatchObject({ rep: (105n * E) / 2n, commitment: 50n * E, queued: false })
	})

	test('a takeover into an existing receiver requires its entire chosen health target without pledging new principal', async () => {
		await deposit(alice, 105n * E)
		await deposit(bob, 210n * E)
		await deposit(keeper, 210n * E)
		await setHealthTarget(keeper, 15_000n)
		const source = await authorize(alice, 100n * E)
		await authorize(bob, 100n * E)
		const receiver = await authorize(keeper, 100n * E)
		await sellBeforeDecline(300n * E)
		await price(2n * E)
		await getAnvilWindowEthereum().advanceTime(7201n)
		const takeover = (maximumOwn: bigint) => takeOver(keeper, source, 50n * E, 0n, maximumOwn)
		await expect(takeover(0n)).rejects.toThrow('Receiver collateral insufficient')
		expect((await position(receiver)).rep).toBe(210n * E)
		await deposit(keeper, 210n * E - 1n)
		await expect(takeover(0n)).rejects.toThrow('Receiver collateral insufficient')
		await deposit(keeper, 1n)
		await takeover(0n)
		expect(await position(receiver)).toMatchObject({ rep: (945n * E) / 2n, commitment: 150n * E })
		expect((await owner(keeper)).freeAttoRep).toBe(0n)
		expect((await position(source)).rep).toBe((105n * E) / 2n)
		expect((await position(source)).commitment).toBe(50n * E)
	})

	test('reauthorization cannot reset the original auction', async () => {
		await deposit(alice, 105n * E)
		await deposit(keeper, 1_000n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E)
		await price(2n * E)
		const previousStart = await liquidationStarted(id)
		expect(previousStart).toBeGreaterThan(0n)
		await price(2n * E)
		await expect(authorize(alice, 100n * E)).rejects.toThrow('Chosen health target unmet')
		await getAnvilWindowEthereum().advanceTime(3601n)
		await price(2n * E)
		const nextStart = await liquidationStarted(id)
		expect(nextStart).toBe(previousStart)
		const takeover = async () => takeOver(keeper, id, 50n * E, 0n, 1_000n * E)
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
		const previousStart = await liquidationStarted(receiver)
		expect(previousStart).toBeGreaterThan(0n)
		await getAnvilWindowEthereum().advanceTime(3601n)
		await expect(takeOver(keeper, source, 50n * E, 0n, 0n)).rejects.toThrow('Receiver collateral insufficient')
		// The keeper now covers its own commitment. Alice's position still needs a transfer.
		await price((5n * E) / 4n)
		expect(await liquidationStarted(receiver)).toBe(0n)
		expect(await liquidationStarted(source)).toBe(previousStart)
		await takeOver(keeper, source, 50n * E, 0n, 0n)
		const repaired = await position(source)
		const enlarged = await position(receiver)
		expect(enlarged.commitment).toBeGreaterThan(100n * E)
		expect(enlarged.rep).toBeGreaterThan(180n * E)
		expect(enlarged.rep + repaired.rep).toBe(285n * E)
		expect(enlarged.commitment + repaired.commitment).toBe(200n * E)
	})

	test('a paid partial takeover inside the price uncertainty band keeps the original auction through expiry and a deeper report', async () => {
		await priceError(500_000n)
		await price(E)
		await deposit(alice, 130n * E)
		const id = await authorize(alice, 100n * E)
		await deposit(keeper, 1_000n * E)
		await authorize(keeper, 15n * E)
		await deposit(bob, 1_000n * E)
		await demand(100n * E)

		const clockStart = () => liquidationStarted(id)
		const paidSoFar = async () => (await liquidationTerms(id)).paidAttoRep
		const terms = () => liquidationTerms(id)
		await price((143n * E) / 100n, 60n)
		const started = await clockStart()
		expect(started).toBeGreaterThan(0n)
		const { liquidation, conservative } = await terms()
		await getAnvilWindowEthereum().advanceTime(10n)
		await takeOver(bob, id, 2n * E, 0n, 1_000n * E)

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
		expect(moved).toBeLessThan(await timestamp())
		expect(await paidSoFar()).toBe(paid)
		const renewed = await terms()
		expect(renewed.liquidation).toBe(liquidation)
		expect(renewed.conservative).toBeGreaterThan(conservative)
		await deposit(alice, E)
		expect(await clockStart()).toBe(moved)
		expect(await paidSoFar()).toBe(paid)
	})

	test('an adverse renewal updates the repair price, keeps the trigger and ages only the earlier shortage', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E)
		await price(2n * E, 20n)
		const previousStart = await liquidationStarted(id)
		await deposit(alice, E)
		expect(await liquidationStarted(id)).toBe(previousStart)
		await getAnvilWindowEthereum().advanceTime(21n)
		await deposit(alice, E)
		expect(await readLedger('isPriceValid')).toBe(false)
		expect(await liquidationStarted(id)).toBe(previousStart)
		await price(3n * E)
		// The added shortage starts at age zero, so the age is averaged over the whole shortage.
		const observedAt = await timestamp()
		const shortageAt = async (repairPrice: bigint) => 100n * E - (await client().readContract({ ...f.commitments, functionName: 'healthyCommitment', args: [repairPrice] }))
		const expectedElapsed = ((observedAt - previousStart) * (await shortageAt(2n * E))) / (await shortageAt(3n * E))
		const nextStart = observedAt - expectedElapsed
		expect(expectedElapsed).toBeGreaterThan(0n)
		expect(expectedElapsed).toBeLessThan(observedAt - previousStart)
		expect((await liquidationTerms(id)).elapsed).toBe(expectedElapsed)
		expect(await liquidationStarted(id)).toBe(nextStart)
		// The deposit backs the position at 2 REP but not at 3, so the first report still marks the start.
		await deposit(alice, 105n * E)
		expect(await liquidationStarted(id)).toBe(nextStart)
		expect(await liquidationTerms(id)).toMatchObject({ liquidation: 2n * E, conservative: 3n * E })
	})

	test.each([0n, 100n * E])('#1253 and #2041 an expired price pays the elapsed reward for a transfer, leaves a covered cut to the owner, and clears distress at demand %s', async amount => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(amount)
		await deposit(bob, 1_000n * E)
		await price(2n * E, 20n)
		const started = await liquidationStarted(id)
		expect(started).toBeGreaterThan(0n)
		await getAnvilWindowEthereum().advanceTime(1800n)
		const takeover = () => takeOver(bob, id, 100n * E, 0n, 1_000n * E)
		if (amount === 0n) {
			await expect(takeover()).rejects.toThrow('Backing already covers demand')
			await settleFreeCut(alice, id)
		} else {
			await takeover()
		}
		const elapsed = (await timestamp()) - started
		const reward = amount === 0n ? 0n : (105n * E * elapsed) / 7200n
		const repaired = await position(id)
		expect(repaired.commitment).toBeLessThan(100n * E)
		expect(repaired.commitment).toBeGreaterThan(0n)
		expect(repaired.rep).toBe(105n * E - reward)
		const clockStart = () => liquidationStarted(id)
		expect(await clockStart()).toBe(0n)
		expect(await liquidationTerms(id)).toMatchObject({ elapsed: 0n, paidAttoRep: 0n })
		await getAnvilWindowEthereum().advanceTime(3601n)
		await price(3n * E)
		expect(await clockStart()).toBe(await timestamp())
		expect(await liquidationTerms(id)).toMatchObject({ elapsed: 0n, paidAttoRep: 0n })
	})

	test('oracle-only recovery restarts the distress clock on a later price decline', async () => {
		await deposit(alice, 105n * E)
		await deposit(keeper, 1_000n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E)
		await price(2n * E)
		const trigger = await timestamp()
		await getAnvilWindowEthereum().advanceTime(3601n)
		await price(E)
		expect(await liquidationStarted(id)).toBe(0n)
		expect((await liquidationTerms(id)).elapsed).toBe(0n)
		await price(3n * E)
		const relapse = await timestamp()
		expect(relapse).toBeGreaterThan(trigger)
		expect(await liquidationStarted(id)).toBe(relapse)
		const takeover = async () => takeOver(keeper, id, 50n * E, 0n, 1_000n * E)
		await getAnvilWindowEthereum().advanceTime(7201n)
		await takeover()
		expect((await position(id)).rep).toBe((105n * E) / 2n)
	})

	test('same-block oracle recovery and relapse start a new liquidation interval', async () => {
		await deposit(alice, 105n * E)
		await deposit(keeper, 1_000n * E)
		const id = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E)
		await price(2n * E)
		const previousStart = await liquidationStarted(id)
		await getAnvilWindowEthereum().advanceTime(100n)
		const now = await timestamp()
		await writeContractAndWait(client(), () => client().writeContract({ ...f.harness, functionName: 'checkpointAndSetPrices', args: [E, 3n * E, Number(now) + 100_000] }))
		const nextStart = await liquidationStarted(id)
		expect(nextStart).toBeGreaterThan(previousStart)
		expect(nextStart).toBe(await timestamp())
		const takeover = async () => takeOver(keeper, id, 50n * E, 0n, 1_000n * E)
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
		const started = await liquidationStarted(id)
		await getAnvilWindowEthereum().advanceTime(7201n)
		await price(2n * E)
		await price(3n * E)
		// The clock counts at most the full duration, so it can stand later than the first report but not below that duration.
		const resumed = await liquidationStarted(id)
		expect(resumed).toBeGreaterThanOrEqual(started)
		expect((await timestamp()) - resumed).toBeGreaterThanOrEqual(7198n)
		await getAnvilWindowEthereum().advanceTime(2n)
		await takeOver(keeper, id, 50n * E, 0n, 1_000n * E)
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
		await takeOver(keeper, id, 2n, 1n, 1_000n * E)
		const remaining = 100n * E - 2n
		expect(await position(id)).toMatchObject({ rep: 105n * E - 2n, commitment: remaining, maxHealthyPrice: E })
		expect(await position(receiver)).toMatchObject({ rep: 1_000n * E + 1n, commitment: E + 2n })
		expect(await liquidationStarted(id)).toBe(0n)
		await price(2n * E)
		expect(await liquidationStarted(id)).toBe(await timestamp())
		const takeover = async () => takeOver(keeper, id, remaining, 0n, 1_000n * E)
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
		await setCommitment(alice, 0n)
		await demand(100n * E)
		await tryExecuteReduction(alice, a)
		expect((await position(a)).rep).toBe(0n)
		expect((await owner(alice)).freeAttoRep).toBe(210n * E)
		await price(2n * E)
		await withdraw(alice, 210n * E)
		expect((await owner(alice)).freeAttoRep).toBe(0n)
	})

	test('#1332 stale prepaid income stays with old healthy commitments', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await price(E, 100n)
		const initialEth = await ledgerCollateral()
		const initialRep = await repBalance(f.capital.address)
		const burnedBefore = await burnedCollateral()
		const supplyBefore = await repSupply()
		const harnessBefore = await harnessCollateral()
		await fundFees(86_400n * E)
		await getAnvilWindowEthereum().advanceTime(200n)
		const refresh = await price(E)
		const refreshBurns = await receiptBurns(client(), refresh)
		expect(refreshBurns.unassignedRawCollateral).toBe(0n)
		expect(await burnedCollateral()).toBe(burnedBefore + refreshBurns.unassignedRawCollateral)
		expect(await harnessCollateral()).toBe(harnessBefore)
		const before = await position(id)
		expect(before.feesRawCollateral).toBeGreaterThanOrEqual(200n * E)
		await getAnvilWindowEthereum().advanceTime(86_401n)
		await checkpoint(alice)
		const after = await position(id)
		expect(after.feesRawCollateral).toBe(86_400n * E)
		// All income remains assigned to the backing that earned it.
		expect(after.feesRawCollateral + (await burnedCollateral()) - burnedBefore).toBe(86_400n * E)
		expect(await repSupply()).toBe(supplyBefore)
		expect(await harnessCollateral()).toBe(harnessBefore)
		expect(await ledgerCollateral()).toBe(initialEth + after.feesRawCollateral)
		expect(await repBalance(f.capital.address)).toBe(initialRep)
	})

	for (const mode of ['stale', 'unhealthy', 'empty'] as const) {
		test(`terminal ${mode} fee income follows frozen eligibility (#1574)`, async () => {
			await deposit(alice, 105n * E)
			const id = mode === 'empty' ? 0n : await authorize(alice, 100n * E)
			if (mode === 'unhealthy') await sellBeforeDecline(100n * E)
			await price(mode === 'unhealthy' ? 2n * E : E, mode === 'stale' ? 100n : 100_000n)
			const originalEth = await ledgerCollateral()
			const originalRep = await repBalance(f.capital.address)
			const burnedBefore = await burnedCollateral()
			const supplyBefore = await repSupply()
			await fundFees(86_400n * E)
			await getAnvilWindowEthereum().advanceTime(200n)
			const forkTime = await timestamp()
			await writeContractAndWait(client(), () => client().writeContract({ ...f.harness, functionName: 'setFork', args: [forkTime] }))
			if (mode === 'stale') {
				await checkpoint(keeper)
				const atFork = await position(id)
				expect(atFork.feesRawCollateral).toBeGreaterThan(0n)
				expect(atFork.feesRawCollateral).toBeLessThan(86_400n * E)
				await getAnvilWindowEthereum().advanceTime(600n)
				await checkpoint(keeper)
				const stillVesting = await position(id)
				expect(stillVesting.feesRawCollateral).toBeGreaterThan(atFork.feesRawCollateral)
				expect(stillVesting.feesRawCollateral).toBeLessThan(86_400n * E)
			}
			await getAnvilWindowEthereum().advanceTime(86_401n)
			await checkpoint(keeper)
			const earned = await position(id)
			// A lone vault earns everything even without full backing. Only a pool without vaults burns.
			const earnedPerUnit = { empty: 0n, unhealthy: E, stale: E }[mode]
			expect(earned.feesRawCollateral).toBe(86_400n * earnedPerUnit)
			expect(await readLedger('pendingBurnCash')).toBe(86_400n * E - earned.feesRawCollateral)
			expect(await burnedCollateral()).toBe(burnedBefore)
			await writeContractAndWait(client(keeper), () => client(keeper).writeContract({ ...f.capital, functionName: 'flushBurn' }))
			expect(await burnedCollateral()).toBe(burnedBefore + 86_400n * E - earned.feesRawCollateral)
			expect(await ledgerCollateral()).toBe(originalEth + earned.feesRawCollateral)
			// A late resolution fee follows the same frozen commitments, never a new provider.
			await writeContractAndWait(client(), () => client().writeContract({ ...f.harness, functionName: 'fundResolutionFees', value: E }))
			await getAnvilWindowEthereum().advanceTime(3n * 86_400n + 1n)
			await checkpoint(keeper)
			const final = await position(id)
			expect(final.feesRawCollateral).toBe(86_401n * earnedPerUnit)
			expect(await readLedger('pendingBurnCash')).toBe(E - earnedPerUnit)
			expect(await repBalance(f.capital.address)).toBe(originalRep)
			expect(await repSupply()).toBe(supplyBefore)
		})
	}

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
		const required = await requiredRep(commitment)
		await deposit(alice, required)
		const id = await authorize(alice, commitment)
		await demand(1n)
		await price((12n * E) / 10n)

		await setCommitment(alice, 0n)

		expect(await position(id)).toMatchObject({ rep: required, commitment: minimum, queued: true, targetCommitment: 0n })
		expect((await owner(alice)).freeAttoRep).toBe(0n)
	})

	test('a partial reduction cuts only the deficit when it is below the minimum (#1449)', async () => {
		const minimum = E / 1_000n
		const commitment = 2n * minimum
		const required = await requiredRep(commitment)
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
		expect((await owner(alice)).freeAttoRep).toBe(0n)
	})

	for (const spareLeft of ['ample', 'exactly the deficit'] as const)
		test(`a covered deficit below the minimum is cut by its owner, frees no supported REP and rejects a second address (#2053, spare: ${spareLeft})`, async () => {
			const minimum = E / 1_000n
			const commitment = 3n * minimum
			const required = await requiredRep(commitment)
			await deposit(alice, required)
			const id = await authorize(alice, commitment)
			await deposit(bob, 210n * E)
			await authorize(bob, 100n * E)
			const supported = (commitment * 100n) / 112n
			expect(commitment - supported).toBeLessThan(minimum)
			const cutOwn = () => settleFreeCut(alice, id)
			const removeFromSecondAddress = () => takeOver(keeper, id, 1n, 0n, 0n)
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
			expect((await owner(keeper)).positionId).toBe(0n)
			expect((await owner(alice)).freeAttoRep).toBe(0n)
			await getAnvilWindowEthereum().anvilRevert(snapshot)
			await demand(spareLeft === 'ample' ? 90n * E : demandAtDeficit)
			await price((112n * E) / 100n)
			await expect(removeFromSecondAddress()).rejects.toThrow('Backing already covers demand')
			await cutOwn()

			expect(await position(id)).toMatchObject({ rep: required, commitment: supported, queued: false })
			expect((await owner(alice)).freeAttoRep).toBe(0n)
			expect((await owner(keeper)).positionId).toBe(0n)
			expect(await liquidationStarted(id)).toBe(0n)
			// Rounding may leave a few attoREP above the requirement. Nothing else is withdrawable.
			expect((await ownerCollateral(alice)).withdrawable).toBeLessThanOrEqual(2n)
			await expect(withdraw(alice, minimum / 100n)).rejects.toThrow('Owner collateral too low')
		})

	for (const { commitmentBps, priceBps } of [
		{ commitmentBps: 30_000n, priceBps: 20_000n },
		{ commitmentBps: 28_000n, priceBps: 16_000n },
	])
		test(`an owner reduction past its deficit cuts the deficit and queues the rest below the minimum (commitment ${commitmentBps}, price ${priceBps})`, async () => {
			const minimum = E / 1_000n
			const commitment = (minimum * commitmentBps) / 10_000n
			const required = await requiredRep(commitment)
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
			expect((await owner(alice)).freeAttoRep).toBe(0n)
			await expect(withdraw(alice, minimum / 100n)).rejects.toThrow('Owner collateral too low')
		})

	test('with zero demand an extreme adverse price permits a queued exit but no keeper payment', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await price(((1n << 128n) - 1n) * E) // The highest price a funded report can set.
		await setCommitment(alice, 0n)
		expect(await position(id)).toMatchObject({ rep: 0n, commitment: 0n })
		expect((await owner(keeper)).freeAttoRep).toBe(0n)
		// The finished exit credits its owner at once.
		expect((await owner(alice)).freeAttoRep).toBe(105n * E)
		expect((await ownerCollateral(alice)).withdrawable).toBe(105n * E)
		expect(await repBalance(f.capital.address)).toBe(105n * E)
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
		expect((await owner(keeper)).feesRawCollateral).toBe(0n)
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
			outcomes.push({ position: await position(id), keeper: await owner(keeper), bob: await owner(bob) })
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
		await price(2n * E, 20n)
		expect((await owner(bob)).feesRawCollateral).toBe(0n)
		await getAnvilWindowEthereum().advanceTime(21n)
		expect(await readLedger('isPriceValid')).toBe(false)
		await price(2n * E)
		await expect(takeOver(bob, id, 100n * E, 106n * E, 1_000n * E)).rejects.toThrow('Takeover reward below minimum')
		await takeOver(bob, id, 100n * E, 0n, 1_000n * E)
		expect((await position(id)).rep).toBeLessThanOrEqual(105n * E)
		expect((await position(id)).rep + (await position((await owner(bob)).positionId)).rep).toBe(1105n * E)
		expect((await owner(keeper)).feesRawCollateral).toBe(0n)
		expect((await owner(bob)).feesRawCollateral).toBe(0n)
	})

	test('#1333 healthy unused commitment earns vesting rewards and can reduce without an occupancy requirement', async () => {
		await deposit(alice, 105n * E)
		const a = await authorize(alice, 100n * E)
		await sellBeforeDecline(100n * E)
		await deposit(bob, 945n * E)
		const b = await authorize(bob, 900n * E)
		expect(await readLedger('demandRawCollateral')).toBe(100n * E)
		await fundFees(86_400n * E)
		await getAnvilWindowEthereum().advanceTime(100n)
		await setCommitment(bob, 0n)
		const latecomer = await owner(bob)
		const incumbent = (await owner(alice)).feesRawCollateral + (await position(a)).feesRawCollateral
		expect(latecomer.feesRawCollateral).toBeGreaterThan(incumbent * 8n)
		expect(await position(b)).toMatchObject({ commitment: 0n, rep: 0n })
		const walletBefore = await repBalance(client(bob).account.address)
		await withdraw(bob, 945n * E)
		expect(await repBalance(client(bob).account.address)).toBe(walletBefore + 945n * E)
		expect((await owner(bob)).feesRawCollateral).toBe(latecomer.feesRawCollateral)
		expect(await readLedger('demandRawCollateral')).toBe(100n * E)
	})

	test('income with no outstanding commitment cannot be captured by a later authorization', async () => {
		await deposit(alice, 105n * E)
		const burnedBefore = await burnedCollateral()
		await fundFees(86_400n * E)
		await getAnvilWindowEthereum().advanceTime(200n)
		const id = await authorize(alice, 100n * E)
		expect(await readLedger('pendingBurnCash')).toBeGreaterThan(0n)
		expect(await burnedCollateral()).toBe(burnedBefore)
		const burnHash = await writeContractAndWait(client(keeper), () => client(keeper).writeContract({ ...f.capital, functionName: 'flushBurn' }))
		const burned = (await burnedCollateral()) - burnedBefore
		expect(burned).toBeGreaterThan(0n)
		expect((await receiptBurns(client(), burnHash)).unassignedRawCollateral).toBe(burned)
		expect((await position(id)).feesRawCollateral).toBe(0n)
		for (let i = 0; i < 3; i++) {
			await getAnvilWindowEthereum().advanceTime(100n)
			await checkpoint(keeper)
		}
		await getAnvilWindowEthereum().advanceTime(86_101n)
		await checkpoint(keeper)
		const earned = (await position(id)).feesRawCollateral
		expect(earned).toBeLessThan(86_400n * E)
		expect(earned + (await burnedCollateral()) - burnedBefore).toBe(86_400n * E)
		expect(await ledgerCollateral()).toBe(earned)
	})

	test('stale time preserves equal fees and removing unsupported commitment restores a share of new ones', async () => {
		await deposit(alice, 105n * E)
		await deposit(bob, 210n * E)
		const a = await authorize(alice, 100n * E)
		const b = await authorize(bob, 100n * E)
		await price(E, 1000n)
		await fundFees(86400n * E)
		await getAnvilWindowEthereum().advanceTime(1100n)
		await price(2n * E)
		const adverseAt = await timestamp()
		const oldA = (await position(a)).feesRawCollateral
		const oldB = (await position(b)).feesRawCollateral
		expect(oldA).toBeGreaterThan(0n)
		expect(oldA).toBe(oldB)
		// Repricing puts Alice in distress without changing either outstanding commitment.
		expect(oldB).toBeGreaterThanOrEqual(550n * E)
		expect(oldB).toBeLessThan(552n * E)
		await getAnvilWindowEthereum().advanceTime(100n)
		await checkpoint(alice)
		const distressedA = await position(a)
		expect(distressedA.commitment).toBe(100n * E)
		const earnedA = distressedA.feesRawCollateral - oldA
		// Fully backed commitment covers demand. No fee burns, and Bob receives everything
		// until Alice cuts her commitment to the 50 units she backs.
		const vested = ((await timestamp()) - adverseAt) * E
		expect(vested).toBeGreaterThanOrEqual(100n * E)
		expect(earnedA).toBe(0n)
		expect((await position(b)).feesRawCollateral - oldB).toBe(vested)
		expect(await readLedger('pendingBurnCash')).toBe(0n)
		await settleFreeCut(alice, a)
		const restoredA = await position(a)
		expect(restoredA.commitment).toBe(50n * E)
		expect(restoredA.feesRawCollateral).toBeGreaterThanOrEqual(distressedA.feesRawCollateral)
		const restoredB = await position(b)
		const settledAt = await timestamp()
		expect(restoredA.feesRawCollateral + restoredB.feesRawCollateral - oldA - oldB).toBe((settledAt - adverseAt) * E)
		expect(await readLedger('pendingBurnCash')).toBe(0n)
		await getAnvilWindowEthereum().advanceTime(100n)
		await checkpoint(alice)
		const after = ((await timestamp()) - settledAt) * E
		expect(after).toBeGreaterThanOrEqual(100n * E)
		const laterA = (await position(a)).feesRawCollateral - restoredA.feesRawCollateral
		// The raw unit lost to rounding goes to one of the two positions.
		expect(laterA - after / 3n).toBeLessThanOrEqual(1n)
		expect((await position(b)).feesRawCollateral - restoredB.feesRawCollateral).toBe(after - laterA)
		expect(await readLedger('pendingBurnCash')).toBe(0n)
	})
})
