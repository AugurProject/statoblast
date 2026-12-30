import { expect, mock, test } from 'bun:test'
import { manifestContractSetChanged } from '../../src/database.ts'
import { type Address, type Hex, RpcError } from '../../src/ethereum.ts'
import { findContractDeploymentBlock, findManifestContractDeployment, logScanCursorUpdates, manifestChangeRequiresFullReplay, manifestReplayAncestor, planDeploymentAwareLogScan, planManifestBackfill } from '../../src/indexer.ts'
import { contractDeploymentCandidateFrom, contractDeploymentScanDue, deploymentReadBudget, readHistoricalCodeWithPermanentFallback, runNetworkLifecycle } from '../../src/indexer-runtime.ts'
import { RpcQueueSaturatedError } from '../../src/rpc-request-queue.ts'
import { unixSecondsToDate } from '../../src/time.ts'
import type { ContractMetadata } from '../../src/types.ts'
import { RpcRequestError } from '../support/provider-errors.ts'

const address = '0x1000000000000000000000000000000000000001' as const

test('detects manifest contract replacements independently of ordering and address casing', () => {
	const replacement = '0x2000000000000000000000000000000000000002' as const
	expect(
		manifestContractSetChanged(
			[
				[address, 'Zoltar', 'zoltar'],
				[replacement, 'Oracle', 'openOracle'],
			],
			[
				{ address: replacement.toUpperCase(), label: 'Oracle', kind: 'openOracle' },
				{ address, label: 'Zoltar', kind: 'zoltar' },
			],
		),
	).toBe(false)
	expect(manifestContractSetChanged([[replacement, 'Zoltar', 'zoltar']], [{ address, label: 'Zoltar', kind: 'zoltar' }])).toBe(true)
	expect(manifestContractSetChanged([[address, 'Zoltar v2', 'zoltar']], [{ address, label: 'Zoltar', kind: 'zoltar' }])).toBe(true)
})

test('treats an earlier explicit deployment boundary as a manifest history change', async () => {
	const storedContract = {
		address,
		label: 'OpenOracle',
		kind: 'openOracle',
		provenance: 'manifest',
		configuredDeploymentBlock: 75n,
		deploymentBlock: 75n,
		deploymentBlockExact: true,
	} satisfies ContractMetadata
	const configured = [[address, storedContract.label, storedContract.kind, 50n]] as const
	expect(manifestContractSetChanged(configured, [storedContract])).toBe(true)
	expect(
		await manifestChangeRequiresFullReplay(
			configured,
			new Map([[address.toLowerCase(), storedContract]]),
			new Map([[address.toLowerCase(), { contractAddress: address, startBlock: 75n, lastRetrievedBlock: 100n }]]),
			100n,
			0n,
			0n,
			mock(async () => undefined),
		),
	).toBe(true)
})

test('finds the first block containing contract code and distinguishes a bounded result', async () => {
	expect(await findContractDeploymentBlock(0n, 100n, async block => (block >= 42n ? '0x01' : undefined))).toEqual({ block: 42n, exact: true })
	expect(await findContractDeploymentBlock(50n, 100n, async () => '0x01')).toEqual({ block: 50n, exact: false })
	expect(await findContractDeploymentBlock(50n, 100n, async block => (block >= 51n ? '0x01' : undefined), true)).toEqual({ block: 51n, exact: true })
	expect(await findContractDeploymentBlock(0n, 100n, async () => undefined)).toBeUndefined()
	expect(await findContractDeploymentBlock(0n, 0n, async () => '0x01')).toBeUndefined()
	expect(await findContractDeploymentBlock(0n, 100n, async () => '0x01')).toBeUndefined()
})

test('does not treat pruned historical state as absent contract code', async () => {
	const checkedBlocks: bigint[] = []
	await expect(
		findContractDeploymentBlock(1n, 100n, async block => {
			checkedBlocks.push(block)
			if (block <= 50n) throw new RpcRequestError({ body: {}, error: { code: -32603, message: `state at block #${block} is pruned` }, url: '' })
			return block >= 70n ? '0x01' : undefined
		}),
	).rejects.toThrow('state at block #1 is pruned')
	expect(checkedBlocks).toEqual([100n, 1n])
})

