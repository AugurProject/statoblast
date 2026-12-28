import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { settleInterruptedCycle } from '../../src/runtime/scan-cycle.ts'
import { securityPoolClient } from '../support/security-pool-client.ts'
import { expect, test } from 'bun:test'
import { executeSecurityPoolTakeover, refreshSecurityPoolExecution } from '../../src/execution/security-pool-executor.ts'
import { initialRuntimeState } from '../../src/state/operator-state.ts'
import { createWalletClient, createRpcEndpointPool, decodeFunctionData, parseAbiItem, privateKeyToAccount, type Hex } from '@zoltar/bot-shared/ethereum'
import { custom } from '@zoltar/bot-shared/ethereum/rpc-transport'
import { erc20Abi, securityPoolUnderwriterLedgerAbi } from '@zoltar/bot-shared/contracts/abi'
import { mainnet } from '@zoltar/core-shared/evm/ethereum'
import type { submitCall } from '../../src/execution/submit-call.ts'
import { securityPoolObservation, securityPoolSettings, unit } from '../support/security-pool-observation.ts'

const abi = [
	parseAbiItem('function deposit(uint256 amount)'),
	parseAbiItem(
		'function takeOverWithBounds(uint96 id,uint256 commitment,uint256 minimumTakeoverReward,uint256 maximumOwnAttoRep,(uint256 maximumOwnerPrincipal,uint256 maximumOwnerCommitment,uint256 expectedTargetHealthFactorBps,uint256 expectedAcceptedPriceEpoch,bool expectedSourceQueued,uint64 liquidationEpoch) bounds) returns (uint96)',
	),
] as const
const confirmed: Hex = `0x${'1'.repeat(64)}`
function fixture() {
	const observation = securityPoolObservation()
	const settings = securityPoolSettings()
	settings.runtime.execute = true
	const account = privateKeyToAccount(`0x${'01'.repeat(32)}`)
	observation.snapshot.owner = account.address
	const wallet = createWalletClient({
		chain: mainnet,
		account,
		transport: custom({
			request: async () => {
				throw new Error('Unexpected network operation')
			},
		}),
	})
	const state = initialRuntimeState(false, account.address, 1)
	state.securityPoolScopes = [observation.nextScope]
	const pool = createRpcEndpointPool(['https://read.example'])
	const calls: Parameters<typeof submitCall>[4][] = []
	let allowance = 0n
	let refreshes = 0
	let mutate = () => {}
	const refresh: typeof refreshSecurityPoolExecution = async () => {
		refreshes++
		if (refreshes > 1) mutate()
		return { observation, totalPrincipal: observation.snapshot.ownerPrincipalAttoRep, allowance }
	}
	const submit: typeof submitCall = async (_wallet, _settings, _state, _pool, call) => {
		await call.preSubmit?.()
		await call.preSubmit?.()
		calls.push(call)
		return confirmed
	}
	const run = async () => {
		refreshes = 0
		await executeSecurityPoolTakeover(wallet, settings, state, pool, observation, 1n, async () => true, { refresh, submit })
	}
	return {
		observation,
		wallet,
		pool,
		settings,
		state,
		calls,
		run,
		setAllowance: (value: bigint) => {
			allowance = value
		},
		setMutation: (value: () => void) => {
			mutate = value
		},
	}
}

test('a free cut does not submit a transaction or consume owner funding even with another target', async () => {
	const f = fixture()
	const first = f.observation.positions[0]
	if (first === undefined) throw new Error('Fixture position missing')
	first.rep = 100n * unit
	f.observation.positions.push({ ...first, id: 2n })
	f.observation.snapshot.totalCommitmentRawCollateral = 200n * unit
	f.observation.snapshot.demandRawCollateral = 195n * unit
	await expect(f.run()).rejects.toThrow('Removing unbacked commitment restores target health')
	expect(f.calls).toHaveLength(0)
})

test('approval can proceed when the price expires during funding', async () => {
	const f = fixture()
	f.observation.snapshot.priceValidUntil = f.observation.snapshot.timestamp + 1n
	await f.run()
	expect(f.calls).toHaveLength(1)
})

