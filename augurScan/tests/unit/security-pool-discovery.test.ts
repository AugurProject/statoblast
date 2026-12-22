import { expect, test } from 'bun:test'
import { discoverSecurityPoolEventDependencies } from '../../src/indexer/security-pool-discovery.ts'
import { encodeFunctionData, getAddress, zeroAddress, type Address } from '../../src/ethereum.ts'
import type { StateRead } from '../../src/snapshots.ts'

const factory = getAddress('0x1111111111111111111111111111111111111111')
const pool = getAddress('0x2222222222222222222222222222222222222222')
const securityPool = getAddress('0x3333333333333333333333333333333333333333')
const controller = getAddress('0x4444444444444444444444444444444444444444')
const capital = getAddress('0x7777777777777777777777777777777777777777')
const settlement = getAddress('0x9999999999999999999999999999999999999999')
const claimLedger = getAddress('0xaAaAaAaaAaAaAaaAaAAAAAAAAaaaAaAaAaaAaaAa')
const reporters = getAddress('0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB')
const index = getAddress('0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC')
const streams = getAddress('0xDDdDddDdDdddDDddDDddDDDDdDdDDdDDdDDDDDDd')
const feed = getAddress('0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE')
const branchOracle = getAddress('0x6666666666666666666666666666666666666666')
const emitter = { address: factory, kind: 'securityPoolFactory', label: 'Question factory', provenance: 'test' }
const event = { name: 'DeployQuestionLedger', status: 'decoded' as const, arguments: { questionLedger: pool, universeId: 0n }, summary: 'Question created' }
// Each read names the contract it must be asked of; `securityPool` and `underwriterLedger` are back-references answered by several components.
const readTargets: Readonly<Record<string, readonly string[]>> = {
	securityPoolOf: [factory],
	factory: [securityPool],
	forkBranchOracle: [factory],
	forkController: [securityPool],
	collateralCustody: [securityPool],
	reporters: [securityPool],
	claimLedger: [settlement],
	universeId: [capital],
	commitmentIndex: [capital],
	feeStreams: [capital],
	originUniverseId: [securityPool],
	securityPool: [controller, capital, settlement, reporters],
	settlementAuthority: [claimLedger],
	underwriterLedger: [securityPool, index, streams],
}
const reader =
	(overrides: Readonly<Record<string, unknown>> = {}): StateRead =>
	async (address, abi, name, args = []) => {
		encodeFunctionData({ abi, functionName: name, args })
		const values: Readonly<Record<string, unknown>> = { securityPoolOf: securityPool, factory, forkBranchOracle: branchOracle, forkController: controller, collateralCustody: settlement, reporters, settlementAuthority: settlement, claimLedger, commitmentIndex: index, feeStreams: streams, universeId: 0n, ...overrides }
		if (name === 'securityPoolOf') expect(args).toEqual([pool])
		expect(readTargets[name]).toContain(address)
		// The claim ledger's authority is the settlement contract; every other back-reference is the security pool.
		if (name === 'securityPool') return overrides['securityPool'] ?? overrides[`securityPool:${address}`] ?? securityPool
		if (name === 'underwriterLedger') return address === securityPool ? (overrides['underwriterLedger'] ?? capital) : (overrides[`underwriterLedger:${address}`] ?? capital)
		if (!(name in values)) throw new Error(`Unexpected discovery read ${name}`)
		return values[name]
	}
const capitalComponents = [
	{ address: capital, kind: 'securityPoolUnderwriterLedger', label: 'Security Pool Underwriter Ledger' },
	{ address: index, kind: 'securityPoolCommitmentIndex', label: 'Capital Commitment Index' },
	{ address: streams, kind: 'securityPoolCapitalFeeStreams', label: 'Capital Fee Streams' },
]

test('question factory deployment discovers authenticated security pool and shared fork controller', async () => {
	expect(await discoverSecurityPoolEventDependencies(emitter, event, reader())).toEqual([
		{ address: securityPool, kind: 'securityPool', label: 'Security Pool' },
		{ address: controller, kind: 'securityPoolForkCoordinator', label: 'Security Pool Fork Coordinator' },
		{ address: branchOracle, kind: 'forkBranchOracle', label: 'Fork Branch Oracle' },
		{ address: settlement, kind: 'securityPoolCollateralCustody', label: 'Security Pool Settlement' },
		{ address: claimLedger, kind: 'securityPoolClaimLedger', label: 'Claim Ledger' },
		{ address: reporters, kind: 'securityPoolReporterLedger', label: 'Security Pool Reporter Ledger' },
		...capitalComponents,
	])
})

