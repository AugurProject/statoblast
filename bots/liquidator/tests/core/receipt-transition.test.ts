import { expect, test } from 'bun:test'
import { securityPoolUnderwriterLedgerAbi, sharedPoolPriceFeedAbi } from '@zoltar/bot-shared/contracts/abi'
import { encodeEventTopics } from '@zoltar/core-shared/evm/ethereum'
import { encodeAbiParameters, encodeFunctionData, getAddress, privateKeyToAccount, zeroAddress, type Address, type TransactionReceipt } from '@zoltar/bot-shared/ethereum'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initialRuntimeState, loadDurableState, saveDurableState } from '#state/operator-state'
import { resolveFinalizedReceipt } from '#execution/receipt-transition'
import { FinalizedTakeoverExpired } from '#execution/execution-safety'
import { validateReceiptExpectation } from '#execution/receipt-validation'
import { securityPoolReceiptIntent } from './security-pool-receipt-fixture.ts'
import { explainTakeoverReceiptExpiry } from '#execution/takeover-receipt-expiry'
import { securityPoolClient } from '../support/security-pool-client.ts'

test('takeover expiry requires consistent final receipt-block evidence (#1372)', async () => {
	const { intent, receipt } = await securityPoolReceiptIntent('takeOverWithBounds')
	receipt.status = 'reverted'
	receipt.blockNumber = 123n
	const newEpoch = securityPoolClient({ acceptedPriceEpoch: 3n })
	const unchanged = securityPoolClient({ acceptedPriceEpoch: 2n })
	receipt.blockHash = newEpoch.observation.snapshot.blockHash
	const updatedReaders = [{ client: newEpoch.client, endpoint: 'https://read.example' }]
	expect(await explainTakeoverReceiptExpiry(intent, receipt, updatedReaders, 1)).toBe('Accepted price epoch changed')
	expect(await explainTakeoverReceiptExpiry(intent, receipt, [{ client: unchanged.client, endpoint: 'https://read.example' }], 1)).toBeUndefined()
	await expect(explainTakeoverReceiptExpiry(intent, receipt, [...updatedReaders, { client: unchanged.client, endpoint: 'https://other.example' }], 2)).rejects.toThrow('RPC disagreement')
	await expect(explainTakeoverReceiptExpiry(intent, { ...receipt, blockHash: `0x${'fe'.repeat(32)}` }, updatedReaders, 1)).rejects.toThrow('receipt block changed')
	expect(await explainTakeoverReceiptExpiry(intent, { ...receipt, gasUsed: 1_000_000n }, updatedReaders, 1)).toBeUndefined()
})

test('a reverted price report expires only when its deadline, size or reporting window explains it', async () => {
	const { intent, receipt } = await securityPoolReceiptIntent('takeOverWithBounds')
	receipt.status = 'reverted'
	receipt.blockNumber = 123n
	const account = privateKeyToAccount(`0x${'01'.repeat(32)}`)
	if (account.signTransaction === undefined) throw new Error('Test signer unavailable')
	const explain = async (overrides: Record<string, unknown> = {}, inclusionDeadline = 7_300n) => {
		const batch = { gasLimit: 3_600_000, minimumPrice: 3n, maximumPrice: 5n, deadline: 9_000, operations: [{ gasLimit: 3_500_000, data: '0x12345678' as const }] }
		const data = encodeFunctionData({ abi: sharedPoolPriceFeedAbi, functionName: 'requestSecurityPoolPriceWithOperations', args: [4n, 100n, 1n, inclusionDeadline, batch] })
		const serializedTransaction = await account.signTransaction?.({ chainId: 1, data, gas: 1_000_000n, maxFeePerGas: 2n, maxPriorityFeePerGas: 1n, nonce: 0n, to: getAddress('0x0000000000000000000000000000000000000011'), value: 1n })
		if (serializedTransaction === undefined) throw new Error('Report signature missing')
		const { client, observation } = securityPoolClient({ isPriceReportingOpen: true, minimumToken1ReportRawCollateralForPrice: 100n, ...overrides })
		receipt.blockHash = observation.snapshot.blockHash
		return explainTakeoverReceiptExpiry({ ...intent, serializedTransaction }, receipt, [{ client, endpoint: 'https://read.example' }], 1)
	}
	expect(await explain()).toBeUndefined()
	expect(await explain({}, 7_299n)).toBe('Price report was included after its deadline')
	expect(await explain({ isPriceReportingOpen: false })).toBe('Price reporting closed')
	expect(await explain({ minimumToken1ReportRawCollateralForPrice: 101n })).toBe('Minimum price report size rose')
})