test('propagates pruned manifest deployment history for state-floor rediscovery', async () => {
	const failures: unknown[] = []
	await expect(
		findManifestContractDeployment(
			address,
			1n,
			100n,
			false,
			async (_candidate, block) => {
				if (block === 1n) throw new RpcError('state at block #1 is pruned', { code: -32603, shortMessage: 'state at block #1 is pruned' })
				return '0x01'
			},
			5_000,
			Date.now,
			error => failures.push(error),
		),
	).rejects.toThrow('state at block #1 is pruned')
	expect(failures).toEqual([])
})

test('plans log scans from each contract deployment boundary and omits contracts without code', async () => {
	const deployed = { address, label: 'Deployed', kind: 'openOracle', provenance: 'manifest', deploymentCheckedBlock: 49n } satisfies ContractMetadata
	const absent = {
		address: '0x2000000000000000000000000000000000000002',
		label: 'Absent',
		kind: 'zoltar',
		provenance: 'manifest',
	} satisfies ContractMetadata
	const checkedBlocks: bigint[] = []
	const plan = await planDeploymentAwareLogScan(
		[deployed, absent],
		50n,
		100n,
		0n,
		async (candidate, block) => {
			checkedBlocks.push(block)
			return candidate === address && block >= 75n ? '0x01' : undefined
		},
		async block => unixSecondsToDate(block),
	)
	expect(plan.inputs).toEqual([{ address, fromBlock: 75n, startBlock: 75n }])
	expect(plan.observations).toEqual([
		{ contractAddress: address, checkedBlock: 100n, deployment: { block: 75n, exact: true, timestamp: new Date(75_000) } },
		{ contractAddress: absent.address, checkedBlock: 100n },
	])
	expect(checkedBlocks).not.toContain(49n)
})

test('retries deployment planning from a newly discovered moving state floor', async () => {
	const contract = { address, label: 'Later deployment', kind: 'openOracle', provenance: 'manifest' } satisfies ContractMetadata
	const reads: bigint[] = []
	const failures: unknown[] = []
	const codeAt = async (_address: Address, block: bigint): Promise<Hex | undefined> => {
		reads.push(block)
		if (block < 12n) throw new RpcError(`state at block #${block} is pruned`, { code: -32603, shortMessage: `state at block #${block} is pruned` })
		return block >= 13n ? '0x01' : undefined
	}
	await expect(
		planDeploymentAwareLogScan(
			[contract],
			10n,
			13n,
			10n,
			codeAt,
			async () => new Date(0),
			(_contract, error) => failures.push(error),
			new Set(),
			10n,
		),
	).rejects.toThrow('state at block #10 is pruned')
	const plan = await planDeploymentAwareLogScan(
		[contract],
		10n,
		13n,
		10n,
		codeAt,
		async () => new Date(0),
		(_contract, error) => failures.push(error),
		new Set(),
		12n,
	)
	expect(reads).toEqual([13n, 10n, 13n, 12n])
	expect(failures).toEqual([])
	expect(plan).toEqual({
		inputs: [{ address, fromBlock: 13n, startBlock: 13n }],
		observations: [{ contractAddress: address, checkedBlock: 13n, deployment: { block: 13n, exact: true, timestamp: new Date(0) } }],
	})
	expect(
		await planDeploymentAwareLogScan(
			[contract],
			10n,
			50n,
			10n,
			async () => {
				throw new Error('A segment below the moving state floor must not read code')
			},
			async () => new Date(0),
			undefined,
			new Set(),
			100n,
		),
	).toEqual({ inputs: [{ address, fromBlock: 10n, startBlock: 10n }], observations: [] })
})

