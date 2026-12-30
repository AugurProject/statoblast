import { readRepairAuctionPositions, readOwnerCollateral } from '../../testSupport/capitalLens'
import { liquidationProgress, takeoverRequest } from '../../testSupport/simulator/utils/contracts/takeover'
import { collateralBalance } from './burnEvidence'
import { beforeAll, describe, expect, test } from 'bun:test'
import { decodeEventLog, encodeDeployData, encodeFunctionData, keccak256, type Address, type Hash } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact,
	test_statoblast_CapitalRepairAuctionHarness_CapitalRepairAuctionHarness as harnessArtifact,
	test_statoblast_CapitalRepairAuctionHarness_CapitalRepairAuctionAdapterMock as adapterArtifact,
	ReputationToken_ReputationToken as tokenArtifact,
} from '../../types/contractArtifact'
import { useIsolatedAnvilNode } from '../../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { setupTestAccounts } from '../../testSupport/simulator/utils/utilities'
import { deployCapitalTestComponents } from './securityPoolCapitalTestComponents'

const ATTO_ETH_PER_ETH = 10n ** 18n
const LOT = 10n ** 15n
// The multiplier is 10500; 21 divides REP per lot, making its initial floor exact.
const REP = 2_100_000_000_000_000n

describe('Statoblast: individually owned lazy auction capital', () => {
	const { getAnvilWindowEthereum, setBaselineSnapshot } = useIsolatedAnvilNode()
	let caller: WriteClient
	let first: WriteClient
	let second: WriteClient
	let harness: Address
	let capital: Address
	let index: Address
	let adapter: Address
	let token: Address
	const call = (functionName: 'installRepairAuction', rep = REP, lot = LOT) => writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName, args: [adapter, 3n, rep, lot] }))
	const position = (id: bigint) => caller.readContract({ abi: indexArtifact.abi, address: index, functionName: 'accountOf', args: [id] })
	const owner = (address: Address) => caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'ownerAccount', args: [address] })
	const unclaimed = (holder: Address) => caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'unclaimedRepairAuctionBids', args: [holder] })
	const bidPosition = async (id: bigint) => {
		const [result] = await readRepairAuctionPositions(caller, capital, [id])
		if (result === undefined) throw new Error('Bid position missing')
		return result
	}
	const claimAs = (client: WriteClient, ids: bigint[]) => writeContractAndWait(client, () => client.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'claimRepairAuctionBids', args: [ids] }))
	/** `caller` places no bids here, so its claims are a stranger's. */
	const strangerClaim = (id: bigint) => claimAs(caller, [id])
	/** The bidder claims its own bid. */
	const materialize = async (id: bigint) => {
		const { bidder } = await caller.readContract({ abi: adapterArtifact.abi, address: adapter, functionName: 'bidPosition', args: [id] })
		const client = [caller, first, second, createWriteClient(getAnvilWindowEthereum(), TEST_ADDRESSES[3])].find(candidate => candidate.account.address === bidder)
		if (client === undefined) throw new Error('Bidder client missing')
		return claimAs(client, [id])
	}
	const setPrice = async (price: bigint, seconds = 100_000n) => {
		const now = (await caller.getBlock()).timestamp
		return writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setPrice', args: [price, Number(now + seconds)] }))
	}
	type Choice = { rep: bigint; commitment: bigint; targetCommitment: bigint; reductionOrder: bigint }
	/** Import a branch choice for `holder` during the import phase, with its custody. */
	const importChoice = async (holder: Address, choice: Choice, target = 10_000n) => {
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [capital, choice.rep] }))
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importChoice', args: [holder, choice, target] }))
	}
	const active = (rep: bigint, commitment: bigint): Choice => ({ rep, commitment, targetCommitment: 0n, reductionOrder: 0n })
	const activate = async (demand = 3n * LOT) => {
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [capital, 3n * REP] }))
		await call('installRepairAuction')
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'finishImport', args: [demand] }))
	}

	beforeAll(async () => {
		const ethereum = getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		caller = createWriteClient(ethereum, TEST_ADDRESSES[0])
		first = createWriteClient(ethereum, TEST_ADDRESSES[1])
		second = createWriteClient(ethereum, TEST_ADDRESSES[2])
		const components = await deployCapitalTestComponents(caller)
		if (components.contractAddress === undefined) throw new Error('Test components missing')
		const deployed = await caller.waitForTransactionReceipt({ hash: await caller.sendTransaction({ data: encodeDeployData({ abi: harnessArtifact.abi, bytecode: `0x${harnessArtifact.evm.bytecode.object}`, args: [components.contractAddress] }) }) })
		if (deployed.contractAddress === undefined) throw new Error('Capital auction harness missing')
		harness = deployed.contractAddress
		capital = await caller.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'ledger' })
		index = await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'commitmentIndex' })
		token = await caller.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'token' })
		const auction = await caller.waitForTransactionReceipt({ hash: await caller.sendTransaction({ data: encodeDeployData({ abi: adapterArtifact.abi, bytecode: `0x${adapterArtifact.evm.bytecode.object}`, args: [capital] }) }) })
		if (auction.contractAddress === undefined) throw new Error('Auction adapter missing')
		adapter = auction.contractAddress
		await expect(caller.writeContract({ abi: adapterArtifact.abi, address: adapter, functionName: 'setBid', args: [1n, first.account.address, 2n] })).rejects.toThrow('Only the repair auction')
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setRepairAuction', args: [adapter] }))
		await writeContractAndWait(caller, () => caller.writeContract({ abi: adapterArtifact.abi, address: adapter, functionName: 'setBid', args: [1n, first.account.address, 2n] }))
		await writeContractAndWait(caller, () => caller.writeContract({ abi: adapterArtifact.abi, address: adapter, functionName: 'setBid', args: [2n, second.account.address, 1n] }))
		await setPrice(ATTO_ETH_PER_ETH)
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'beginImport' }))
		await setBaselineSnapshot()
	})

	test('installation requires real collateral, valid lot precision and the fork authority', async () => {
		await expect(call('installRepairAuction')).rejects.toThrow('Auction principal unfunded')
		await expect(call('installRepairAuction', REP + 1n)).rejects.toThrow('Auction collateral ratio rounds per vault')
		await expect(call('installRepairAuction', REP, LOT - 1n)).rejects.toThrow('Invalid auction position')
		await expect(caller.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'installUnclaimedAuctionPosition', args: [adapter, 3n, REP, LOT] })).rejects.toThrow('Only fork authority')
		await activate()
		await expect(call('installRepairAuction')).rejects.toThrow('Auction position installation unavailable')
	})

	test('unclaimed winners count fully and detach only their own principal and fees', async () => {
		await activate()
		expect(await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'totals' })).toMatchObject({ rep: 3n * REP, commitment: 3n * LOT, healthy: 3n * LOT })
		// Unclaimed lots stay in the auction position; the bidder's own account shows only what it holds.
		expect(await readOwnerCollateral(caller, capital, first.account.address)).toMatchObject({ principal: 0n, commitment: 0n, withdrawable: 0n })
		expect(await unclaimed(first.account.address)).toBe(1n)
		// Bids choose no health target; winning lots arrive at the protocol floor.
		expect((await owner(first.account.address)).targetHealthFactorBps).toBe(0n)
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'creditFees', value: 30n }))
		// Crediting earned fees moves no collateral: the harness plays the settlement that keeps it.
		expect(await collateralBalance(caller, harness, capital)).toBe(0n)
		expect(await bidPosition(1n)).toMatchObject({ principal: 2n * REP, commitment: 2n * LOT, earnedRawCollateral: 20n, claimed: false })
		await materialize(1n)
		const firstOwner = await owner(first.account.address)
		expect(firstOwner).toMatchObject({ targetHealthFactorBps: 0n, feesRawCollateral: 20n })
		expect(await position(firstOwner.positionId)).toMatchObject({ rep: 2n * REP, commitment: 2n * LOT })
		expect(await position(1n)).toMatchObject({ rep: REP, commitment: LOT })
		await materialize(2n)
		expect((await owner(second.account.address)).feesRawCollateral).toBe(10n)
		expect(await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'totals' })).toMatchObject({ rep: 3n * REP, commitment: 3n * LOT, healthy: 3n * LOT })
		await materialize(1n)
		expect(await owner(first.account.address)).toEqual(firstOwner)
	})

	test('materialization requires no ETH and preserves every winning commitment', async () => {
		await activate()
		await materialize(1n)
		const id = (await owner(first.account.address)).positionId
		expect(await position(id)).toMatchObject({ rep: 2n * REP, commitment: 2n * LOT })
		expect(await collateralBalance(caller, harness, capital)).toBe(0n)
		expect(await collateralBalance(caller, harness, adapter)).toBe(0n)
		expect((await owner(second.account.address)).positionId).toBe(0n)
	})

	test('a materialized distressed winner keeps the original liquidation start and other winners remain unchanged', async () => {
		await activate()
		await setPrice(3n * ATTO_ETH_PER_ETH)
		const started = await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'liquidationStarted', args: [1n] })
		await getAnvilWindowEthereum().advanceTime(3601n)
		await materialize(1n)
		const id = (await owner(first.account.address)).positionId
		expect(await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'liquidationStarted', args: [id] })).toBe(started)
		expect(await bidPosition(2n)).toMatchObject({ principal: REP, commitment: LOT, liquidationStarted: started, claimed: false })
		await expect(writeContractAndWait(caller, async () => caller.sendTransaction(await takeoverRequest(caller, capital, 1n, LOT, 0n, 0n)))).rejects.toThrow('Claim an individual repair auction bid')
		const forkTime = (await caller.getBlock()).timestamp
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setFork', args: [forkTime] }))
		await expect(writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'exportChoice', args: [adapter] }))).rejects.toThrow('Claim an individual repair auction bid')
	})

	const setCommitment = (client: WriteClient, commitment: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'setCommitment', args: [commitment] }))

	test('a minimum winner can queue an exit without a keeper payment when demand is zero', async () => {
		await activate(0n)
		await setPrice(3n * ATTO_ETH_PER_ETH)
		const callerBefore = await owner(caller.account.address)
		await materialize(2n)
		await setCommitment(second, 0n)
		const secondOwner = await owner(second.account.address)
		expect(await position(secondOwner.positionId)).toMatchObject({ commitment: 0n, rep: 0n })
		expect(secondOwner.freeAttoRep).toBeGreaterThan(0n)
		expect(await owner(caller.account.address)).toEqual(callerBefore)
		expect(await caller.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [capital] })).toBe(3n * REP)
		expect(await position(1n)).toMatchObject({ rep: 2n * REP, commitment: 2n * LOT })
		expect((await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'unclaimedAuctionPosition' })).remainingLots).toBe(2n)
	})

	test('removing unbacked commitment never takes more than spare capacity and leaves each residual fully backed', async () => {
		await activate(LOT + LOT / 3n)
		// At price 4 the first lot's deficit is a whole minimum, so the owner's reduction is applied
		// rather than queued; a smaller deficit would queue (#1449).
		await setPrice(4n * ATTO_ETH_PER_ETH)
		await materialize(1n)
		const firstId = (await owner(first.account.address)).positionId
		await setCommitment(first, LOT)
		const reduced = await position(firstId)
		expect(reduced).toMatchObject({ rep: 2n * REP, commitment: LOT, queued: false })
		const required = await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'requiredRep', args: [reduced.commitment, 10_000n] })
		expect(reduced.rep).toBeGreaterThanOrEqual(required)
		expect((await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'totals' })).commitment).toBe(2n * LOT)
		// The second winner is already at the minimum. Its own reservation cannot release backed REP.
		await materialize(2n)
		const secondId = (await owner(second.account.address)).positionId
		await setCommitment(second, 0n)
		expect(await position(secondId)).toMatchObject({ rep: REP, commitment: LOT })
		expect((await position(secondId)).queued).toBe(true)
		expect((await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'totals' })).commitment).toBe(2n * LOT)
		expect((await owner(caller.account.address)).feesRawCollateral).toBe(0n)
		// A demand drop now permits the queued exit.
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setDemandForPurchase', args: [LOT / 2n] }))
		expect(await position(secondId)).toMatchObject({ commitment: LOT })
		await writeContractAndWait(second, () => second.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'tryExecuteReduction', args: [secondId] }))
		expect(await position(secondId)).toMatchObject({ commitment: 0n, rep: 0n })
	})

	test('materialization pays nothing regardless of gas price', async () => {
		await activate(0n)
		await setPrice(3n * ATTO_ETH_PER_ETH)
		await writeContractAndWait(caller, () => caller.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'claimRepairAuctionBids', args: [[2n]], gasPrice: 10n ** 9n }))
		expect((await owner(caller.account.address)).feesRawCollateral).toBe(0n)
		expect(await collateralBalance(caller, harness, adapter)).toBe(0n)
		expect(await position(1n)).toMatchObject({ rep: 2n * REP, commitment: 2n * LOT })
		expect((await position((await owner(second.account.address)).positionId)).commitment).toBe(LOT)
	})

	test('a healthy winner keeping its commitment removes nothing and pays nothing', async () => {
		await activate(0n)
		await materialize(2n)
		const id = (await owner(second.account.address)).positionId
		await setCommitment(second, LOT)
		expect(await position(id)).toMatchObject({ rep: REP, commitment: LOT })
		expect((await owner(caller.account.address)).feesRawCollateral).toBe(0n)
	})

	test.each([false, true])('a funded repair moves only its target takeover reward, preserves another winner’s fees and exports each owner’s held position (expired=%s)', async expired => {
		await activate()
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'creditFees', value: 30n }))
		await setPrice(6n * ATTO_ETH_PER_ETH, expired ? 60n : 100_000n)
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [caller.account.address, 3n * REP] }))
		await writeContractAndWait(caller, () => caller.writeContract({ abi: tokenArtifact.abi, address: token, functionName: 'approve', args: [capital, 3n * REP] }))
		await writeContractAndWait(caller, () => caller.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'deposit', args: [3n * REP] }))
		if (expired) await getAnvilWindowEthereum().advanceTime(61n)
		const bounds = { maximumOwnerPrincipal: 5n * REP, maximumOwnerCommitment: LOT, expectedTargetHealthFactorBps: 10_000n, expectedAcceptedPriceEpoch: await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'acceptedPriceEpoch' }), liquidationEpoch: 0n }
		expect(await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'isPriceValid' })).toBe(!expired)
		await expect(caller.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'takeOverRepairAuctionBid', args: [1n, LOT, 0n, 3n * REP, { ...bounds, maximumOwnerPrincipal: 3n * REP - 1n }] })).rejects.toThrow('Takeover owner principal exceeds limit')
		expect((await owner(first.account.address)).positionId).toBe(0n)
		expect((await caller.readContract({ abi: adapterArtifact.abi, address: adapter, functionName: 'bidPosition', args: [1n] })).claimed).toBe(false)
		await writeContractAndWait(caller, () => caller.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'takeOverRepairAuctionBid', args: [1n, LOT, 0n, 3n * REP, bounds] }))
		const acquired = await position((await owner(caller.account.address)).positionId)
		const firstAccount = await owner(first.account.address)
		const remaining = await position(firstAccount.positionId)
		expect(acquired.commitment).toBe(LOT)
		expect(acquired.rep + remaining.rep + firstAccount.freeAttoRep).toBe(5n * REP)
		expect(remaining.commitment).toBe(LOT)
		expect(firstAccount.feesRawCollateral).toBe(20n)
		const [taken, untouched] = await readRepairAuctionPositions(caller, capital, [1n, 2n])
		expect(taken).toMatchObject({ bidder: first.account.address, claimed: true })
		expect(untouched).toMatchObject({ principal: REP, commitment: LOT, earnedRawCollateral: 10n, claimed: false })
		expect(await position(1n)).toMatchObject({ rep: REP, commitment: LOT })
		await expect(caller.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'takeOverRepairAuctionBid', args: [2n, LOT, 0n, 0n, bounds] })).rejects.toThrow('Receiver collateral insufficient')
		expect((await owner(second.account.address)).positionId).toBe(0n)
		// I-CLAIM-BEFORE-FORK: the claim credited both winning lots to the bidder, but fork export
		// carries each owner's position as held after settlement, not the credited lots.
		const forkTime = (await caller.getBlock()).timestamp
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setFork', args: [forkTime] }))
		for (const holder of [first.account.address, caller.account.address]) {
			expect(await unclaimed(holder)).toBe(0n)
			const { result } = await caller.simulateContract({ abi: capitalArtifact.abi, address: capital, functionName: 'exportChoice', args: [holder], account: harness })
			await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'exportChoice', args: [holder] }))
			const [choice] = result
			const held = await position((await owner(holder)).positionId)
			expect(choice).toMatchObject({ rep: held.rep, commitment: LOT })
		}
		expect((await owner(first.account.address)).positionId).toBe(firstAccount.positionId)
		await expect(caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'exportChoice', args: [second.account.address] })).rejects.toThrow('Claim repair auction bids before choosing')
	})

	test('each bid earns the same fees in every claim order, matching its preview, and floors never overpay', async () => {
		const third = createWriteClient(getAnvilWindowEthereum(), TEST_ADDRESSES[3])
		await writeContractAndWait(caller, () => caller.writeContract({ abi: adapterArtifact.abi, address: adapter, functionName: 'setBid', args: [3n, third.account.address, 3n] }))
		// Bids 1, 2 and 3 win 2, 1 and 3 lots.
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [capital, 6n * REP] }))
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'installRepairAuction', args: [adapter, 6n, REP, LOT] }))
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'finishImport', args: [6n * LOT] }))
		const credit = 100n
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'creditFees', value: credit }))
		const bidders = new Map([
			[1n, first.account.address],
			[2n, second.account.address],
			[3n, third.account.address],
		])
		const fees = async (id: bigint) => {
			const bidder = bidders.get(id)
			if (bidder === undefined) throw new Error('Bidder missing')
			return (await owner(bidder)).feesRawCollateral
		}
		const orders = [
			[1n, 2n, 3n],
			[1n, 3n, 2n],
			[2n, 1n, 3n],
			[2n, 3n, 1n],
			[3n, 1n, 2n],
			[3n, 2n, 1n],
		]
		const ethereum = getAnvilWindowEthereum()
		const earnedByOrder: bigint[][] = []
		for (const order of orders) {
			const saved = await ethereum.requestRaw({ method: 'evm_snapshot', params: [] })
			if (typeof saved !== 'string') throw new Error('Snapshot identifier missing')
			const earned = new Map<bigint, bigint>()
			for (const id of order) {
				const preview = (await bidPosition(id)).earnedRawCollateral
				const before = await fees(id)
				await materialize(id)
				const paid = (await fees(id)) - before
				expect(paid).toBe(preview)
				earned.set(id, paid)
			}
			const auctionPosition = await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'unclaimedAuctionPosition' })
			const paid = [...earned.values()].reduce((sum, value) => sum + value, 0n)
			// The auction position is empty; only the floors' dust stays unallocated, below one attoETH per bid plus one.
			expect(auctionPosition.remainingLots).toBe(0n)
			expect(paid + auctionPosition.unallocatedFeesRawCollateral).toBe(credit)
			expect(auctionPosition.unallocatedFeesRawCollateral).toBeLessThan(BigInt(order.length) + 1n)
			earnedByOrder.push([1n, 2n, 3n].map(id => earned.get(id) ?? -1n))
			if ((await ethereum.requestRaw({ method: 'evm_revert', params: [saved] })) !== true) throw new Error('Snapshot revert failed')
		}
		// 100 attoETH over 6 lots: each lot owns 16.67, floored per bid.
		for (const earned of earnedByOrder) expect(earned).toEqual([33n, 16n, 49n])
	})

	test('a non-dividing fee remainder carries into the next accrual after a claim', async () => {
		await activate()
		const auction = () => caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'unclaimedAuctionPosition' })
		const scale = 10n ** 18n
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'creditFees', value: 1n }))
		await materialize(1n)
		expect((await auction()).slice(5)).toEqual([1n, scale / 3n, scale % 3n])
		// Two lots now belong to the first owner. The remaining lot gets one of three new units.
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'creditFees', value: 3n }))
		await materialize(2n)
		const [, , , , , unallocated, perLot, carry] = await auction()
		expect(perLot).toBe(scale / 3n + scale + (scale % 3n))
		expect(carry).toBe(0n)
		const firstAccount = await owner(first.account.address)
		const secondAccount = await owner(second.account.address)
		expect(firstAccount.feesRawCollateral + (await position(firstAccount.positionId)).feesRawCollateral + secondAccount.feesRawCollateral + unallocated).toBe(4n)
	})

	test('new income keeps its original ownership when another bidder claims first', async () => {
		await activate()
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'creditFees', value: 30n }))
		await materialize(1n)
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'creditFees', value: 30n }))
		await materialize(2n)
		await writeContractAndWait(first, () => first.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'claimEarnings', args: [first.account.address] }))
		expect((await owner(second.account.address)).feesRawCollateral).toBe(20n)
		expect((await owner(first.account.address)).feesRawCollateral).toBe(0n)
		// The first owner has claimed 40 attoETH; only the second owner
		// still owns the remaining 20 attoETH in capital custody.
		expect(await collateralBalance(caller, harness, capital)).toBe(20n)
	})

	test('frozen ownership detaches after backing migration without moving principal or changing the snapshot', async () => {
		await activate()
		const timestamp = (await caller.getBlock()).timestamp
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setFork', args: [timestamp] }))
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'releaseForkBacking' }))
		expect(await caller.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [capital] })).toBe(0n)
		await materialize(1n)
		// The harness plays the fork coordinator, which keeps the totals the ledger froze.
		expect(await caller.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'frozenBackingAttoRep' })).toBe(3n * REP)
		expect(await caller.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'frozenCommitmentRawCollateral' })).toBe(3n * LOT)
		expect(await caller.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [capital] })).toBe(0n)
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'exportChoice', args: [first.account.address] }))
		expect(await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'forkChoiceExported', args: [first.account.address] })).toBe(true)
		expect(await position(1n)).toMatchObject({ rep: REP, commitment: LOT })
	})

	test('a late unchosen winner cannot revive migrated principal', async () => {
		await activate()
		const timestamp = (await caller.getBlock()).timestamp
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setFork', args: [timestamp] }))
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'releaseForkBacking' }))
		await getAnvilWindowEthereum().advanceTime(8n * 7n * 86_400n + 1n)
		await materialize(2n)
		await expect(second.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'withdrawPrincipal', args: [REP, second.account.address] })).rejects.toThrow('Capital universe inactive')
		expect(await caller.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [capital] })).toBe(0n)
	})
	const liquidationStarted = (id: bigint) => caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'liquidationStarted', args: [id] })
	const auctionPositionId = async () => (await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'unclaimedAuctionPosition' })).positionId

	test('winning lots and a distressed bidder start vesting together when the pool becomes short', async () => {
		// The imported position holds 1 ETH of commitment per REP lot: unhealthy above price 1, the lots above 2.
		await importChoice(first.account.address, active(REP, 2n * LOT))
		await activate()
		const existing = (await owner(first.account.address)).positionId
		await setPrice((3n * ATTO_ETH_PER_ETH) / 2n)
		const existingStart = await liquidationStarted(existing)
		expect(existingStart).not.toBe(0n)
		expect(await liquidationStarted(await auctionPositionId())).toBe(0n)
		await getAnvilWindowEthereum().advanceTime(3601n)
		await setPrice(3n * ATTO_ETH_PER_ETH)
		const auctionPositionStart = await liquidationStarted(await auctionPositionId())
		expect(auctionPositionStart).toBeGreaterThan(existingStart)
		expect(await readOwnerCollateral(caller, capital, first.account.address)).toMatchObject({ principal: REP, commitment: 2n * LOT })
		await materialize(1n)
		const separate = await isolated(1n)
		expect(await position(separate)).toMatchObject({ rep: 2n * REP, commitment: 2n * LOT })
		expect(await position(existing)).toMatchObject({ rep: REP, commitment: 2n * LOT })
		expect(await liquidationStarted(existing)).toBe(auctionPositionStart)
		expect(await liquidationStarted(separate)).toBe(auctionPositionStart)
		expect(await unclaimed(first.account.address)).toBe(1n)
		expect(await bidPosition(1n)).toMatchObject({ liquidationStarted: auctionPositionStart, claimed: false })
		expect(await bidPosition(2n)).toMatchObject({ liquidationStarted: auctionPositionStart, claimed: false })
		expect(await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'totals' })).toMatchObject({ rep: 4n * REP, commitment: 5n * LOT })
	})

	const liquidationElapsed = async (id: bigint) => (await liquidationProgress(caller, index, id)).elapsed
	test('an isolated bidder can fund the primary before retrying without combining two open auctions', async () => {
		await importChoice(second.account.address, active(REP, LOT))
		await activate(0n)
		const primary = (await owner(second.account.address)).positionId
		const retry = () => writeContractAndWait(second, () => second.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'claimRepairAuctionBids', args: [[2n]] }))
		await setPrice(4n * ATTO_ETH_PER_ETH)
		await materialize(2n)
		const separate = await isolated(2n)
		expect(separate).not.toBe(0n)
		await retry()
		expect(await isolated(2n)).toBe(separate)
		const add = async () => {
			await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [second.account.address, REP] }))
			await writeContractAndWait(second, () => second.writeContract({ abi: tokenArtifact.abi, address: token, functionName: 'approve', args: [capital, REP] }))
			await writeContractAndWait(second, () => second.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'deposit', args: [REP] }))
		}
		await add()
		expect(await liquidationStarted(primary)).toBe(0n)
		await retry()
		expect(await isolated(2n)).toBe(separate)
		expect(await unclaimed(second.account.address)).toBe(1n)
		await add()
		await retry()
		expect(await isolated(2n)).toBe(0n)
		expect(await unclaimed(second.account.address)).toBe(0n)
		expect(await position(primary)).toMatchObject({ rep: 4n * REP, commitment: 2n * LOT })
	})

	test('only the bidder can restore an isolated minimum lot using existing surplus', async () => {
		await importChoice(second.account.address, active(3n * REP, LOT))
		await activate(0n)
		const existing = (await owner(second.account.address)).positionId
		await setPrice(4n * ATTO_ETH_PER_ETH)
		await strangerClaim(2n)
		const separate = await isolated(2n)
		expect(separate).not.toBe(0n)
		await strangerClaim(2n)
		expect(await isolated(2n)).toBe(separate)
		expect(await position(existing)).toMatchObject({ commitment: LOT, rep: 3n * REP })
		await writeContractAndWait(second, () => second.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'claimRepairAuctionBids', args: [[2n]] }))
		expect(await isolated(2n)).toBe(0n)
		expect(await unclaimed(second.account.address)).toBe(0n)
		expect(await position(existing)).toMatchObject({ commitment: 2n * LOT, rep: 4n * REP })
		expect(await liquidationStarted(existing)).toBe(0n)
	})

	const isolated = (bidId: bigint) => caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'isolatedBidPosition', args: [bidId] })
	const fundKeeper = async (amount: bigint) => {
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [caller.account.address, amount] }))
		await writeContractAndWait(caller, () => caller.writeContract({ abi: tokenArtifact.abi, address: token, functionName: 'approve', args: [capital, amount] }))
		await writeContractAndWait(caller, () => caller.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'deposit', args: [amount] }))
	}
	const takeoverReward = async (hash: Hash) => {
		const receipt = await caller.getTransactionReceipt({ hash })
		const log = receipt.logs.find(entry => entry.topics[0] === keccak256('CommitmentTakenOver(uint96,uint96,uint256,uint256)'))
		if (log === undefined) throw new Error('Takeover event missing')
		const event = decodeEventLog({ abi: capitalArtifact.abi, topics: log.topics, data: log.data })
		if (event.eventName !== 'CommitmentTakenOver') throw new Error('Unexpected takeover event')
		return event.args.takeoverRewardAttoRep
	}

	test('a third-party claim of long-distressed lots cannot expose the healthy receiver (#1810)', async () => {
		// The imported position stays healthy up to price 6, the lots up to 2, and the merged position up to 10/3.
		await importChoice(first.account.address, active(3n * REP, LOT))
		// Demand equals all commitment, so no spare lets a takeover remove unbacked commitment instead.
		await activate(4n * LOT)
		const existing = (await owner(first.account.address)).positionId
		// At 5.5 a takeover moves at least the one-lot minimum commitment.
		const PRICE = (11n * ATTO_ETH_PER_ETH) / 2n
		await setPrice(PRICE)
		expect(await liquidationStarted(await auctionPositionId())).not.toBe(0n)
		expect(await liquidationStarted(existing)).toBe(0n)
		await getAnvilWindowEthereum().advanceTime(7201n)
		await setPrice(PRICE)
		// The lots' own auction is fully vested.
		expect(await liquidationElapsed(await auctionPositionId())).toBeGreaterThanOrEqual(7200n)
		// `caller` is not the bidder: anyone can claim a winning bid that is in liquidation.
		await strangerClaim(1n)
		const id = await isolated(1n)
		expect(await position(existing)).toMatchObject({ rep: 3n * REP, commitment: LOT })
		expect(await liquidationStarted(existing)).toBe(0n)
		expect(await liquidationElapsed(id)).toBeGreaterThanOrEqual(7200n)
		// The owner is healthy, but the isolated lots still have their own liquidation.
		await strangerClaim(1n)
		expect(await isolated(1n)).toBe(id)
		expect(await unclaimed(first.account.address)).toBe(1n)
		expect(await position(existing)).toMatchObject({ rep: 3n * REP, commitment: LOT })
		expect(await position(id)).toMatchObject({ rep: 2n * REP, commitment: 2n * LOT })
		await fundKeeper(10n * REP)
		const hash = await writeContractAndWait(caller, async () => caller.sendTransaction(await takeoverRequest(caller, capital, id, 2n * LOT, 0n, 10n * REP)))
		expect(await takeoverReward(hash)).toBe(2n * REP)
		await materialize(1n)
		expect(await isolated(1n)).toBe(0n)
		expect(await unclaimed(first.account.address)).toBe(0n)
		expect(await position(existing)).toMatchObject({ rep: 3n * REP, commitment: LOT })
	})

	test('recovery clears both earlier and later isolated bids', async () => {
		// A third winning bid lets the same bidder claim twice.
		await writeContractAndWait(caller, () => caller.writeContract({ abi: adapterArtifact.abi, address: adapter, functionName: 'setBid', args: [3n, first.account.address, 1n] }))
		await importChoice(first.account.address, active(3n * REP, LOT))
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [capital, 4n * REP] }))
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'installRepairAuction', args: [adapter, 4n, REP, LOT] }))
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'finishImport', args: [5n * LOT] }))
		const existing = (await owner(first.account.address)).positionId
		await setPrice(4n * ATTO_ETH_PER_ETH)
		await getAnvilWindowEthereum().advanceTime(3601n)
		await setPrice(4n * ATTO_ETH_PER_ETH)
		await materialize(1n)
		await getAnvilWindowEthereum().advanceTime(1800n)
		await setPrice(ATTO_ETH_PER_ETH)
		await materialize(3n)
		expect(await position(existing)).toMatchObject({ rep: 4n * REP, commitment: 2n * LOT })
		expect(await liquidationStarted(await isolated(1n))).toBe(0n)
		expect(await isolated(3n)).toBe(0n)
		expect(await unclaimed(first.account.address)).toBe(1n)
	})

	test('#1999 neither expiry nor fresh evidence permits merging into an open liquidation', async () => {
		// The same bidder's losing bid lets one batch cover both.
		await writeContractAndWait(caller, () => caller.writeContract({ abi: adapterArtifact.abi, address: adapter, functionName: 'setBid', args: [3n, first.account.address, 0n] }))
		await importChoice(first.account.address, active(REP, 2n * LOT))
		await activate(5n * LOT)
		const existing = (await owner(first.account.address)).positionId
		const before = await position(existing)
		const price = (5n * ATTO_ETH_PER_ETH) / 4n
		await setPrice(price, 60n)
		const start = await liquidationStarted(existing)
		expect(start).not.toBe(0n)
		await getAnvilWindowEthereum().advanceTime(61n)
		// The healthy lots wait in their own position instead of reverting the claim (#2087).
		await materialize(1n)
		const separate = await isolated(1n)
		expect(separate).not.toBe(0n)
		expect(await liquidationStarted(separate)).toBe(0n)
		expect(await liquidationStarted(existing)).toBe(start)
		expect(await position(existing)).toMatchObject({ rep: before.rep, commitment: before.commitment })
		expect(await unclaimed(first.account.address)).toBe(2n)
		await setPrice(price)
		// A repeat claim leaves the separate position waiting without reverting the other claim in the batch.
		await claimAs(first, [1n, 3n])
		expect(await isolated(1n)).toBe(separate)
		expect(await liquidationStarted(existing)).toBe(start)
		expect(await position(existing)).toMatchObject({ rep: before.rep, commitment: before.commitment })
		expect(await unclaimed(first.account.address)).toBe(1n)
	})

	test('#1999 a fork still permits a stale bidder to claim and export after reporting closes', async () => {
		await importChoice(first.account.address, active(REP, 2n * LOT))
		await activate(5n * LOT)
		await setPrice((5n * ATTO_ETH_PER_ETH) / 4n, 60n)
		await getAnvilWindowEthereum().advanceTime(61n)
		const forkTime = (await caller.getBlock()).timestamp
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setFork', args: [forkTime] }))
		// The lots are fully backed although the bidder's position is short, so only the bidder can claim them, which merges both.
		await expect(strangerClaim(1n)).rejects.toThrow('Only the bidder can claim fully backed lots')
		await materialize(1n)
		expect(await isolated(1n)).toBe(0n)
		expect(await unclaimed(first.account.address)).toBe(0n)
		const { result } = await caller.simulateContract({ abi: capitalArtifact.abi, address: capital, functionName: 'exportChoice', args: [first.account.address], account: harness })
		expect(result.choice).toMatchObject({ rep: 3n * REP, commitment: 4n * LOT })
	})

	test('healthy lots cannot rescue an auction after renewal (#1812)', async () => {
		// The imported position is healthy up to price 1, the lots up to 2 and the merged position up to 1.5.
		await importChoice(first.account.address, active(REP, 2n * LOT))
		await activate(5n * LOT)
		const existing = (await owner(first.account.address)).positionId
		await setPrice((5n * ATTO_ETH_PER_ETH) / 4n)
		expect(await liquidationStarted(existing)).not.toBe(0n)
		await getAnvilWindowEthereum().advanceTime(7200n)
		await setPrice((5n * ATTO_ETH_PER_ETH) / 4n)
		const before = await position(existing)
		await materialize(1n)
		expect(await isolated(1n)).not.toBe(0n)
		expect(await position(existing)).toMatchObject({ rep: before.rep, commitment: before.commitment })
		await getAnvilWindowEthereum().advanceTime(86_400n)
		await setPrice((7n * ATTO_ETH_PER_ETH) / 4n)
		expect(await liquidationElapsed(existing)).toBeGreaterThanOrEqual(93_600n)
	})

	test('distressed lots remain takeable independently of a well-backed bidder', async () => {
		await importChoice(first.account.address, active(10n * REP, LOT))
		await activate()
		const existing = (await owner(first.account.address)).positionId
		await setPrice(3n * ATTO_ETH_PER_ETH)
		expect(await liquidationStarted(await auctionPositionId())).not.toBe(0n)
		await strangerClaim(1n)
		expect(await liquidationStarted(await isolated(1n))).not.toBe(0n)
		expect(await liquidationStarted(existing)).toBe(0n)
		await expect(caller.sendTransaction(await takeoverRequest(caller, capital, existing, LOT, 0n, 0n))).rejects.toThrow('Adverse observation missing')
	})

	test('isolating lots from a position under liquidation preserves its clock and the penalty already paid', async () => {
		// The imported position becomes unhealthy above price 6, the lots above 2.
		await importChoice(first.account.address, active(6n * REP, 2n * LOT))
		await activate(5n * LOT)
		const existing = (await owner(first.account.address)).positionId
		await setPrice(3n * ATTO_ETH_PER_ETH)
		const auctionPositionStart = await liquidationStarted(await auctionPositionId())
		expect(auctionPositionStart).not.toBe(0n)
		await getAnvilWindowEthereum().advanceTime(600n)
		await setPrice(11n * ATTO_ETH_PER_ETH)
		expect(await liquidationStarted(existing)).toBeGreaterThan(auctionPositionStart)
		await getAnvilWindowEthereum().advanceTime(7201n)
		await setPrice(11n * ATTO_ETH_PER_ETH)
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [caller.account.address, 10n * REP] }))
		await writeContractAndWait(caller, () => caller.writeContract({ abi: tokenArtifact.abi, address: token, functionName: 'approve', args: [capital, 10n * REP] }))
		await writeContractAndWait(caller, () => caller.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'deposit', args: [10n * REP] }))
		await writeContractAndWait(caller, async () => caller.sendTransaction(await takeoverRequest(caller, capital, existing, LOT, 0n, 10n * REP)))
		const paid = (await liquidationProgress(caller, index, existing)).paidAttoRep
		expect(paid).toBeGreaterThan(0n)
		expect((await position(existing)).commitment).toBe(LOT)
		const existingStart = await liquidationStarted(existing)
		await materialize(1n)
		expect(await liquidationStarted(existing)).toBe(existingStart)
		// Without carrying the payment, the same clock would reopen the whole penalty on REP that already paid it.
		expect((await liquidationProgress(caller, index, existing)).paidAttoRep).toBe(paid)
	})

	test.each([
		{ name: 'nobody claims', claimed: false, separatedFirst: false },
		{ name: 'a stranger claims after the fork', claimed: true, separatedFirst: false },
		{ name: 'a stranger claims separated lots after the fork', claimed: true, separatedFirst: true },
	])('a frozen owner keeps its vesting fees when $name (#2256)', async ({ claimed, separatedFirst }) => {
		await importChoice(first.account.address, active(4n * REP, 2n * LOT))
		await importChoice(caller.account.address, active(20n * REP, 2n * LOT))
		await activate(5n * LOT)
		await setPrice((7n * ATTO_ETH_PER_ETH) / 2n)
		if (separatedFirst) await strangerClaim(1n)
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'fundFees', value: 1_000_000n }))
		const forkTime = (await caller.getBlock()).timestamp
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setFork', args: [forkTime] }))
		if (claimed) await strangerClaim(1n)
		await getAnvilWindowEthereum().advanceTime(2n * 86_400n)
		const before = await collateralBalance(caller, harness, first.account.address)
		await writeContractAndWait(first, () => first.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'claimEarnings', args: [first.account.address] }))
		expect((await collateralBalance(caller, harness, first.account.address)) - before).toBeGreaterThan(499_000n)
	})

	test('a claim after a fork ends a funded remainder auction as it ends an unfunded one (#2092)', async () => {
		// The imported position becomes unhealthy above price 6, the lots above 2.
		await importChoice(first.account.address, active(6n * REP, 2n * LOT))
		await activate(5n * LOT)
		const existing = (await owner(first.account.address)).positionId
		await setPrice(11n * ATTO_ETH_PER_ETH)
		await getAnvilWindowEthereum().advanceTime(1800n)
		await fundKeeper(10n * REP)
		// A funded partial fill pins the remainder's auction.
		const takeover = await writeContractAndWait(caller, async () => caller.sendTransaction(await takeoverRequest(caller, capital, existing, LOT, 0n, 10n * REP)))
		expect(await takeoverReward(takeover)).toBeGreaterThan(0n)
		expect((await position(existing)).commitment).toBe(LOT)
		expect(await liquidationStarted(existing)).not.toBe(0n)
		const forkTime = (await caller.getBlock()).timestamp
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setFork', args: [forkTime] }))
		await materialize(1n)
		expect(await isolated(1n)).toBe(0n)
		expect((await position(existing)).commitment).toBe(3n * LOT)
		expect(await liquidationStarted(existing)).toBe(0n)
		expect((await liquidationProgress(caller, index, existing)).paidAttoRep).toBe(0n)
	})

	test('a partial deposit cannot reset a paid auction, but fully backing the remainder resolves it', async () => {
		// The imported position becomes unhealthy above price 6, the lots above 2.
		await importChoice(first.account.address, active(6n * REP, 2n * LOT))
		await activate(5n * LOT)
		const existing = (await owner(first.account.address)).positionId
		await setPrice(3n * ATTO_ETH_PER_ETH)
		await getAnvilWindowEthereum().advanceTime(600n)
		// The position must still need repair after the first lot moves.
		await setPrice(11n * ATTO_ETH_PER_ETH)
		await getAnvilWindowEthereum().advanceTime(1800n)
		await fundKeeper(10n * REP)
		const takeover = await writeContractAndWait(caller, async () => caller.sendTransaction(await takeoverRequest(caller, capital, existing, LOT, 0n, 10n * REP)))
		// The paid penalty stays recorded against this report's observation.
		expect(await takeoverReward(takeover)).toBeGreaterThan(0n)
		const paid = await takeoverReward(takeover)
		expect(await liquidationStarted(existing)).toBeGreaterThan(0n)
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [first.account.address, 4n * REP] }))
		await writeContractAndWait(first, () => first.writeContract({ abi: tokenArtifact.abi, address: token, functionName: 'approve', args: [capital, 4n * REP] }))
		await writeContractAndWait(first, () => first.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'deposit', args: [1n] }))
		await materialize(1n)
		expect((await liquidationProgress(caller, index, existing)).paidAttoRep).toBe(paid)
		const receiver = (await owner(caller.account.address)).positionId
		const before = await position(receiver)
		await writeContractAndWait(first, () => first.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'deposit', args: [4n * REP - 1n] }))
		expect(await liquidationStarted(existing)).toBe(0n)
		expect(await position(receiver)).toEqual(before)
	})

	test('lots merged into a queued reduction keep the owner’s requested reduction', async () => {
		await importChoice(first.account.address, { rep: 4n * REP, commitment: 2n * LOT, targetCommitment: LOT, reductionOrder: 1n })
		await activate(0n)
		const existing = (await owner(first.account.address)).positionId
		const preview = (id: bigint) => caller.readContract({ abi: indexArtifact.abi, address: index, functionName: 'previewReduction', args: [id, ATTO_ETH_PER_ETH, 0n] })
		expect((await preview(existing)).commitmentReduction).toBe(LOT)
		await materialize(1n)
		const merged = await position(existing)
		expect(merged).toMatchObject({ rep: 6n * REP, commitment: 4n * LOT, targetCommitment: 3n * LOT })
		expect(merged.queued).toBe(true)
		expect((await preview(existing)).commitmentReduction).toBe(LOT)
		await writeContractAndWait(first, () => first.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'tryExecuteReduction', args: [existing] }))
		// Executing the request removes only the requested reduction; the winning lots stay committed.
		expect(await position(existing)).toMatchObject({ rep: 6n * REP, commitment: 3n * LOT, queued: false })
	})

	describe('#2027 free REP backs claimed lots', () => {
		const deposit = async (client: WriteClient, amount: bigint) => {
			await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [client.account.address, amount] }))
			await writeContractAndWait(client, () => client.writeContract({ abi: tokenArtifact.abi, address: token, functionName: 'approve', args: [capital, amount] }))
			await writeContractAndWait(client, () => client.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'deposit', args: [amount] }))
		}
		const withdraw = (amount: bigint) => writeContractAndWait(second, () => second.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'withdrawPrincipal', args: [amount, second.account.address] }))
		const custody = () => caller.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [capital] })
		const totals = () => caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'totals' })
		const freeTotal = () => caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'totalFreeAttoRep' })

		const ownerEvents = async (hash: Hash) =>
			(await caller.getTransactionReceipt({ hash })).logs
				.filter(log => log.address.toLowerCase() === capital.toLowerCase())
				.map(log => decodeEventLog({ abi: capitalArtifact.abi, topics: log.topics, data: log.data }))
				.filter(event => event.eventName === 'FreePrincipalPledged' || event.eventName === 'CommitmentAuthorized')
				.map(({ eventName, args }) => ({ eventName, args }))

		test('a later claim cannot pledge idle REP to rescue already distressed lots', async () => {
			await activate()
			await deposit(second, 10n * REP)
			expect(await freeTotal()).toBe(10n * REP)
			await setPrice(3n * ATTO_ETH_PER_ETH)
			await getAnvilWindowEthereum().advanceTime(3601n)
			await setPrice(3n * ATTO_ETH_PER_ETH)
			const hash = await strangerClaim(2n)
			const { positionId, freeAttoRep } = await owner(second.account.address)
			expect(await ownerEvents(hash)).toEqual([])
			expect(freeAttoRep).toBe(10n * REP)
			expect(await freeTotal()).toBe(10n * REP)
			expect(await position(positionId)).toMatchObject({ rep: REP, commitment: LOT })
			expect(await liquidationStarted(positionId)).not.toBe(0n)
			expect(await totals()).toMatchObject({ rep: 3n * REP, commitment: 3n * LOT })
			expect(await custody()).toBe(13n * REP)
		})

		test('the pledged surplus stays withdrawable down to the owner’s health target', async () => {
			await activate()
			await deposit(second, 10n * REP)
			await materialize(2n)
			await writeContractAndWait(second, () => second.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'setHealthTarget', args: [20_000n] }))
			// One lot at price 1 and a doubled health target needs exactly its own REP.
			await expect(withdraw(10n * REP + 1n)).rejects.toThrow('Owner collateral too low')
			await withdraw(10n * REP)
			expect(await position((await owner(second.account.address)).positionId)).toMatchObject({ rep: REP, commitment: LOT })
			expect(await custody()).toBe(3n * REP)
		})

		test('a claim at a stale price pledges the REP, and the surplus waits for a fresh price', async () => {
			await activate()
			await deposit(second, 10n * REP)
			await setPrice(ATTO_ETH_PER_ETH, 60n)
			await getAnvilWindowEthereum().advanceTime(61n)
			expect(await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'isPriceValid' })).toBe(false)
			await materialize(2n)
			const { positionId, freeAttoRep } = await owner(second.account.address)
			expect(freeAttoRep).toBe(0n)
			expect(await position(positionId)).toMatchObject({ rep: 11n * REP, commitment: LOT })
			await expect(withdraw(1n)).rejects.toThrow('Capital price stale')
			await setPrice(ATTO_ETH_PER_ETH)
			await withdraw(10n * REP)
			expect(await position(positionId)).toMatchObject({ rep: REP, commitment: LOT })
			expect(await custody()).toBe(3n * REP)
		})

		test('REP released by a completed reduction backs lots claimed later', async () => {
			await writeContractAndWait(caller, () => caller.writeContract({ abi: adapterArtifact.abi, address: adapter, functionName: 'setBid', args: [3n, second.account.address, 1n] }))
			await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [capital, 4n * REP] }))
			await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'installRepairAuction', args: [adapter, 4n, REP, LOT] }))
			await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'finishImport', args: [0n] }))
			await materialize(2n)
			await setCommitment(second, 0n)
			await materialize(3n)
			const account = await owner(second.account.address)
			expect(account.freeAttoRep).toBe(0n)
			expect(await position(account.positionId)).toMatchObject({ rep: 2n * REP, commitment: LOT })
			expect(await freeTotal()).toBe(0n)
			expect(await totals()).toMatchObject({ rep: 4n * REP, commitment: 3n * LOT })
			expect(await custody()).toBe(4n * REP)
		})

		test('REP that cannot fully rescue distressed lots stays free instead of funding a takeover', async () => {
			await activate()
			const free = REP / 10n
			await deposit(second, free)
			await setPrice(3n * ATTO_ETH_PER_ETH)
			expect(await ownerEvents(await strangerClaim(2n))).toEqual([])
			const account = await owner(second.account.address)
			expect(account.freeAttoRep).toBe(free)
			expect(await position(account.positionId)).toMatchObject({ rep: REP, commitment: LOT })
			await withdraw(free)
			expect(await custody()).toBe(3n * REP)
		})

		test('a claim before the fork exports the pledged REP, while a claim after it leaves free REP in the source', async () => {
			await activate()
			for (const client of [first, second]) await deposit(client, 5n * REP)
			await materialize(1n)
			const timestamp = (await caller.getBlock()).timestamp
			await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setFork', args: [timestamp] }))
			await materialize(2n)
			const choice = async (holder: Address) => (await caller.simulateContract({ abi: capitalArtifact.abi, address: capital, functionName: 'exportChoice', args: [holder], account: harness })).result.choice
			expect(await choice(first.account.address)).toMatchObject({ rep: 7n * REP, commitment: 2n * LOT })
			expect(await choice(second.account.address)).toMatchObject({ rep: REP, commitment: LOT })
			expect((await owner(second.account.address)).freeAttoRep).toBe(5n * REP)
			await withdraw(5n * REP)
		})
	})

	describe('#2162 a stranger’s claim cannot lock the bidder’s free REP', () => {
		const REFUSAL = 'Only the bidder can claim fully backed lots'
		const FREE = 10n * REP
		const deposit = async (client: WriteClient, amount: bigint) => {
			await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [client.account.address, amount] }))
			await writeContractAndWait(client, () => client.writeContract({ abi: tokenArtifact.abi, address: token, functionName: 'approve', args: [capital, amount] }))
			await writeContractAndWait(client, () => client.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'deposit', args: [amount] }))
		}
		const withdraw = (client: WriteClient, amount: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'withdrawPrincipal', args: [amount, client.account.address] }))
		const freeRep = async (client: WriteClient) => (await owner(client.account.address)).freeAttoRep
		const wallet = (client: WriteClient) => caller.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [client.account.address] })
		const fork = async () => {
			const timestamp = (await caller.getBlock()).timestamp
			return writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setFork', args: [timestamp] }))
		}
		/** Bids 1 and 3 belong to `first`, bid 2 to `second`. */
		const activateWithTwoBids = async () => {
			await writeContractAndWait(caller, () => caller.writeContract({ abi: adapterArtifact.abi, address: adapter, functionName: 'setBid', args: [3n, first.account.address, 1n] }))
			await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [capital, 4n * REP] }))
			await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'installRepairAuction', args: [adapter, 4n, REP, LOT] }))
			await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'finishImport', args: [4n * LOT] }))
		}

		test.each([false, true])('one by one or in a batch, healthy bids are refused and all free REP stays withdrawable (expired price=%s)', async expired => {
			await activateWithTwoBids()
			await deposit(first, FREE)
			if (expired) {
				await setPrice(ATTO_ETH_PER_ETH, 60n)
				await getAnvilWindowEthereum().advanceTime(61n)
			}
			await expect(strangerClaim(1n)).rejects.toThrow(REFUSAL)
			await expect(strangerClaim(3n)).rejects.toThrow(REFUSAL)
			await expect(claimAs(caller, [1n, 3n])).rejects.toThrow(REFUSAL)
			// Another winner is a stranger to these bids too, and its own bid in the batch does not carry them.
			await expect(claimAs(second, [2n, 1n])).rejects.toThrow(REFUSAL)
			expect(await freeRep(first)).toBe(FREE)
			expect(await unclaimed(first.account.address)).toBe(2n)
			await withdraw(first, FREE)
			expect(await wallet(first)).toBe(FREE)
			// The bidder can still claim both bids itself.
			await claimAs(first, [1n, 3n])
			expect(await unclaimed(first.account.address)).toBe(0n)
			expect(await position((await owner(first.account.address)).positionId)).toMatchObject({ rep: 3n * REP, commitment: 3n * LOT })
		})

		test('a claim just before a fork leaves the REP withdrawable in the forked universe', async () => {
			await activateWithTwoBids()
			await deposit(first, FREE)
			await expect(strangerClaim(1n)).rejects.toThrow(REFUSAL)
			await fork()
			await expect(strangerClaim(3n)).rejects.toThrow(REFUSAL)
			await withdraw(first, FREE)
			expect(await wallet(first)).toBe(FREE)
			await claimAs(first, [1n, 3n])
			const { result } = await caller.simulateContract({ abi: capitalArtifact.abi, address: capital, functionName: 'exportChoice', args: [first.account.address], account: harness })
			expect(result[0]).toMatchObject({ rep: 3n * REP, commitment: 3n * LOT })
		})

		test('an operation attached to a price report claims as its sponsor', async () => {
			await activateWithTwoBids()
			await deposit(first, FREE)
			const operation = (id: bigint) => encodeFunctionData({ abi: capitalArtifact.abi, functionName: 'claimRepairAuctionBids', args: [[id]] })
			// The harness is the canonical price feed.
			const execute = (sponsor: Address) => caller.simulateContract({ abi: capitalArtifact.abi, address: capital, functionName: 'executeReportOperation', args: [sponsor, operation(1n)], account: harness })
			await expect(execute(second.account.address)).rejects.toThrow(REFUSAL)
			await execute(first.account.address)
		})

		test('a queued full exit stays a full exit', async () => {
			await importChoice(second.account.address, active(2n * REP, LOT))
			await activate(4n * LOT)
			const { positionId } = await owner(second.account.address)
			await setCommitment(second, 0n)
			const queued = await position(positionId)
			expect(queued.queued).toBe(true)
			await expect(strangerClaim(2n)).rejects.toThrow(REFUSAL)
			expect(await position(positionId)).toEqual(queued)
			expect(queued.targetCommitment).toBe(0n)
		})

		test('lots in liquidation can still be claimed for a keeper, one by one, without touching free REP', async () => {
			await activateWithTwoBids()
			await deposit(first, FREE)
			// The lots alone cover their commitment up to price 2.
			await setPrice(6n * ATTO_ETH_PER_ETH)
			await strangerClaim(3n)
			await strangerClaim(1n)
			expect(await freeRep(first)).toBe(FREE)
			const separate = await isolated(1n)
			expect(separate).not.toBe(0n)
			// After recovery only the bidder can join the separate lots, which would pledge the free REP.
			await setPrice(ATTO_ETH_PER_ETH)
			await expect(strangerClaim(1n)).rejects.toThrow(REFUSAL)
			expect(await isolated(1n)).toBe(separate)
			await fork()
			await withdraw(first, FREE)
			expect(await wallet(first)).toBe(FREE)
		})

		test.each([false, true])('lots short of full backing before any liquidation can be claimed by a stranger without touching free REP (existing position=%s)', async existingPosition => {
			if (existingPosition) await importChoice(first.account.address, active(3n * REP, LOT))
			await activate(4n * LOT)
			const { positionId } = await owner(first.account.address)
			await deposit(second, FREE)
			// The lots cover their commitment up to price 2: the conservative price is above that, the liquidation price below.
			await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setPriceError', args: [100_000n] }))
			await setPrice(2n * ATTO_ETH_PER_ETH)
			expect(await liquidationStarted(await auctionPositionId())).toBe(0n)
			await strangerClaim(1n)
			await strangerClaim(2n)
			expect(await liquidationStarted((await owner(second.account.address)).positionId)).toBe(0n)
			expect(await freeRep(second)).toBe(FREE)
			// Lots never join a position the bidder already had.
			expect(await owner(first.account.address)).toMatchObject(existingPosition ? { positionId } : { freeAttoRep: 0n })
			expect((await isolated(1n)) !== 0n).toBe(existingPosition)
			await withdraw(second, REP)
			expect(await wallet(second)).toBe(REP)
			// After recovery the bidder protects the joined lots by setting its commitment again; its repeat claim changes nothing.
			await setPrice(ATTO_ETH_PER_ETH)
			await claimAs(second, [2n])
			expect(await freeRep(second)).toBe(FREE - REP)
			await setCommitment(second, LOT)
			expect(await freeRep(second)).toBe(0n)
		})

		test('#2027 stays fixed: the bidder’s own claim protects its lots with the free REP', async () => {
			await activateWithTwoBids()
			await deposit(first, FREE)
			await expect(strangerClaim(3n)).rejects.toThrow(REFUSAL)
			await claimAs(first, [1n, 3n])
			expect(await freeRep(first)).toBe(0n)
			const { positionId } = await owner(first.account.address)
			// Three lots alone would be in liquidation at this price; with the free REP they are not.
			await setPrice(3n * ATTO_ETH_PER_ETH)
			await fundKeeper(10n * REP)
			await getAnvilWindowEthereum().advanceTime(7200n)
			await expect(caller.sendTransaction(await takeoverRequest(caller, capital, positionId, LOT, 0n, 10n * REP))).rejects.toThrow()
			expect(await liquidationStarted(positionId)).toBe(0n)
			expect(await position(positionId)).toMatchObject({ rep: 13n * REP, commitment: 3n * LOT })
		})
	})

	test('a bidder with unclaimed bids cannot choose a fork branch until each one is claimed', async () => {
		await activate()
		const timestamp = (await caller.getBlock()).timestamp
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setFork', args: [timestamp] }))
		await expect(writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'exportChoice', args: [first.account.address] }))).rejects.toThrow('Claim repair auction bids before choosing')
		// Claims work on the frozen ledger, and then the choice exports the claimed lots.
		await materialize(1n)
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'exportChoice', args: [first.account.address] }))
		const account = await owner(first.account.address)
		expect(await position(account.positionId)).toMatchObject({ rep: 2n * REP, commitment: 2n * LOT })
		expect(await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'forkChoiceExported', args: [first.account.address] })).toBe(true)
	})

	test('a bid that won nothing is claimed without a position and stops blocking fork choices', async () => {
		await writeContractAndWait(caller, () => caller.writeContract({ abi: adapterArtifact.abi, address: adapter, functionName: 'setBid', args: [3n, caller.account.address, 0n] }))
		await activate()
		expect(await unclaimed(caller.account.address)).toBe(1n)
		await materialize(3n)
		expect(await unclaimed(caller.account.address)).toBe(0n)
		expect((await owner(caller.account.address)).positionId).toBe(0n)
		expect(await bidPosition(3n)).toMatchObject({ bidder: caller.account.address, claimed: true, principal: 0n })
		// A repeated claim changes nothing.
		await materialize(3n)
		expect(await unclaimed(caller.account.address)).toBe(0n)
		await expect(caller.simulateContract({ abi: capitalArtifact.abi, address: capital, functionName: 'claimRepairAuctionBids', args: [[99n]] })).rejects.toThrow('Auction bid does not exist')
	})

	test('one bidder may place many bids, claimed in any batches at a cost that does not grow with them', async () => {
		const many = 20n
		for (let id = 100n; id < 100n + many; id++) await writeContractAndWait(caller, () => caller.writeContract({ abi: adapterArtifact.abi, address: adapter, functionName: 'setBid', args: [id, caller.account.address, 1n] }))
		const lots = 3n + many
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [capital, lots * REP] }))
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'installRepairAuction', args: [adapter, lots, REP, LOT] }))
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'finishImport', args: [lots * LOT] }))
		expect(await unclaimed(caller.account.address)).toBe(many)
		const gasOf = async (ids: bigint[]) => (await caller.getTransactionReceipt({ hash: await writeContractAndWait(caller, () => caller.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'claimRepairAuctionBids', args: [ids] })) })).gasUsed
		// The first claim creates the bidder's position; every later claim merges one bid into it.
		await gasOf([100n])
		const secondClaim = await gasOf([101n])
		await gasOf(Array.from({ length: 17 }, (_, index) => 102n + BigInt(index)))
		expect(await unclaimed(caller.account.address)).toBe(1n)
		const lastClaim = await gasOf([119n])
		// No path loops over the bidder's bids, so the last claim costs no more than an early one.
		expect(lastClaim).toBeLessThan(secondClaim + 30_000n)
		expect(await unclaimed(caller.account.address)).toBe(0n)
		const account = await owner(caller.account.address)
		expect(await position(account.positionId)).toMatchObject({ rep: many * REP, commitment: many * LOT })
	})
})