test('security pool lifecycle needs only REP approval, deposit and bounded acquisition without ETH funding', async () => {
	const fixtureValue = fixture()
	await fixtureValue.run()
	const first = fixtureValue.calls[0]
	if (first === undefined) throw new Error('Missing approval')
	expect(decodeFunctionData({ abi: erc20Abi, data: first.data })).toEqual({ functionName: 'approve', args: [fixtureValue.observation.snapshot.underwriterLedger, 157_500_000_000_000_000_000n] })
	expect(fixtureValue.calls).toHaveLength(1)
	fixtureValue.setAllowance(1000n * unit)
	await fixtureValue.run()
	const second = fixtureValue.calls[1]
	if (second === undefined) throw new Error('Missing deposit')
	expect(decodeFunctionData({ abi, data: second.data })).toMatchObject({ functionName: 'deposit', args: [15_000_021_575_342_465_758n] })
	fixtureValue.observation.snapshot.ownerPrincipalAttoRep = 15_000_021_575_342_465_758n
	fixtureValue.observation.snapshot.ownerAccount.freeAttoRep = 15_000_021_575_342_465_758n
	await fixtureValue.run()
	const third = fixtureValue.calls[2]
	if (third === undefined) throw new Error('Missing acquisition')
	expect(decodeFunctionData({ abi, data: third.data })).toMatchObject({
		functionName: 'takeOverWithBounds',
		args: [1n, 17_142_857_142_857_142_858n, (11_999_978_424_657_534_244n * 99n) / 100n, 15_000_021_575_342_465_758n, { maximumOwnerPrincipal: 1000n * unit, maximumOwnerCommitment: 1000n * unit, expectedTargetHealthFactorBps: 15_000n, expectedAcceptedPriceEpoch: 3n, expectedSourceQueued: false, liquidationEpoch: 1n }],
	})
	expect(fixtureValue.calls).toHaveLength(3)
})

test('post-approval revalidation rejects deteriorated collateral, stale price epoch, or policy changes before signing', async () => {
	const changed = fixture()
	changed.setMutation(() => {
		changed.observation.snapshot.ownerAccount.targetHealthFactorBps = 10_000n
	})
	await expect(changed.run()).rejects.toThrow('health target')
	expect(changed.calls).toHaveLength(0)
	const epoch = fixture()
	epoch.setMutation(() => {
		epoch.observation.acceptedPriceEpoch++
	})
	await expect(epoch.run()).rejects.toThrow('epoch changed')
	expect(epoch.calls).toHaveLength(0)
	const stopped = fixture()
	stopped.settings.securityPoolPolicy.allowFundedTakeovers = false
	await expect(stopped.run()).rejects.toThrow('disabled')
	expect(stopped.calls).toHaveLength(0)
	const recovery = fixture()
	recovery.state.pendingTransactions.push({
		hash: `0x${'ab'.repeat(32)}`,
		kind: 'deposit',
		label: 'Pending deposit',
		maxBlockNumber: 120n,
		mode: 'public',
		nonce: 1n,
		receiptExpectation: { type: 'transaction' },
		requiresMarketEvidence: false,
		sender: recovery.observation.snapshot.owner,
		serializedTransaction: '0x',
		submissionBlock: 1n,
	})
	await expect(recovery.run()).rejects.toThrow('recovery')
	expect(recovery.calls).toHaveLength(0)
})

test('ordinary security pool opportunity drift is classified for retry without submission', async () => {
	const changed = fixture()
	changed.setMutation(() => {
		changed.observation.snapshot.ownerAccount.targetHealthFactorBps = 10_000n
	})
	const error = await changed.run().then(
		() => undefined,
		error => error,
	)
	expect(error?.name).toBe('SecurityPoolOpportunityExpired')
	expect(changed.calls).toHaveLength(0)
})

test('runtime retries a healed target without pausing settings or creating an intent', async () => {
	const changed = fixture()
	const directory = await mkdtemp(join(tmpdir(), 'security-pool-expired-'))
	changed.settings.runtime.stateFile = join(directory, 'state.json')
	changed.settings.runtime.once = false
	changed.settings.paused = false
	changed.setMutation(() => {
		const position = changed.observation.positions[0]
		if (position === undefined) throw new Error('Missing fixture target')
		position.maxHealthyPrice = changed.observation.snapshot.liquidationPrice
		position.liquidationStarted = 0n
	})
	try {
		const error = await changed.run().then(
			() => undefined,
			error => error,
		)
		expect(error?.name).toBe('SecurityPoolOpportunityExpired')
		expect(await settleInterruptedCycle({ settings: changed.settings }, { state: changed.state, shutdown: { isRequested: () => false } }, error)).toBe(false)
		expect(changed.settings.paused).toBe(false)
		expect(changed.state.paused).toBe(false)
		expect(changed.state.status).toBe('running')
		expect(changed.calls).toHaveLength(0)
		expect(changed.state.pendingTransactions).toHaveLength(0)
		// Authentication and quorum faults must still reach the persistent safety-pause path.
		expect(await settleInterruptedCycle({ settings: changed.settings }, { state: changed.state, shutdown: { isRequested: () => false } }, new Error('Security pool runtime mismatch'))).toBeUndefined()
	} finally {
		await rm(directory, { recursive: true, force: true })
	}
})