test('settles concurrent deployment workers and prioritizes a delayed pruned-state boundary', async () => {
	const delayedAddress = '0x2000000000000000000000000000000000000002'
	const ordinary = new Error('temporary provider failure')
	const pruned = new RpcError('state at block #10 is pruned', { code: -32603, shortMessage: 'state at block #10 is pruned' })
	await expect(
		planDeploymentAwareLogScan(
			[
				{ address, label: 'Ordinary failure', kind: 'openOracle', provenance: 'manifest' },
				{ address: delayedAddress, label: 'Delayed pruning', kind: 'zoltar', provenance: 'manifest' },
			],
			10n,
			100n,
			10n,
			async candidate => {
				if (candidate === address) throw ordinary
				await Promise.resolve()
				throw pruned
			},
			async () => new Date(0),
		),
	).rejects.toBe(pruned)
})

test('keeps an inexact state-derived deployment observation from narrowing log coverage', async () => {
	const contract = { address, label: 'Pre-floor deployment', kind: 'openOracle', provenance: 'manifest' } satisfies ContractMetadata
	const plan = await planDeploymentAwareLogScan(
		[contract],
		10n,
		100n,
		10n,
		async () => '0x01',
		async () => new Date(0),
		undefined,
		new Set(),
		50n,
	)
	expect(plan).toEqual({
		inputs: [{ address, fromBlock: 10n, startBlock: 10n }],
		observations: [{ contractAddress: address, checkedBlock: 100n, deployment: { block: 50n, exact: false, timestamp: new Date(0) } }],
	})
	const persisted = { ...contract, deploymentBlock: 50n, deploymentBlockExact: false, deploymentCheckedBlock: 100n } satisfies ContractMetadata
	expect(
		await planDeploymentAwareLogScan(
			[persisted],
			101n,
			110n,
			10n,
			async () => '0x01',
			async () => new Date(0),
			undefined,
			new Set(),
			50n,
		),
	).toEqual({
		inputs: [{ address, fromBlock: 101n, startBlock: 10n }],
		observations: [{ contractAddress: address, checkedBlock: 110n, deployment: { block: 50n, exact: false, timestamp: new Date(0) } }],
	})
})

test('falls back to complete scanning when historical contract code is unavailable', async () => {
	const contract = { address, label: 'Unresolved', kind: 'openOracle', provenance: 'manifest' } satisfies ContractMetadata
	const failures: unknown[] = []
	const plan = await planDeploymentAwareLogScan(
		[contract],
		50n,
		100n,
		0n,
		async () => {
			throw new Error('archive unavailable')
		},
		async () => new Date(0),
		(_contract, error) => failures.push(error),
	)
	expect(plan).toEqual({ inputs: [{ address, fromBlock: 50n, startBlock: 0n }], observations: [] })
	expect(failures).toHaveLength(1)
})

test('reuses a known historical-code limitation without repeating deployment reads', async () => {
	const contract = { address, label: 'Unresolved', kind: 'openOracle', provenance: 'manifest' } satisfies ContractMetadata
	const plan = await planDeploymentAwareLogScan(
		[contract],
		50n,
		100n,
		0n,
		async () => {
			throw new Error('historical code should not be retried')
		},
		async () => new Date(0),
		undefined,
		new Set([address.toLowerCase()]),
	)
	expect(plan).toEqual({ inputs: [{ address, fromBlock: 50n, startBlock: 0n }], observations: [] })
})

test('does not claim log coverage before the active retrievable boundary', async () => {
	const contract = {
		address,
		deploymentBlock: 25n,
		deploymentBlockExact: true,
		label: 'Older contract',
		kind: 'openOracle',
		provenance: 'manifest',
	} satisfies ContractMetadata
	const plan = await planDeploymentAwareLogScan(
		[contract],
		50n,
		100n,
		42n,
		async () => {
			throw new Error('Known deployment should not read code')
		},
		async () => new Date(0),
	)
	expect(plan).toEqual({ inputs: [{ address, fromBlock: 50n, startBlock: 42n }], observations: [] })
})

