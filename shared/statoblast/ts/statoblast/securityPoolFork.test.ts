import { describe, expect, test } from 'bun:test'
import { decodeFunctionData, parseAbi, zeroAddress, type Address, type Hex } from '@zoltar/core-shared/evm/ethereum'
import { buildSecurityPoolForkChoiceRequest, buildSecurityPoolForkPreparationRequest, buildSecurityPoolForkStartRequest, buildSecurityPoolForkFinalizeRequest, loadSecurityPoolForkSnapshot, type SecurityPoolReadClient } from './securityPool.js'
const owner: Address = '0x0000000000000000000000000000000000000001'
const securityPool: Address = '0x0000000000000000000000000000000000000002'
const controller: Address = '0x0000000000000000000000000000000000000003'
const protocol: Address = '0x0000000000000000000000000000000000000004'
const capital: Address = '0x0000000000000000000000000000000000000005'
const hash: Hex = `0x${'11'.repeat(32)}`
const abi = parseAbi([
	'function choose(uint256 source,uint256 outcome,uint256 expectedRep,uint256 expectedCommitment,uint256 deadline) returns (uint256,uint256)',
	'function prepareBranch(uint256 source,uint256 outcome) returns (uint256)',
	'function startBranch(uint256 source,uint256 outcome) returns (uint256)',
	'function activateBranch(uint256 child)',
])
function fixture(overrides: Record<string, unknown> = {}) {
	const calls: { functionName: string; address: Address; blockNumber: bigint }[] = []
	const values: Record<string, unknown> = {
		forkController: controller,
		securityPool,
		zoltar: protocol,
		getForkSchedule: [2n, 1000n, 2000n, 2500n, 3000n],
		forks: [50n, 40n, 30n, 30n, 16n, true, true],
		choices: [7n, true],
		getChildUniverseId: 42n,
		getBranchStatus: [1n, 8n, 7n, 20n, 16n, 10n, zeroAddress, 900n, 0n, false],
		getRepToken: owner,
		underwriterLedger: capital,
		...overrides,
	}
	const client: SecurityPoolReadClient = {
		getChainId: async () => 1,
		getBlock: async () => ({ number: 10n, hash, timestamp: 1_500n }),
		readContract: async p => {
			calls.push({ functionName: p.functionName, address: p.address, blockNumber: p.blockNumber })
			if (!(p.functionName in values)) throw new Error(`Unexpected read ${p.functionName}`)
			return values[p.functionName]
		},
	}
	return { client, calls }
}
describe('bounded security pool fork SDK', () => {
	test('one owner choice and shared activation encode exact identities', () => {
		const base = { owner, controller, universeId: 8n }
		expect(decodeFunctionData({ abi, data: buildSecurityPoolForkChoiceRequest({ ...base, outcomeIndex: 7n, position: { rep: 20n, commitment: 8n }, deadline: 900n }).data })).toEqual({ functionName: 'choose', args: [8n, 7n, 20n, 8n, 900n] })
		expect(decodeFunctionData({ abi, data: buildSecurityPoolForkPreparationRequest({ ...base, outcomeIndex: 7n }).data })).toEqual({ functionName: 'prepareBranch', args: [8n, 7n] })
		expect(decodeFunctionData({ abi, data: buildSecurityPoolForkStartRequest({ ...base, outcomeIndex: 7n }).data })).toEqual({ functionName: 'startBranch', args: [8n, 7n] })
		expect(decodeFunctionData({ abi, data: buildSecurityPoolForkFinalizeRequest({ ...base, universeId: 42n }).data })).toEqual({ functionName: 'activateBranch', args: [42n] })
		expect(() => buildSecurityPoolForkChoiceRequest({ ...base, universeId: 1n << 256n, outcomeIndex: 7n, position: { rep: 20n, commitment: 8n }, deadline: 900n })).toThrow('Universe is out of range.')
	})

	test('reads one chosen branch at a pinned block without owner, question or ancestor history', async () => {
		const { client, calls } = fixture()
		const snapshot = await loadSecurityPoolForkSnapshot({ client, securityPool, owner, universeId: 8n })
		expect(snapshot.phase).toBe('choosing')
		expect(snapshot.branch?.stage).toBe('prepared')
		expect(snapshot.choice).toEqual({ outcomeIndex: 7n, recorded: true })
		expect(snapshot.branch).toMatchObject({ universeId: 42n, underwriterLedger: capital, parentCash: 10n, prepared: true, ready: false })
		expect(snapshot).toMatchObject({ forkTime: 1_000n, choiceDeadline: 2_000n, pricingDeadline: 2_500n, activationDeadline: 3_000n })
		expect(new Set(calls.map(c => c.blockNumber))).toEqual(new Set([10n]))
		expect(calls.filter(c => c.functionName === 'getForkSchedule' || c.functionName === 'getBranchStatus').map(c => c.address)).toEqual([controller, controller])
		expect(calls.length).toBeLessThan(20)
		expect(snapshot.fork).toMatchObject({ chosenCommitment: 16n, frozen: true, migrationPrepared: true })
	})
	test('unprepared arbitrary outcomes do not require child deployment and foreign branches are rejected', async () => {
		const unborn = fixture({ choices: [0n, false], getBranchStatus: [0n, 0n, 0n, 0n, 0n, 0n, zeroAddress, 0n, 0n, false] })
		const snapshot = await loadSecurityPoolForkSnapshot({ client: unborn.client, securityPool, owner, universeId: 8n, outcomeIndex: 2n ** 200n })
		expect(snapshot.branch).toMatchObject({ prepared: false, underwriterLedger: zeroAddress })
		expect(unborn.calls.some(call => call.functionName === 'underwriterLedger')).toBe(false)
		await expect(loadSecurityPoolForkSnapshot({ client: fixture({ getBranchStatus: [1n, 9n, 7n, 0n, 0n, 0n, zeroAddress, 0n, 0n, false] }).client, securityPool, owner, universeId: 8n })).rejects.toThrow('different fork')
		await expect(loadSecurityPoolForkSnapshot({ client: fixture({ securityPool: owner }).client, securityPool, owner, universeId: 8n })).rejects.toThrow('different security pool')
	})
	test('a forked universe whose own branch is not ready yet reports no deadlines', async () => {
		const snapshot = await loadSecurityPoolForkSnapshot({ client: fixture({ getForkSchedule: [0n, 1000n, 0n, 0n, 0n] }).client, securityPool, owner, universeId: 8n })
		expect(snapshot).toMatchObject({ forkTime: 1_000n, choiceDeadline: 0n, pricingDeadline: 0n, activationDeadline: 0n })
	})
	test('malformed deadlines, inconsistent accounting and reorgs fail closed', async () => {
		for (const deadlines of [
			[1000n, 2500n, 3000n],
			[2000n, 2000n, 3000n],
			[2000n, 2500n, 2500n],
		])
			await expect(loadSecurityPoolForkSnapshot({ client: fixture({ getForkSchedule: [2n, 1000n, ...deadlines] }).client, securityPool, owner, universeId: 8n })).rejects.toThrow('deadlines')
		await expect(loadSecurityPoolForkSnapshot({ client: fixture({ forks: [50n, 40n, 30n, 30n, 41n, true, true] }).client, securityPool, owner, universeId: 8n })).rejects.toThrow('accounting')
		for (const phase of [3n, 4n, 5n, 6n]) await expect(loadSecurityPoolForkSnapshot({ client: fixture({ getForkSchedule: [phase, 1000n, 2000n, 2500n, 3000n] }).client, securityPool, owner, universeId: 8n })).rejects.toThrow('phase')
		await expect(loadSecurityPoolForkSnapshot({ client: fixture({ getBranchStatus: [4n, 8n, 7n, 0n, 0n, 0n, zeroAddress, 0n, 0n, false] }).client, securityPool, owner, universeId: 8n })).rejects.toThrow('stage')
		const reorg = fixture()
		reorg.client.getBlock = async p => ({ number: 10n, hash: p?.blockNumber === undefined ? hash : `0x${'22'.repeat(32)}`, timestamp: 1_500n })
		await expect(loadSecurityPoolForkSnapshot({ client: reorg.client, securityPool, owner, universeId: 8n })).rejects.toThrow('changed')
	})
})