test('a settlement that lost its race expires without using the takeover revert budget; any other revert fails', async () => {
	const { intent, receipt } = await securityPoolReceiptIntent('takeOverWithBounds')
	receipt.status = 'reverted'
	receipt.blockNumber = 123n
	intent.reportOperations = { feed: getAddress('0x0000000000000000000000000000000000000011'), reportId: 7n }
	const resolve = async (outcome: bigint, reportedAt: bigint) => {
		const { client, observation } = securityPoolClient({ reportOutcome: outcome, openOracle: getAddress('0x0000000000000000000000000000000000000022'), storedGame: (_args: readonly unknown[], blockNumber: bigint) => [1n, 2n, zeroAddress, blockNumber === intent.submissionBlock ? 100n : reportedAt, 0n] })
		receipt.blockHash = observation.snapshot.blockHash
		const directory = await mkdtemp(join(tmpdir(), 'settlement-race-'))
		const state = initialRuntimeState(false, intent.sender, 1)
		state.lastExpiredTakeoverBlock = 122n
		state.pendingTransactions = [intent]
		try {
			await resolveFinalizedReceipt(join(directory, 'state.json'), state, intent, receipt, () => explainTakeoverReceiptExpiry(intent, receipt, [{ client, endpoint: 'https://read.example' }], 1))
		} finally {
			expect(state.pendingTransactions).toHaveLength(0)
			expect(state.lastExpiredTakeoverBlock).toBe(122n)
			await rm(directory, { recursive: true, force: true })
		}
	}
	for (const [outcome, reportedAt] of [
		[1n, 100n],
		[0n, 160n],
	] as const)
		await expect(resolve(outcome, reportedAt)).rejects.toBeInstanceOf(FinalizedTakeoverExpired)
	await expect(resolve(0n, 100n)).rejects.toThrow('failed')
	await expect(resolve(0n, 100n)).rejects.not.toBeInstanceOf(FinalizedTakeoverExpired)
})

test.each(['takeOverWithBounds', 'takeOverBatch'] as const)('%s requires a real queue change before treating a revert as expired', async action => {
	const { intent, receipt } = await securityPoolReceiptIntent(action)
	receipt.status = 'reverted'
	receipt.blockNumber = 123n
	const target = action === 'takeOverBatch' ? 2n : 1n
	const explain = async (before: boolean, after: boolean) => {
		const fixture = securityPoolClient({
			acceptedPriceEpoch: 2n,
			liquidationStarted: 5n,
			accountOf: ([id]: readonly unknown[], blockNumber: bigint) => {
				const queued = id === target && (blockNumber === intent.submissionBlock ? before : after)
				return { owner: getAddress('0x0000000000000000000000000000000000000077'), queued, rep: 105n, commitment: 100n, maxHealthyPrice: 1n, releasedRep: 0n, feesRawCollateral: 0n, targetCommitment: queued ? 99n : 0n }
			},
		})
		receipt.blockHash = fixture.observation.snapshot.blockHash
		return explainTakeoverReceiptExpiry(intent, receipt, [{ client: fixture.client, endpoint: 'https://read.example' }], 1)
	}
	// The signed bound expects no queue because the planned cut satisfies the queued reduction.
	// A revert rolls back that cut, so an unchanged queue is still visible.
	expect(await explain(true, true)).toBeUndefined()
	expect(await explain(false, true)).toBe('Target reduction queue changed')
	expect(await explain(true, false)).toBeUndefined()
})

test.each([0n, 1n])('a takeover expires only when its named liquidation start is no longer valid (epoch at receipt %s)', async epoch => {
	const { intent, receipt } = await securityPoolReceiptIntent('takeOverWithBounds')
	receipt.status = 'reverted'
	receipt.blockNumber = 123n
	const fixture = securityPoolClient({ acceptedPriceEpoch: 2n, liquidationStarted: 5n, repairSource: { epoch } })
	receipt.blockHash = fixture.observation.snapshot.blockHash
	const reason = await explainTakeoverReceiptExpiry(intent, receipt, [{ client: fixture.client, endpoint: 'https://read.example' }], 1)
	expect(reason).toBe(epoch === 0n ? 'Target liquidation start changed' : undefined)
})