test('conservatively scans an unknown contract when only the recovered floor block is available', async () => {
	const contract = { address, label: 'Unknown at floor', kind: 'openOracle', provenance: 'manifest' } satisfies ContractMetadata
	const plan = await planDeploymentAwareLogScan(
		[contract],
		42n,
		42n,
		42n,
		async () => {
			throw new Error('A single floor block should not be used for deployment detection')
		},
		async () => new Date(0),
	)
	expect(plan).toEqual({ inputs: [{ address, fromBlock: 42n, startBlock: 42n }], observations: [] })
	expect(logScanCursorUpdates(new Map([[address.toLowerCase(), contract]]), plan.inputs, 42n, 42n)).toEqual([{ contractAddress: address, startBlock: 42n, lastRetrievedBlock: 42n }])
})

test('stores retained dynamic contract coverage from the active retrievable floor', async () => {
	const contract = {
		address,
		discoveryBlock: 25n,
		discoveryTxHash: `0x${'12'.repeat(32)}`,
		label: 'Retained pool',
		kind: 'questionLedger',
		provenance: 'Factory.DeployQuestionLedger',
	} satisfies ContractMetadata
	const plan = await planDeploymentAwareLogScan(
		[contract],
		50n,
		100n,
		42n,
		async () => {
			throw new Error('Retained discovery should not read historical code')
		},
		async () => new Date(0),
		undefined,
		new Set([address.toLowerCase()]),
	)
	expect(plan).toEqual({ inputs: [{ address, fromBlock: 50n, startBlock: 42n }], observations: [] })
	expect(logScanCursorUpdates(new Map([[address.toLowerCase(), contract]]), plan.inputs, 100n, 42n)).toEqual([{ contractAddress: address, startBlock: 42n, lastRetrievedBlock: 100n }])
})

test('keeps a pruned candidate eligible while its provider state floor is rediscovered', async () => {
	const availableAddress = '0x2000000000000000000000000000000000000002'
	const unavailable = { address, label: 'Unavailable', kind: 'openOracle', provenance: 'manifest' } satisfies ContractMetadata
	const available = { address: availableAddress, label: 'Available', kind: 'zoltar', provenance: 'manifest' } satisfies ContractMetadata
	const historicalCodeUnavailable = new Set<string>()
	const pruned = new RpcError('state at block #1 is pruned', { code: -32603, shortMessage: 'state at block #1 is pruned' })
	const reads: string[] = []
	const first = contractDeploymentCandidateFrom([unavailable, available], historicalCodeUnavailable)
	expect(first).toBe(unavailable)
	await expect(
		readHistoricalCodeWithPermanentFallback(
			async () => {
				reads.push(first?.address ?? '')
				throw pruned
			},
			() => historicalCodeUnavailable.add(unavailable.address.toLowerCase()),
		),
	).rejects.toBe(pruned)
	expect(historicalCodeUnavailable).toEqual(new Set())
	const second = contractDeploymentCandidateFrom([unavailable, available], historicalCodeUnavailable)
	expect(second).toBe(unavailable)
	expect(
		await readHistoricalCodeWithPermanentFallback(
			async () => {
				reads.push(available.address)
				return '0x01'
			},
			() => {},
		),
	).toEqual({
		status: 'success',
		value: '0x01',
	})
	expect(reads).toEqual([address, availableAddress])
	expect(contractDeploymentCandidateFrom([unavailable], historicalCodeUnavailable)).toBe(unavailable)
	await expect(
		readHistoricalCodeWithPermanentFallback(
			async () => {
				throw new RpcError('temporary transport failure')
			},
			() => historicalCodeUnavailable.add(availableAddress.toLowerCase()),
		),
	).rejects.toThrow('temporary transport failure')
	expect(historicalCodeUnavailable.has(availableAddress.toLowerCase())).toBeFalse()
})

