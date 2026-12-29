import { beforeAll, describe, expect, test } from 'bun:test'
import { encodeDeployData, encodeFunctionData, stringToHex, zeroAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import { deployContract } from '../testSupport/deployContract'
import { useIsolatedAnvilNode } from '../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, type WriteClient, writeContractAndWait } from '../testSupport/simulator/utils/clients'
import { DAY, MAX_UINT256, TEST_ADDRESSES } from '../testSupport/simulator/utils/constants'
import { setupTestAccounts } from '../testSupport/simulator/utils/utilities'
import { statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact, test_statoblast_ReentrantAuctionToken_ReentrantAuctionToken as tokenArtifact, test_statoblast_RepairAuctionTestHarness_RepairAuctionTestHarness as harnessArtifact } from '../types/contractArtifact'

const BURN_ADDRESS = '0xDeaDbeefdEAdbeefdEadbEEFdeadbeEFdEaDbeeF'
const OTHER_RECIPIENT = '0x00000000000000000000000000000000000b0b01'
const LOT = 10n ** 15n
const TARGET = 10n
const GRID = 10n ** 12n
const FLOOR = 10n ** 16n
/** Twice the lot's commitment, so half of every payment is surplus. */
const PAYMENT = 2n * LOT

describe('repair auction with a collateral token that refuses transfers or calls back', () => {
	const node = useIsolatedAnvilNode()
	let client: WriteClient
	let winner: WriteClient
	let loser: WriteClient
	let token: { abi: typeof tokenArtifact.abi; address: Address }
	let harness: { abi: typeof harnessArtifact.abi; address: Address }
	let auction: { abi: typeof auctionArtifact.abi; address: Address }

	beforeAll(async () => {
		await setupTestAccounts(node.getAnvilWindowEthereum())
		const account = (index: 0 | 1 | 2) => createWriteClient(node.getAnvilWindowEthereum(), TEST_ADDRESSES[index])
		client = account(0)
		winner = account(1)
		loser = account(2)
		token = { abi: tokenArtifact.abi, address: await deployContract(client, encodeDeployData({ abi: tokenArtifact.abi, bytecode: `0x${tokenArtifact.evm.bytecode.object}`, args: [] })) }
		const implementation = await deployContract(client, `0x${auctionArtifact.evm.bytecode.object}`)
		harness = { abi: harnessArtifact.abi, address: await deployContract(client, encodeDeployData({ abi: harnessArtifact.abi, bytecode: `0x${harnessArtifact.evm.bytecode.object}`, args: [token.address, implementation] })) }
		const create = { ...harness, functionName: 'create', args: [(await client.getBlock()).timestamp + 2n * DAY, TARGET * FLOOR, LOT, TARGET, GRID] } as const
		auction = { abi: auctionArtifact.abi, address: (await client.simulateContract(create)).result }
		await writeContractAndWait(client, () => client.writeContract(create))
		for (const bidder of [winner, loser]) {
			await writeContractAndWait(client, () => client.writeContract({ ...token, functionName: 'mint', args: [bidder.account.address, 100n * PAYMENT] }))
			await writeContractAndWait(bidder, () => bidder.writeContract({ ...token, functionName: 'approve', args: [auction.address, MAX_UINT256] }))
		}
		await node.setBaselineSnapshot()
	})

	const balance = (holder: Address) => client.readContract({ ...token, functionName: 'balanceOf', args: [holder] })
	const block = (holder: Address, blocked: boolean) => writeContractAndWait(client, () => client.writeContract({ ...token, functionName: 'setBlocked', args: [holder, blocked] }))
	const bid = (bidder: WriteClient, lots: bigint, payment: bigint) => writeContractAndWait(bidder, () => bidder.writeContract({ ...auction, functionName: 'submitBid', args: [lots, payment, MAX_UINT256, MAX_UINT256] }))
	const refund = (bidder: WriteClient, id: bigint, recipient: Address) => writeContractAndWait(bidder, () => bidder.writeContract({ ...auction, functionName: 'refundBid', args: [id, recipient] }))
	const finalize = async () => {
		await node.getAnvilWindowEthereum().advanceTime(3n * DAY)
		await writeContractAndWait(client, () => client.writeContract({ ...harness, functionName: 'finalize', args: [auction.address, FLOOR / GRID] }))
	}
	/** The next transfer of the token calls the auction with `data`. */
	const arm = (data: `0x${string}`) => writeContractAndWait(client, () => client.writeContract({ ...token, functionName: 'arm', args: [auction.address, data] }))
	const expectNestedCallRejected = async () => {
		expect(await client.readContract({ ...token, functionName: 'nestedCalls' })).toBe(1n)
		expect(await client.readContract({ ...token, functionName: 'nestedRevert' })).toContain(stringToHex('Collateral repair auction operation active').slice(2))
	}

	test('a failed payment leaves no bid behind', async () => {
		await block(winner.account.address, true)
		await expect(bid(winner, TARGET, PAYMENT)).rejects.toThrow()
		expect(await client.readContract({ ...auction, functionName: 'bidCount' })).toBe(0n)
		expect(await client.readContract({ ...auction, functionName: 'depositedRawCollateral' })).toBe(0n)
	})

	test('a failed refund keeps the claim, and the bidder can name another recipient', async () => {
		await bid(loser, 4n, LOT)
		await bid(winner, TARGET, PAYMENT)
		await block(loser.account.address, true)
		await expect(refund(loser, 1n, loser.account.address)).rejects.toThrow()
		expect(await client.readContract({ ...auction, functionName: 'earlyRefundRawCollateral', args: [1n] })).toBe(4n * LOT)
		await expect(refund(loser, 1n, zeroAddress)).rejects.toThrow('Auction refund recipient is required')
		// One bidder's failed refund does not hold up the close or the winner.
		await finalize()
		expect((await client.readContract({ ...auction, functionName: 'previewBid', args: [2n] })).filledLots).toBe(TARGET)
		await refund(loser, 1n, OTHER_RECIPIENT)
		expect(await balance(OTHER_RECIPIENT)).toBe(4n * LOT)
		expect(await balance(auction.address)).toBe(0n)
	})

	test('a burn address that the token refuses does not stop the close', async () => {
		await bid(winner, TARGET + 2n, PAYMENT)
		await block(BURN_ADDRESS, true)
		await finalize()
		expect(await balance(harness.address)).toBe(TARGET * LOT)
		await refund(winner, 1n, winner.account.address)
		// What stays is the surplus, and no function pays it to anyone.
		expect(await balance(auction.address)).toBe(TARGET * (PAYMENT - LOT))
		await block(BURN_ADDRESS, false)
		for (const caller of [client, winner]) await expect(caller.simulateContract({ ...auction, functionName: 'burnSurplus', args: [1n] })).rejects.toThrow('Only the auction can burn its surplus')
	})

	test('the surplus goes to the burn address when the token allows it', async () => {
		await bid(winner, TARGET, PAYMENT)
		await finalize()
		expect(await balance(harness.address)).toBe(TARGET * LOT)
		expect(await balance(BURN_ADDRESS)).toBe(TARGET * (PAYMENT - LOT))
		expect(await balance(auction.address)).toBe(0n)
	})

	test('a transfer callback cannot reenter bidding, refunds or the close', async () => {
		const nested = {
			bid: encodeFunctionData({ abi: auctionArtifact.abi, functionName: 'submitBid', args: [1n, PAYMENT, MAX_UINT256, MAX_UINT256] }),
			refund: encodeFunctionData({ abi: auctionArtifact.abi, functionName: 'refundBid', args: [1n, loser.account.address] }),
			finalize: encodeFunctionData({ abi: auctionArtifact.abi, functionName: 'finalize', args: [] }),
		}
		await arm(nested.bid)
		await bid(loser, 4n, LOT)
		await expectNestedCallRejected()
		expect(await client.readContract({ ...auction, functionName: 'bidCount' })).toBe(1n)

		await arm(nested.refund)
		await bid(winner, TARGET, PAYMENT)
		await expectNestedCallRejected()

		await arm(nested.refund)
		await refund(loser, 1n, loser.account.address)
		await expectNestedCallRejected()
		expect(await balance(loser.account.address)).toBe(100n * PAYMENT)

		await arm(nested.finalize)
		await finalize()
		await expectNestedCallRejected()
		expect(await balance(harness.address)).toBe(TARGET * LOT)
		expect(await balance(auction.address)).toBe(0n)
	})
})