test.each(['takeOverWithBounds', 'takeOverBatch', 'takeOverRepairAuctionBid'] as const)('%s expires when another provider restores pool backing after signing', async action => {
	const { intent, receipt } = await securityPoolReceiptIntent(action)
	receipt.status = 'reverted'
	receipt.blockNumber = 123n
	const explain = async (before: bigint, after: bigint) => {
		const fixture = securityPoolClient({ acceptedPriceEpoch: 2n, demandRawCollateral: 100n, liquidationStarted: 5n, repairAuctionPositions: [], totals: (_args: readonly unknown[], blockNumber: bigint) => [500n, 200n, blockNumber === intent.submissionBlock ? before : after] })
		receipt.blockHash = fixture.observation.snapshot.blockHash
		return explainTakeoverReceiptExpiry(intent, receipt, [{ client: fixture.client, endpoint: 'https://read.example' }], 1)
	}
	expect(await explain(99n, 100n)).toBe('Security pool backing covers demand')
	expect(await explain(98n, 99n)).toBeUndefined()
	expect(await explain(100n, 100n)).toBeUndefined()
})

test('a queued auction position at receipt alone cannot establish a queue change', async () => {
	const { intent, receipt } = await securityPoolReceiptIntent('takeOverRepairAuctionBid')
	const bidder = getAddress('0x0000000000000000000000000000000000000077')
	const fixture = securityPoolClient({
		acceptedPriceEpoch: 2n,
		repairAuctionPositions: [{ bidder, principal: 5n, commitment: 5n, liquidationStarted: 5n, claimed: true, earnedRawCollateral: 0n }],
		ownerAccount: { positionId: 7n },
		accountOf: { owner: bidder, queued: true, rep: 105n, commitment: 100n, maxHealthyPrice: 1n, releasedRep: 0n, feesRawCollateral: 0n, targetCommitment: 99n },
		liquidationStarted: 5n,
	})
	receipt.status = 'reverted'
	receipt.blockNumber = 123n
	receipt.blockHash = fixture.observation.snapshot.blockHash
	expect(await explainTakeoverReceiptExpiry(intent, receipt, [{ client: fixture.client, endpoint: 'https://read.example' }], 1)).toBeUndefined()
})

test('an inactive universe explains a reverted auction fill but price expiry alone does not', async () => {
	const { intent, receipt } = await securityPoolReceiptIntent('takeOverWithBounds')
	receipt.status = 'reverted'
	receipt.blockNumber = 123n
	const fresh = securityPoolClient({ acceptedPriceEpoch: 2n })
	receipt.blockHash = fresh.observation.snapshot.blockHash
	const explain = async (overrides: Record<string, unknown>) => explainTakeoverReceiptExpiry(intent, receipt, [{ client: securityPoolClient({ acceptedPriceEpoch: 2n, ...overrides }).client, endpoint: 'https://read.example' }], 1)
	const timestamp = fresh.observation.snapshot.timestamp
	expect(await explain({})).toBeUndefined()
	expect(await explain({ priceValidUntil: timestamp + 1n })).toBeUndefined()
	expect(await explain({ priceValidUntil: timestamp })).toBeUndefined()
	expect(await explain({ priceValidUntil: timestamp - 1n })).toBeUndefined()
	expect(await explain({ frozen: true })).toBe('Capital universe inactive')
	expect(await explain({ importing: true })).toBe('Capital universe inactive')
	expect(await explain({ getForkTime: 1n })).toBe('Capital universe inactive')
})

test('a competing repair one transaction ahead explains the reverted takeover (#1448)', async () => {
	const { intent, receipt } = await securityPoolReceiptIntent('takeOverWithBounds')
	receipt.status = 'reverted'
	receipt.blockNumber = 123n
	// Liquidating when the takeover was signed, repaired before it landed.
	const repaired = securityPoolClient({ acceptedPriceEpoch: 2n, liquidationStarted: (_args: readonly unknown[], blockNumber?: bigint) => (blockNumber === intent.submissionBlock ? 100n : 0n) })
	receipt.blockHash = repaired.observation.snapshot.blockHash
	// Verify the clock transition independently of the commitment-change fallback.
	expect(await explainTakeoverReceiptExpiry(intent, receipt, [{ client: repaired.client, endpoint: 'https://read.example' }], 1)).toBe('Target position is no longer liquidating')
	// A takeover signed against a position that was never liquidating is not an expiry: it must still pause.
	const neverLiquidating = securityPoolClient({ acceptedPriceEpoch: 2n, liquidationStarted: 0n })
	expect(await explainTakeoverReceiptExpiry(intent, receipt, [{ client: neverLiquidating.client, endpoint: 'https://read.example' }], 1)).toBeUndefined()
})