test('keeps a periodically refreshed candidate eligible when its deployment timestamp read fails', async () => {
	const candidate = { address, label: 'Available', kind: 'openOracle', provenance: 'manifest' } satisfies ContractMetadata
	const historicalCodeUnavailable = new Set<string>()
	const timestampFailure = new RpcError('archive unavailable', { code: -32601 })
	const historicalRead = await readHistoricalCodeWithPermanentFallback(
		async () => ({ block: 42n, exact: true }),
		() => historicalCodeUnavailable.add(candidate.address.toLowerCase()),
	)

	expect(historicalRead.status).toBe('success')
	await expect(
		(async () => {
			if (historicalRead.status !== 'success') throw new Error('Expected successful bytecode discovery')
			await Promise.reject(timestampFailure)
		})(),
	).rejects.toBe(timestampFailure)
	expect(historicalCodeUnavailable.has(candidate.address.toLowerCase())).toBeFalse()
	expect(contractDeploymentCandidateFrom([candidate], historicalCodeUnavailable)).toBe(candidate)
})

test('propagates rate limits instead of broadening the deployment-aware log scan', async () => {
	const contract = { address, label: 'Unresolved', kind: 'openOracle', provenance: 'manifest' } satisfies ContractMetadata
	const rateLimit = new Error('RPC method failed', { cause: new RpcError('HTTP 429 while calling eth_getCode', { code: 429 }) })
	const failures: unknown[] = []

	await expect(
		planDeploymentAwareLogScan(
			[contract],
			50n,
			100n,
			0n,
			async () => {
				throw rateLimit
			},
			async () => new Date(0),
			(_contract, error) => failures.push(error),
		),
	).rejects.toBe(rateLimit)
	expect(failures).toEqual([])
})

test('propagates unexpected deployment detection errors instead of hiding them with a broad scan', async () => {
	const contract = { address, label: 'Unresolved', kind: 'openOracle', provenance: 'manifest' } satisfies ContractMetadata
	for (const failure of [new RpcError('Malformed JSON-RPC response while calling eth_getCode'), new RpcError('state data unavailable')]) {
		const failures: unknown[] = []
		await expect(
			planDeploymentAwareLogScan(
				[contract],
				50n,
				100n,
				0n,
				async () => {
					throw failure
				},
				async () => new Date(0),
				(_contract, error) => failures.push(error),
			),
		).rejects.toBe(failure)
		expect(failures).toEqual([])
	}
})

test('propagates deployment timestamp failures instead of treating them as code capability failures', async () => {
	const contract = { address, label: 'Unresolved', kind: 'openOracle', provenance: 'manifest' } satisfies ContractMetadata
	const timestampFailure = new Error('archive unavailable')
	const failures: unknown[] = []

	await expect(
		planDeploymentAwareLogScan(
			[contract],
			50n,
			100n,
			0n,
			async (_candidate, block) => (block >= 42n ? '0x01' : undefined),
			async () => {
				throw timestampFailure
			},
			(_contract, error) => failures.push(error),
		),
	).rejects.toBe(timestampFailure)
	expect(failures).toEqual([])
})

test('propagates wrapped queue saturation instead of falling back during deployment detection', async () => {
	const contract = { address, label: 'Unresolved', kind: 'openOracle', provenance: 'manifest' } satisfies ContractMetadata
	const saturation = new RpcQueueSaturatedError({ active: 5, highWaterMark: 100, maximumPending: 100, pending: 100, saturationCount: 1 })
	const wrapped = new Error('contract read failed', { cause: saturation })
	const failures: unknown[] = []

	await expect(
		planDeploymentAwareLogScan(
			[contract],
			50n,
			100n,
			0n,
			async () => {
				throw wrapped
			},
			async () => new Date(0),
			(_contract, error) => failures.push(error),
		),
	).rejects.toBe(wrapped)
	expect(failures).toEqual([])

	const controller = new AbortController()
	const messages: string[] = []
	await runNetworkLifecycle({
		verify: async () => {},
		poll: async () => {
			throw wrapped
		},
		failure: async message => {
			messages.push(message)
			controller.abort()
		},
		intervalMs: 1,
		signal: controller.signal,
	})
	expect(messages).toEqual(['RPC queue saturated; retrying'])
})

