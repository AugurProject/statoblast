import { readRepairAuctionPositions, readOwnerCollateral } from '../../testSupport/capitalLens'
import { collateralBalance } from './burnEvidence'
import { beforeAll, describe, expect, test } from 'bun:test'
import { encodeDeployData, type Address } from '@zoltar/core-shared/evm/ethereum'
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
	const materialize = (id: bigint) => writeContractAndWait(caller, () => caller.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'claimRepairAuctionBids', args: [[id]] }))
	const setPrice = async (price: bigint, seconds = 100_000n) => {
		const now = (await caller.getBlock()).timestamp
		return writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setPrice', args: [price, Number(now + seconds)] }))
	}
	type Choice = { rep: bigint; commitment: bigint; batch: bigint; targetCommitment: bigint; reductionOrder: bigint }
	/** Import a branch choice for `holder` during the import phase, with its custody. */
	const importChoice = async (holder: Address, choice: Choice, target = 10_000n) => {
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [capital, choice.rep] }))
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importChoice', args: [holder, choice, target] }))
	}
	const active = (rep: bigint, commitment: bigint): Choice => ({ rep, commitment, batch: 0n, targetCommitment: 0n, reductionOrder: 0n })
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
		expect([...(await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'totals' }))]).toEqual([3n * REP, 3n * LOT, 3n * LOT])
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
		expect([...(await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'totals' }))]).toEqual([3n * REP, 3n * LOT, 3n * LOT])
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

	const setCommitment = (client: WriteClient, commitment: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'setCommitment', args: [commitment] }))

	test('a minimum winner leaves after an adverse price when no demand relies on it', async () => {
		await activate(0n)
		await setPrice(3n * ATTO_ETH_PER_ETH)
		const callerBefore = await owner(caller.account.address)
		await materialize(2n)
		await setCommitment(second, 0n)
		const secondOwner = await owner(second.account.address)
		expect(await position(secondOwner.positionId)).toMatchObject({ commitment: 0n, rep: 0n, releasedRep: REP })
		expect(secondOwner.freeAttoRep).toBe(0n)
		expect(await owner(caller.account.address)).toEqual(callerBefore)
		expect(await caller.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [capital] })).toBe(3n * REP)
		expect(await position(1n)).toMatchObject({ rep: 2n * REP, commitment: 2n * LOT })
		expect((await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'unclaimedAuctionPosition' }))[2]).toBe(2n)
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
			expect(auctionPosition[2]).toBe(0n)
			expect(paid + auctionPosition[5]).toBe(credit)
			expect(auctionPosition[5]).toBeLessThan(BigInt(order.length) + 1n)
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
	test('#1999 a fork still permits a stale bidder to claim and export after reporting closes', async () => {
		await importChoice(first.account.address, active(REP, 2n * LOT))
		await activate(5n * LOT)
		await setPrice((5n * ATTO_ETH_PER_ETH) / 4n, 60n)
		await getAnvilWindowEthereum().advanceTime(61n)
		const forkTime = (await caller.getBlock()).timestamp
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setFork', args: [forkTime] }))
		await materialize(1n)
		expect(await unclaimed(first.account.address)).toBe(0n)
		const { result } = await caller.simulateContract({ abi: capitalArtifact.abi, address: capital, functionName: 'exportChoice', args: [first.account.address], account: harness })
		expect(result[0]).toMatchObject({ rep: 3n * REP, commitment: 4n * LOT })
	})

	test.each([1n, 2n])('lots merged into a queued reduction (batch %s) keep the owner’s requested reduction', async batch => {
		await importChoice(first.account.address, { rep: 4n * REP, commitment: 2n * LOT, batch, targetCommitment: LOT, reductionOrder: 1n })
		await activate(0n)
		const existing = (await owner(first.account.address)).positionId
		const preview = (id: bigint) => caller.readContract({ abi: indexArtifact.abi, address: index, functionName: 'previewReduction', args: [id, ATTO_ETH_PER_ETH, 0n] })
		expect((await preview(existing)).commitmentReduction).toBe(LOT)
		await materialize(1n)
		const merged = await position(existing)
		expect(merged).toMatchObject({ rep: 6n * REP, commitment: 4n * LOT, targetCommitment: 3n * LOT })
		expect(merged.batch).not.toBe(0n)
		expect((await preview(existing)).commitmentReduction).toBe(LOT)
		await writeContractAndWait(first, () => first.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'tryExecuteReduction', args: [existing] }))
		// Executing the request removes only the requested reduction; the winning lots stay committed.
		expect(await position(existing)).toMatchObject({ rep: 6n * REP, commitment: 3n * LOT, batch: 0n })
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

		test('a stranger’s claim at a stale price pledges the REP, and the surplus waits for a fresh price', async () => {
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

		test('a claim before the fork exports the pledged REP, while a claim after it leaves free REP in the source', async () => {
			await activate()
			for (const client of [first, second]) await deposit(client, 5n * REP)
			await materialize(1n)
			const timestamp = (await caller.getBlock()).timestamp
			await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setFork', args: [timestamp] }))
			await materialize(2n)
			const choice = async (holder: Address) => (await caller.simulateContract({ abi: capitalArtifact.abi, address: capital, functionName: 'exportChoice', args: [holder], account: harness })).result[0]
			expect(await choice(first.account.address)).toMatchObject({ rep: 7n * REP, commitment: 2n * LOT })
			expect(await choice(second.account.address)).toMatchObject({ rep: REP, commitment: LOT })
			expect((await owner(second.account.address)).freeAttoRep).toBe(5n * REP)
			await withdraw(5n * REP)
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
		await expect(caller.simulateContract({ abi: capitalArtifact.abi, address: capital, functionName: 'claimRepairAuctionBids', args: [[99n]] })).rejects.toThrow('Auction bid missing')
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