test('a claimed repair auction bid that won no lots reports no position change for a reverted takeover', async () => {
	const { intent, receipt } = await securityPoolReceiptIntent('takeOverRepairAuctionBid')
	receipt.status = 'reverted'
	receipt.blockNumber = 123n
	const bidder = getAddress('0x0000000000000000000000000000000000000077')
	const claimedBid = (principal: bigint) => [{ bidder, principal, commitment: principal, liquidationStarted: 0, claimed: true, earnedRawCollateral: 0n }]
	// The bidder's own position closed, so reading it would wrongly report the target as no longer live.
	const closedOwnPosition = { ownerAccount: { positionId: 7n }, accountOf: { owner: bidder, queued: false, rep: 0n, commitment: 0n, maxHealthyPrice: 0n, releasedRep: 0n, feesRawCollateral: 0n, targetCommitment: 0n } }
	const explain = async (principal: bigint) => {
		const fixture = securityPoolClient({ acceptedPriceEpoch: 2n, repairAuctionPositions: claimedBid(principal), ...closedOwnPosition })
		receipt.blockHash = fixture.observation.snapshot.blockHash
		return explainTakeoverReceiptExpiry(intent, receipt, [{ client: fixture.client, endpoint: 'https://read.example' }], 1)
	}
	expect(await explain(0n)).toBeUndefined()
	expect(await explain(5n)).toBe('Target position is no longer live')
	const isolated = securityPoolClient({ acceptedPriceEpoch: 2n, repairAuctionPositions: [{ bidder, principal: 0n, commitment: 0n, liquidationStarted: 0, claimed: false, earnedRawCollateral: 0n }], isolatedBidPosition: 8n, ...closedOwnPosition })
	receipt.blockHash = isolated.observation.snapshot.blockHash
	expect(await explainTakeoverReceiptExpiry(intent, receipt, [{ client: isolated.client, endpoint: 'https://read.example' }], 1)).toBe('Target position is no longer live')
})

test('a finalized takeover whose terms expired is recorded as failed and retires its intent (#1372)', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'expired-takeover-'))
	try {
		const path = join(directory, 'state.json')
		const { intent, receipt } = await securityPoolReceiptIntent('takeOverWithBounds')
		receipt.status = 'reverted'
		const state = initialRuntimeState(false, intent.sender, 1)
		state.pendingTransactions.push(intent)
		const result = resolveFinalizedReceipt(path, state, intent, receipt, async () => 'Accepted price epoch changed')
		await expect(result).rejects.toMatchObject({ name: 'FinalizedTakeoverExpired' })
		const persisted = await loadDurableState(path, 1)
		expect(persisted.pendingTransactions).toHaveLength(0)
		expect(persisted.activities[0]).toMatchObject({ hash: intent.hash, status: 'failed', details: 'Accepted price epoch changed' })
		expect(persisted.securityPoolFunding).toEqual({})
		expect(persisted.lastExpiredTakeoverBlock).toBe(receipt.blockNumber)
		const restarted = initialRuntimeState(false, intent.sender, 1)
		restarted.lastExpiredTakeoverBlock = persisted.lastExpiredTakeoverBlock
		restarted.pendingTransactions.push(intent)
		await expect(resolveFinalizedReceipt(path, restarted, intent, { ...receipt, blockNumber: receipt.blockNumber + 1n }, async () => 'Security pool demand changed')).rejects.toThrow('reverted')
		expect((await loadDurableState(path, 1)).lastExpiredTakeoverBlock).toBe(receipt.blockNumber)
	} finally {
		await rm(directory, { recursive: true, force: true })
	}
})