test('plans a manifest backfill from a newly added contract deployment', async () => {
	const contract = { address, label: 'New manifest source', kind: 'openOracle', provenance: 'manifest' } satisfies ContractMetadata
	const contracts = new Map([[address.toLowerCase(), contract]])
	const detected: bigint[] = []
	expect(
		await planManifestBackfill([[address, contract.label, contract.kind]], contracts, new Map(), 100n, 0n, async (_address, startBlock, checkpoint) => {
			detected.push(startBlock, checkpoint)
			return { block: 75n, exact: true }
		}),
	).toBe(75n)
	expect(detected).toEqual([0n, 100n])
})

test('preserves available log history when a manifest deployment bound is inexact', async () => {
	const contract = { address, label: 'New manifest source', kind: 'openOracle', provenance: 'manifest' } satisfies ContractMetadata
	expect(await planManifestBackfill([[address, contract.label, contract.kind]], new Map([[address.toLowerCase(), contract]]), new Map(), 100n, 10n, async () => ({ block: 50n, exact: false }), 10n)).toBe(10n)
})

test('does not trust a persisted inexact deployment as a manifest log floor', async () => {
	const contract = {
		address,
		deploymentBlock: 50n,
		deploymentBlockExact: false,
		deploymentCheckedBlock: 100n,
		label: 'Persisted inexact source',
		kind: 'openOracle',
		provenance: 'manifest',
	} satisfies ContractMetadata
	expect(await planManifestBackfill([[address, contract.label, contract.kind]], new Map([[address.toLowerCase(), contract]]), new Map([[address.toLowerCase(), { contractAddress: address, startBlock: 50n, lastRetrievedBlock: 100n }]]), 100n, 10n, async () => ({ block: 50n, exact: false }), 10n)).toBe(10n)
})

test('uses explicit manifest deployment blocks and resumes partial contract coverage', async () => {
	const contract = { address, label: 'New manifest source', kind: 'openOracle', provenance: 'manifest' } satisfies ContractMetadata
	const contracts = new Map([[address.toLowerCase(), contract]])
	const detection = mock(async () => ({ block: 90n, exact: true }))
	expect(await planManifestBackfill([[address, contract.label, contract.kind, 75n]], contracts, new Map([[address.toLowerCase(), { contractAddress: address, startBlock: 75n, lastRetrievedBlock: 80n }]]), 100n, 0n, detection)).toBe(81n)
	expect(detection).not.toHaveBeenCalled()
})

test('resumes a pre-boundary manifest contract from the active retrievable floor', async () => {
	const contract = { address, label: 'Pre-boundary source', kind: 'openOracle', provenance: 'manifest' } satisfies ContractMetadata
	const detection = mock(async () => ({ block: 50n, exact: true }))
	expect(await planManifestBackfill([[address, contract.label, contract.kind, 50n]], new Map([[address.toLowerCase(), contract]]), new Map([[address.toLowerCase(), { contractAddress: address, startBlock: 75n, lastRetrievedBlock: 80n }]]), 100n, 0n, detection, 75n)).toBe(81n)
	expect(detection).not.toHaveBeenCalled()
})

test('backfills when an exact manifest boundary moves earlier than a complete cursor', async () => {
	const contract = { address, label: 'Promoted manifest source', kind: 'openOracle', provenance: 'manifest' } satisfies ContractMetadata
	expect(
		await planManifestBackfill(
			[[address, contract.label, contract.kind, 50n]],
			new Map([[address.toLowerCase(), contract]]),
			new Map([[address.toLowerCase(), { contractAddress: address, startBlock: 75n, lastRetrievedBlock: 100n }]]),
			100n,
			0n,
			mock(async () => undefined),
		),
	).toBe(50n)
})