test('security pool final refresh reads one agreed height across staggered RPC heads', async () => {
	const f = fixture()
	const fixtures = [securityPoolClient({ allowance: 0n }), securityPoolClient({ allowance: 0n })]
	f.settings.connectivity.rpcQuorum = 2
	const readers = fixtures.map((fixtureValue, index) => ({
		endpoint: `https://rpc${index}.example`,
		client: new Proxy(fixtureValue.client, {
			get(target, property) {
				if (property === 'getBlock')
					return async (parameters?: { blockNumber?: bigint }) => {
						const number = parameters?.blockNumber ?? (index === 0 ? 124n : 123n)
						return { number, hash: fixtureValue.observation.snapshot.blockHash, timestamp: 3700n }
					}
				return Reflect.get(target, property, target)
			},
		}),
	}))
	const result = await refreshSecurityPoolExecution(f.wallet, f.settings, f.state.securityPoolScopes, f.pool, f.observation, 1n, readers)
	expect(result.observation.snapshot.blockNumber).toBe(123n)
	for (const fixtureValue of fixtures) expect(fixtureValue.reads.every(read => read.blockNumber === 123n)).toBe(true)
})

test('virtual winner takeover uses the bid API and rejects materialization or identity drift before funding', async () => {
	const f = fixture()
	const position = f.observation.positions[0]
	if (position === undefined) throw new Error('Fixture target missing')
	const target = { auction: f.observation.snapshot.securityPool, bidId: 44n, bidder: position.owner }
	position.auctionTarget = target
	position.id = 44n
	f.observation.snapshot.ownerPrincipalAttoRep = 100n * unit
	f.observation.snapshot.ownerAccount.freeAttoRep = 100n * unit
	const refresh: typeof refreshSecurityPoolExecution = async () => ({ observation: f.observation, totalPrincipal: 100n * unit, allowance: 0n })
	const submit: typeof submitCall = async (_wallet, _settings, _state, _pool, call) => {
		await call.preSubmit?.()
		f.calls.push(call)
		return confirmed
	}
	await executeSecurityPoolTakeover(f.wallet, f.settings, f.state, f.pool, f.observation, target, async () => true, { refresh, submit })
	const call = f.calls[0]
	if (call === undefined) throw new Error('Missing auction takeover')
	expect(decodeFunctionData({ abi: securityPoolUnderwriterLedgerAbi, data: call.data })).toMatchObject({
		functionName: 'takeOverRepairAuctionBid',
		args: [44n, 17_142_857_142_857_142_858n, (11_999_978_424_657_534_244n * 99n) / 100n, 100n * unit, { maximumOwnerPrincipal: 1000n * unit, maximumOwnerCommitment: 1000n * unit, expectedTargetHealthFactorBps: 15_000n, expectedAcceptedPriceEpoch: 3n, expectedSourceQueued: false, liquidationEpoch: 1n }],
	})
	expect(call.label).toContain('auction bid 44')
	delete position.auctionTarget
	await expect(call.preSubmit?.()).rejects.toThrow('target position is missing')
})

test('final refresh rejects a block replacement during action-specific reads', async () => {
	const f = fixture()
	const source = securityPoolClient({ allowance: 0n })
	const client = new Proxy(source.client, {
		get(target, property) {
			if (property === 'getBlock') return async () => ({ number: 123n, hash: source.reads.some(read => read.functionName === 'allowance') ? `0x${'99'.repeat(32)}` : source.observation.snapshot.blockHash, timestamp: 3700n })
			return Reflect.get(target, property, target)
		},
	})
	await expect(refreshSecurityPoolExecution(f.wallet, f.settings, f.state.securityPoolScopes, f.pool, f.observation, 1n, [{ endpoint: 'https://rpc.example', client }])).rejects.toThrow('snapshot was replaced')
})

test('final refresh needs unanimous future fees but always checks current state and allowance', async () => {
	const f = fixture()
	f.settings.connectivity.rpcQuorum = 2
	const { timestamp, demandRawCollateral: demand } = f.observation.snapshot
	const reader = (endpoint: string, income?: bigint, allowance = 0n) => {
		const start = timestamp + 720n
		const scheduledDemand =
			income === undefined
				? undefined
				: new Map([
						[start, demand],
						[start + 31_536_000n, demand - income],
					])
		return { endpoint, client: securityPoolClient({ allowance, scheduledDemand }).client }
	}
	const refresh = (...readers: ReturnType<typeof reader>[]) => refreshSecurityPoolExecution(f.wallet, f.settings, f.state.securityPoolScopes, f.pool, f.observation, 1n, readers)
	const a = reader('a', 5n)
	const b = reader('b', 5n)
	const missing = reader('c')
	expect((await refresh(a, b)).observation.holdingFees.projection?.scheduledRawCollateral).toBe(5n)
	for (const readers of [
		[a, missing],
		[missing, a],
		[a, b, missing],
		[a, reader('b', 6n)],
	]) {
		expect((await refresh(...readers)).observation.holdingFees.projection).toBeUndefined()
	}
	await expect(refresh(a, reader('b', undefined, 1n))).rejects.toThrow('RPC disagreement')
})