for (const status of ['success', 'reverted'] as const) {
	test(`durably resolves security pool ${status} after restart and deduplicates retries`, async () => {
		const directory = await mkdtemp(join(tmpdir(), 'receipt-transition-'))
		try {
			const path = join(directory, 'state.json')
			const { intent, receipt } = await securityPoolReceiptIntent()
			receipt.status = status
			intent.securityPoolInstruction = { id: 'one-shot-bid', fingerprint: 'immutable-bid-terms' }
			const fundingKey = `${intent.sender.toLowerCase()}:${intent.sender.toLowerCase()}`
			intent.securityPoolFunding = { key: fundingKey, operation: 'fund', amount: 12n, target: 3n }
			const state = initialRuntimeState(false, intent.sender, 1)
			state.pendingTransactions.push(intent)
			await saveDurableState(path, state)
			state.pendingTransactions = (await loadDurableState(path, 1)).pendingTransactions
			const transition = resolveFinalizedReceipt(path, state, intent, receipt)
			if (status === 'reverted') await expect(transition).rejects.toThrow('reverted')
			else await transition
			await resolveFinalizedReceipt(path, state, intent, receipt)
			const loaded = await loadDurableState(path, 1)
			expect(loaded.pendingTransactions).toHaveLength(0)
			expect(loaded.completedSecurityPoolInstructions).toEqual({ 'one-shot-bid': 'immutable-bid-terms' })
			expect(loaded.securityPoolFunding).toEqual(status === 'success' ? { [fundingKey]: { amount: 12n, target: 3n } } : {})
			expect(loaded.activities).toHaveLength(1)
			expect(loaded.activities[0]?.status).toBe(status === 'success' ? 'confirmed' : 'failed')
		} finally {
			await rm(directory, { recursive: true, force: true })
		}
	})

	test(`retains ${status} tracking on write failure and retries without duplication`, async () => {
		const directory = await mkdtemp(join(tmpdir(), 'receipt-write-'))
		try {
			const { intent, receipt } = await securityPoolReceiptIntent()
			receipt.status = status
			const state = initialRuntimeState(false, intent.sender, 1)
			state.pendingTransactions.push(intent)
			const path = join(directory, 'state.json')
			await saveDurableState(path, state)
			const blocker = join(directory, 'not-a-directory')
			await writeFile(blocker, '')
			await expect(resolveFinalizedReceipt(join(blocker, 'state.json'), state, intent, receipt)).rejects.toThrow()
			expect(state.pendingTransactions).toHaveLength(1)
			expect(state.activities).toHaveLength(0)
			state.pendingTransactions = (await loadDurableState(path, 1)).pendingTransactions
			const retry = resolveFinalizedReceipt(path, state, intent, receipt)
			if (status === 'reverted') await expect(retry).rejects.toThrow('reverted')
			else await retry
			expect((await loadDurableState(path, 1)).pendingTransactions).toHaveLength(0)
		} finally {
			await rm(directory, { recursive: true, force: true })
		}
	})
}

test('rejects receipt hash, sender, or target mismatches before consuming an intent', async () => {
	const { intent, receipt } = await securityPoolReceiptIntent()
	expect(validateReceiptExpectation(receipt, intent.receiptExpectation, intent).type).toBe('terminal-success')
	for (const changed of [
		{ ...receipt, transactionHash: `0x${'22'.repeat(32)}` as const },
		{ ...receipt, from: '0x0000000000000000000000000000000000000030' as const },
		{ ...receipt, to: intent.sender },
		{ ...receipt, to: undefined },
		{ ...receipt, to: null },
	])
		expect(() => validateReceiptExpectation(changed, intent.receiptExpectation, intent)).toThrow('does not match signed intent')
})