test('backfills a newly configured token because it changes historical market filters', async () => {
	const tokenAddress = '0x3000000000000000000000000000000000000003'
	for (const kind of ['reputationToken', 'usdc'] as const) {
		const contract = { address: tokenAddress, label: kind, kind, provenance: 'manifest' } satisfies ContractMetadata
		expect(
			await planManifestBackfill(
				[[tokenAddress, contract.label, contract.kind, 70n]],
				new Map([[tokenAddress, contract]]),
				new Map(),
				100n,
				0n,
				mock(async () => undefined),
			),
		).toBe(70n)
	}
})

test('requires a rebuild when newly tracked history predates the stored index start', () => {
	expect(() => manifestReplayAncestor(50n, 75n)).toThrow('deployment block 50 predates the stored index start 75')
	expect(manifestReplayAncestor(75n, 75n)).toBe(-1n)
	expect(manifestReplayAncestor(80n, 75n)).toBe(79n)
})

test('clamps newly added manifest history to the stored coverage floor', async () => {
	const replacement = '0x2000000000000000000000000000000000000002' as const
	const storedContract = { address, label: 'Zoltar', kind: 'zoltar', provenance: 'manifest' } satisfies ContractMetadata
	const storedContracts = new Map([[address.toLowerCase(), storedContract]])
	const cursors = new Map([[address.toLowerCase(), { contractAddress: address, startBlock: 75n, lastRetrievedBlock: 100n }]])
	expect(
		await manifestChangeRequiresFullReplay(
			[
				[address, storedContract.label, storedContract.kind],
				[replacement, 'OpenOracle v2', 'openOracle'],
			],
			storedContracts,
			cursors,
			100n,
			0n,
			75n,
			async candidate => ({ block: candidate === replacement ? 50n : 75n, exact: true }),
		),
	).toBe(true)
	expect(
		await manifestChangeRequiresFullReplay(
			[
				[address, storedContract.label, storedContract.kind],
				[replacement, 'OpenOracle v2', 'openOracle'],
			],
			storedContracts,
			cursors,
			100n,
			0n,
			75n,
			async candidate => ({ block: candidate === replacement ? 80n : 75n, exact: true }),
		),
	).toBe(true)
	const storedHelper = new Map([[address.toLowerCase(), { address, label: 'Multicall3', kind: 'multicall3', provenance: 'manifest' } satisfies ContractMetadata]])
	expect(
		await manifestChangeRequiresFullReplay([[address, 'OpenOracle', 'openOracle']], storedHelper, new Map(), 100n, 0n, 75n, async () => ({
			block: 50n,
			exact: true,
		})),
	).toBe(true)
	const inexactStoredHelper = new Map([
		[
			address.toLowerCase(),
			{
				address,
				label: 'Multicall3',
				kind: 'multicall3',
				provenance: 'manifest',
				deploymentBlock: 75n,
				deploymentBlockExact: false,
				deploymentCheckedBlock: 100n,
			} satisfies ContractMetadata,
		],
	])
	const searches: Array<{ start: bigint; knownAbsent: boolean }> = []
	expect(
		await manifestChangeRequiresFullReplay([[address, 'OpenOracle', 'openOracle']], inexactStoredHelper, new Map(), 100n, 0n, 75n, async (_candidate, start, _checkpoint, knownAbsent) => {
			searches.push({ start, knownAbsent })
			return { block: 50n, exact: true }
		}),
	).toBe(true)
	expect(searches).toEqual([{ start: 75n, knownAbsent: false }])
	const promotedDiscovery = new Map([
		[
			address.toLowerCase(),
			{
				address,
				label: 'Discovered pool',
				kind: 'questionLedger',
				provenance: 'Factory.DeployQuestionLedger',
				deploymentBlock: 75n,
				deploymentBlockExact: false,
				deploymentCheckedBlock: 100n,
			} satisfies ContractMetadata,
		],
	])
	const promotionSearches: bigint[] = []
	expect(
		await manifestChangeRequiresFullReplay([[address, 'Promoted pool', 'questionLedger']], promotedDiscovery, new Map([[address.toLowerCase(), { contractAddress: address, startBlock: 75n, lastRetrievedBlock: 100n }]]), 100n, 0n, 75n, async (_candidate, start) => {
			promotionSearches.push(start)
			return { block: 50n, exact: true }
		}),
	).toBe(true)
	expect(promotionSearches).toEqual([75n])
})