for (const [override, value, error] of [
	['forkBranchOracle', zeroAddress, 'fork branch oracle'],
	['collateralCustody', zeroAddress, 'settlement binding'],
	[`securityPool:${settlement}`, pool, 'settlement binding'],
	['claimLedger', zeroAddress, 'claim ledger binding'],
	['settlementAuthority', securityPool, 'claim ledger binding'],
	['reporters', zeroAddress, 'reporter ledger binding'],
	[`securityPool:${reporters}`, pool, 'reporter ledger binding'],
	['commitmentIndex', zeroAddress, 'commitment index binding'],
	[`underwriterLedger:${index}`, pool, 'commitment index binding'],
	['feeStreams', zeroAddress, 'fee streams binding'],
	[`underwriterLedger:${streams}`, pool, 'fee streams binding'],
] as const) {
	test(`rejects an unauthenticated security pool component edge ${override}`, async () => {
		await expect(discoverSecurityPoolEventDependencies(emitter, event, reader({ [override]: value }))).rejects.toThrow(error)
	})
}

test('a shared price feed decision discovers no report contract', async () => {
	const feedEmitter = { ...emitter, address: feed, kind: 'sharedPoolPriceFeed' }
	const read: StateRead = async () => {
		throw new Error('A feed decision must not read chain state')
	}
	for (const name of ['PriceReported', 'PriceReportRejected', 'PriceReportDeferred', 'ReportFundingAssigned']) expect(await discoverSecurityPoolEventDependencies(feedEmitter, { ...event, name, arguments: { reportId: '7' } }, read)).toEqual([])
})

test('rejects an unauthenticated auction fork authority edge', async () => {
	const auction = getAddress('0x5555555555555555555555555555555555555555')
	const values: Readonly<Record<string, unknown>> = { repairAuctions: auction, forkAuthority: pool }
	const read: StateRead = async (address, abi, functionName, args = []) => {
		encodeFunctionData({ abi, functionName, args })
		const targets: Readonly<Record<string, Address>> = { repairAuctions: controller, forkAuthority: auction }
		const target = targets[functionName]
		if (target === undefined) throw new Error(`Unexpected discovery target ${functionName}`)
		expect(address).toBe(target)
		if (!(functionName in values)) throw new Error(`Unexpected discovery read ${functionName}`)
		return values[functionName]
	}
	await expect(discoverSecurityPoolEventDependencies({ ...emitter, address: controller, kind: 'securityPoolForkCoordinator' }, { ...event, name: 'BranchStarted', arguments: { universeId: '2' } }, read)).rejects.toThrow('authority mismatch')
})

test('universe preparation discovers authenticated capital custody', async () => {
	expect(await discoverSecurityPoolEventDependencies({ ...emitter, address: securityPool, kind: 'securityPool' }, { ...event, name: 'UniversePrepared', arguments: { universeId: 0n, underwriterLedger: capital } }, reader())).toEqual(capitalComponents)
})
for (const [name, value] of [
	['underwriterLedger', zeroAddress],
	[`securityPool:${capital}`, pool],
	['universeId', 1n],
] as const) {
	test(`rejects mismatched capital ${name}`, async () => {
		await expect(discoverSecurityPoolEventDependencies({ ...emitter, address: securityPool, kind: 'securityPool' }, { ...event, name: 'UniversePrepared', arguments: { universeId: 0n, underwriterLedger: capital } }, reader({ [name]: value }))).rejects.toThrow('capital')
	})
}

test('a questionless pool deployment discovers every component and the origin capital custody of its one setup transaction', async () => {
	const deployed = { ...event, name: 'SecurityPoolDeployed', arguments: { securityPool, creator: factory } }
	expect(await discoverSecurityPoolEventDependencies(emitter, deployed, reader({ originUniverseId: 0n }))).toEqual([
		{ address: securityPool, kind: 'securityPool', label: 'Security Pool' },
		{ address: controller, kind: 'securityPoolForkCoordinator', label: 'Security Pool Fork Coordinator' },
		{ address: branchOracle, kind: 'forkBranchOracle', label: 'Fork Branch Oracle' },
		{ address: settlement, kind: 'securityPoolCollateralCustody', label: 'Security Pool Settlement' },
		{ address: claimLedger, kind: 'securityPoolClaimLedger', label: 'Claim Ledger' },
		{ address: reporters, kind: 'securityPoolReporterLedger', label: 'Security Pool Reporter Ledger' },
		...capitalComponents,
	])
	await expect(discoverSecurityPoolEventDependencies(emitter, deployed, reader({ originUniverseId: 1n }))).rejects.toThrow('capital binding')
})