for (const results of [[true, true], [false, true], [false, false], []]) {
	test(`persists sponsored operation outcomes after restart: ${JSON.stringify(results)}`, async () => {
		const directory = await mkdtemp(join(tmpdir(), 'report-receipt-'))
		try {
			const path = join(directory, 'state.json')
			const { intent, receipt } = await securityPoolReceiptIntent()
			const feed = getAddress('0x0000000000000000000000000000000000000040')
			intent.reportOperations = { feed, reportId: 7n }
			intent.label = 'Settle sponsored takeover report'
			const log = (success: boolean, operationIndex: bigint, reportId = 7n, sponsor = intent.sender, address = feed) => ({
				address,
				blockHash: receipt.blockHash,
				blockNumber: receipt.blockNumber,
				topics: encodeEventTopics({ abi: sharedPoolPriceFeedAbi, eventName: 'ReportOperationAttempted', args: { reportId, sponsor, operationIndex } }).filter(topic => topic !== null),
				data: encodeAbiParameters([{ type: 'bool' }], [success]),
			})
			receipt.logs = [...results.map((success, index) => log(success, BigInt(index))), log(true, 0n, 8n), log(true, 0n, 7n, feed), log(true, 0n, 7n, intent.sender, intent.sender)]
			const state = initialRuntimeState(false, intent.sender, 1)
			state.pendingTransactions.push(intent)
			await saveDurableState(path, state)
			state.pendingTransactions = (await loadDurableState(path, 1)).pendingTransactions
			const recovered = state.pendingTransactions[0]
			if (recovered === undefined) throw new Error('Missing recovered intent')
			await resolveFinalizedReceipt(path, state, recovered, receipt)
			await resolveFinalizedReceipt(path, state, recovered, receipt)
			const saved = await loadDurableState(path, 1)
			expect(saved.activities).toHaveLength(1)
			const activity = saved.activities[0]
			if (results.length === 0) expect(activity?.message).toContain('no operation outcomes reported')
			else {
				expect(activity?.message).toContain(`${results.filter(Boolean).length} succeeded, ${results.filter(result => !result).length} failed`)
				for (const [index, success] of results.entries()) expect(activity?.message).toContain(`${index + 1} ${success ? 'succeeded' : 'failed'}`)
			}
			expect(activity?.status).toBe(results.length === 0 || results.includes(false) ? 'failed' : 'confirmed')
		} finally {
			await rm(directory, { recursive: true, force: true })
		}
	})
}

test('a settlement above the report base-fee ceiling is recorded as deferred', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'report-deferred-'))
	try {
		const path = join(directory, 'state.json')
		const { intent, receipt } = await securityPoolReceiptIntent()
		const feed = getAddress('0x0000000000000000000000000000000000000040')
		intent.reportOperations = { feed, reportId: 7n }
		intent.label = 'Settle sponsored takeover report'
		receipt.logs = [
			{
				address: feed,
				blockHash: receipt.blockHash,
				blockNumber: receipt.blockNumber,
				topics: encodeEventTopics({ abi: sharedPoolPriceFeedAbi, eventName: 'PriceReportDeferred', args: { reportId: 7n } }).filter(topic => topic !== null),
				data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [34n * 10n ** 9n, 33n * 10n ** 9n]),
			},
		]
		const state = initialRuntimeState(false, intent.sender, 1)
		state.pendingTransactions.push(intent)
		await saveDurableState(path, state)
		await resolveFinalizedReceipt(path, state, intent, receipt)
		const saved = await loadDurableState(path, 1)
		expect(saved.activities[0]?.status).toBe('info')
		expect(saved.activities[0]?.message).toContain('settled above the report base-fee ceiling')
		expect(saved.pendingTransactions).toHaveLength(0)
	} finally {
		await rm(directory, { recursive: true, force: true })
	}
})

test.each([
	[5, 'Report stale'],
	[3, 'Report uneconomic'],
] as const)('journals a finalized report rejection with no operations (%i: %s)', async (reasonCode, reason) => {
	const directory = await mkdtemp(join(tmpdir(), 'report-rejection-'))
	try {
		const path = join(directory, 'state.json')
		const { intent, receipt } = await securityPoolReceiptIntent()
		const feed = getAddress('0x0000000000000000000000000000000000000040')
		intent.reportOperations = { feed, reportId: 7n }
		receipt.logs = [
			{
				address: feed,
				blockHash: receipt.blockHash,
				blockNumber: receipt.blockNumber,
				topics: encodeEventTopics({ abi: sharedPoolPriceFeedAbi, eventName: 'PriceReportRejected', args: { reportId: 7n } }).filter(topic => topic !== null),
				data: encodeAbiParameters([{ type: 'uint8' }, { type: 'uint256' }, { type: 'uint256' }], [reasonCode, 5n, 10n]),
			},
		]
		const state = initialRuntimeState(false, intent.sender, 1)
		state.pendingTransactions.push(intent)
		await resolveFinalizedReceipt(path, state, intent, receipt)
		const saved = await loadDurableState(path, 1)
		expect(saved.activities[0]?.status).toBe('confirmed')
		expect(saved.activities[0]?.message).toContain(reason)
	} finally {
		await rm(directory, { recursive: true, force: true })
	}
})

function takenOverLog(receipt: TransactionReceipt, ledger: Address, sourceId: bigint, reward = 0n) {
	return {
		address: ledger,
		blockHash: receipt.blockHash,
		blockNumber: receipt.blockNumber,
		topics: encodeEventTopics({ abi: securityPoolUnderwriterLedgerAbi, eventName: 'CommitmentTakenOver', args: { sourceId, receiverId: 9n } }).filter(topic => topic !== null),
		data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [10n, reward]),
	}
}