test('gives each manifest deployment search an independent read budget', async () => {
	let now = 0
	const codeAt = async (_candidate: Address, block: bigint) => {
		now += 2
		return block === 1n ? '0x01' : undefined
	}
	const first = await findManifestContractDeployment(address, 0n, 1n, false, codeAt, 5, () => now)
	const second = await findManifestContractDeployment('0x2000000000000000000000000000000000000002', 0n, 1n, false, codeAt, 5, () => now)
	expect(first).toEqual({ block: 1n, exact: true })
	expect(second).toEqual({ block: 1n, exact: true })
	expect(now).toBe(8)
})

test('tracks filtered token coverage from the replay start', async () => {
	const tokenAddress = '0x3000000000000000000000000000000000000003'
	const helperAddress = '0x4000000000000000000000000000000000000004'
	const contracts = new Map<string, ContractMetadata>([
		[tokenAddress, { address: tokenAddress, label: 'REP', kind: 'reputationToken', provenance: 'manifest' }],
		[helperAddress, { address: helperAddress, label: 'Multicall3', kind: 'multicall3', provenance: 'manifest' }],
	])
	const updates = logScanCursorUpdates(contracts, [], 100n, 0n, 70n)
	expect(updates).toEqual([{ contractAddress: tokenAddress, startBlock: 70n, lastRetrievedBlock: 100n }])
	const cursor = updates[0]
	if (cursor === undefined) throw new Error('Expected REP filter coverage cursor')
	expect(
		await planManifestBackfill(
			[[tokenAddress, 'REP', 'reputationToken', 50n]],
			contracts,
			new Map([[tokenAddress, cursor]]),
			100n,
			0n,
			mock(async () => undefined),
		),
	).toBe(50n)
})

test('does not rewind for covered, future, absent, or non-activity manifest contracts', async () => {
	const absentAddress = '0x2000000000000000000000000000000000000002'
	const helperAddress = '0x3000000000000000000000000000000000000003'
	const contracts = new Map<string, ContractMetadata>([
		[address.toLowerCase(), { address, label: 'Covered', kind: 'openOracle', provenance: 'manifest' }],
		[absentAddress, { address: absentAddress, label: 'Absent', kind: 'zoltar', provenance: 'manifest' }],
		[helperAddress, { address: helperAddress, label: 'Multicall3', kind: 'multicall3', provenance: 'manifest' }],
	])
	const cursors = new Map([[address.toLowerCase(), { contractAddress: address, startBlock: 75n, lastRetrievedBlock: 100n }]])
	const detection = mock(async (candidate: Address) => (candidate.toLowerCase() === absentAddress ? undefined : { block: 75n, exact: true }))
	expect(
		await planManifestBackfill(
			[
				[address, 'Covered', 'openOracle'],
				[absentAddress, 'Absent', 'zoltar'],
				[helperAddress, 'Multicall3', 'multicall3'],
				['0x4000000000000000000000000000000000000004', 'Future', 'zoltar', 101n],
			],
			contracts,
			cursors,
			100n,
			0n,
			detection,
		),
	).toBeUndefined()
	expect(detection).toHaveBeenCalledTimes(2)
})

test('bounds optional contract deployment history reads to their shared budget', async () => {
	let now = 0
	const readWithinBudget = deploymentReadBudget(10, () => now)
	expect(
		await readWithinBudget(async () => {
			now += 6
			return 'first'
		}),
	).toBe('first')
	await expect(
		readWithinBudget(async () => {
			now += 5
			return 'second'
		}),
	).rejects.toMatchObject({ name: 'TimeoutError' })
	expect(contractDeploymentScanDue(undefined, 1_000)).toBe(true)
	expect(contractDeploymentScanDue(1_000, 60_999)).toBe(false)
	expect(contractDeploymentScanDue(1_000, 61_000)).toBe(true)
})