async function resolveConsumedTakeover(logs: (receipt: TransactionReceipt, ledger: Address) => TransactionReceipt['logs'], action: 'takeOverWithBounds' | 'takeOverBatch' = 'takeOverWithBounds') {
	const directory = await mkdtemp(join(tmpdir(), 'takeover-consume-'))
	try {
		const path = join(directory, 'state.json')
		const { intent, receipt } = await securityPoolReceiptIntent(action)
		const ledger = receipt.to
		if (ledger === null || ledger === undefined) throw new Error('Missing ledger')
		const fundingKey = `${ledger.toLowerCase()}:${intent.sender.toLowerCase()}`
		intent.securityPoolFunding = { key: fundingKey, operation: 'consume', amount: 0n }
		receipt.logs = logs(receipt, ledger)
		const state = initialRuntimeState(false, intent.sender, 1)
		state.securityPoolFunding = { [fundingKey]: { amount: 500n, target: 1n } }
		state.pendingTransactions.push(intent)
		await saveDurableState(path, state)
		await resolveFinalizedReceipt(path, state, intent, receipt)
		return { saved: await loadDurableState(path, 1), fundingKey }
	} finally {
		await rm(directory, { recursive: true, force: true })
	}
}

test('#1473 a successful receipt without the signed takeover transfer is rejected as incomplete evidence', async () => {
	for (const logs of [() => [], (receipt: TransactionReceipt, ledger: Address) => [takenOverLog(receipt, ledger, 2n)], (receipt: TransactionReceipt) => [takenOverLog(receipt, getAddress('0x0000000000000000000000000000000000000041'), 1n)]]) {
		await expect(resolveConsumedTakeover(logs)).rejects.toThrow('Missing security pool takeover transfer evidence')
	}
})

test('#1473 a successful takeover that acquired the target consumes its funding journal', async () => {
	const { saved } = await resolveConsumedTakeover((receipt, ledger) => [takenOverLog(receipt, ledger, 1n)])
	expect(saved.securityPoolFunding).toEqual({})
	expect(saved.activities[0]).toMatchObject({ status: 'confirmed', message: 'Take over security pool position 1: completed' })
})

test('batch receipt recovery needs every ordered transfer and its promised reward before consuming funding', async () => {
	const { saved } = await resolveConsumedTakeover((receipt, ledger) => [takenOverLog(receipt, ledger, 1n, 1n), takenOverLog(receipt, ledger, 2n, 2n)], 'takeOverBatch')
	expect(saved.securityPoolFunding).toEqual({})
	expect(saved.pendingTransactions).toHaveLength(0)
	for (const [id, reward] of [
		[2n, 0n],
		[1n, 1n],
		[3n, 1n],
	] as const) {
		await expect(resolveConsumedTakeover((receipt, ledger) => [takenOverLog(receipt, ledger, 1n, 1n), takenOverLog(receipt, ledger, id, reward)], 'takeOverBatch')).rejects.toThrow('batch transfer evidence')
	}
})

test('an atomic batch expiry requires a proven change to a signed leg', async () => {
	const { intent, receipt } = await securityPoolReceiptIntent('takeOverBatch')
	receipt.status = 'reverted'
	receipt.blockNumber = 123n
	const fixture = securityPoolClient({ acceptedPriceEpoch: 2n })
	receipt.blockHash = fixture.observation.snapshot.blockHash
	expect(await explainTakeoverReceiptExpiry(intent, receipt, [{ client: fixture.client, endpoint: 'https://read.example' }], 1)).toBeUndefined()
	const restored = securityPoolClient({ acceptedPriceEpoch: 2n, liquidationStarted: (args: readonly unknown[], blockNumber?: bigint) => (args[0] === 2n && blockNumber === receipt.blockNumber ? 0n : 100n) })
	expect(await explainTakeoverReceiptExpiry(intent, receipt, [{ client: restored.client, endpoint: 'https://read.example' }], 1)).toBe('Target position is no longer liquidating')
	const updated = securityPoolClient({ acceptedPriceEpoch: 3n })
	expect(await explainTakeoverReceiptExpiry(intent, receipt, [{ client: updated.client, endpoint: 'https://read.example' }], 1)).toBe('Accepted price epoch changed')
})
