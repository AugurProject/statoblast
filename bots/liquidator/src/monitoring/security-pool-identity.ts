import { securityPoolRuntimeIdentities } from '@zoltar/bot-shared/contracts/abi'
import { encodeAbiParameters, getAddress, parseAbiItem, type Address, type Hex } from '@zoltar/bot-shared/ethereum'
import { verifyRuntimeIdentity } from '@zoltar/bot-shared/monitoring/runtime-identity'
import { addressCloneBindings, boundCloneImplementation, capitalCloneBindings, feeStreamsCloneBindings, securityPoolCloneConfiguration, type SecurityPoolCapitalSnapshot } from '@zoltar/statoblast-shared/statoblast/securityPool'
import type { ReadClient } from './read-client.ts'

const links = [
	parseAbiItem('function forkAuthority() view returns (address)'),
	parseAbiItem('function zoltar() view returns (address)'),
	parseAbiItem('function securityPool() view returns (address)'),
	parseAbiItem('function underwriterLedger() view returns (address)'),
	parseAbiItem('function implementation() view returns (address)'),
	parseAbiItem('function claimLedger() view returns (address)'),
	parseAbiItem('function collateralCustody() view returns (address)'),
	parseAbiItem('function reporters() view returns (address)'),
	parseAbiItem('function forkController() view returns (address)'),
	parseAbiItem('function feeStreams() view returns (address)'),
	parseAbiItem('function underwriterOperationsDelegate() view returns (address)'),
	parseAbiItem('function collateralToken() view returns (address)'),
] as const
const poolConfiguration = [
	parseAbiItem('function originUniverseId() view returns (uint248)'),
	parseAbiItem('function statoblastSecurityMultiplierBps() view returns (uint256)'),
	parseAbiItem('function minimumCommitmentRawCollateral() view returns (uint256)'),
	parseAbiItem('function minimumOutcomeRate() view returns (uint256)'),
	parseAbiItem('function purchaseFeePeriod() view returns (uint48)'),
	parseAbiItem('function resolutionFeePeriod() view returns (uint48)'),
] as const

type RuntimeName = keyof typeof securityPoolRuntimeIdentities

/** Every security pool module is a clone of a shared implementation with the pool's bindings appended. Authenticate each implementation and the exact bindings before trusting returned links. */
export async function verifySecurityPoolCustody(client: ReadClient, snapshot: SecurityPoolCapitalSnapshot, protocol: Address) {
	const blockNumber = snapshot.blockNumber
	const readAddress = async (address: Address, functionName: string) => {
		const value = await client.readContract({ address, abi: links, functionName, blockNumber })
		if (typeof value !== 'string') throw new Error(`Invalid security pool ${functionName} address`)
		return getAddress(value)
	}
	const readUint = async (functionName: string) => {
		const value = await client.readContract({ address: snapshot.securityPool, abi: poolConfiguration, functionName, blockNumber })
		if (typeof value !== 'bigint') throw new Error(`Invalid security pool ${functionName}`)
		return value
	}
	const readPeriod = async (functionName: string) => {
		const value = await client.readContract({ address: snapshot.securityPool, abi: poolConfiguration, functionName, blockNumber })
		if (typeof value !== 'number' && typeof value !== 'bigint') throw new Error(`Invalid security pool ${functionName}`)
		return value
	}
	const verifyCode = async (address: Address, name: RuntimeName) => verifyRuntimeIdentity(await client.getCode({ address, blockNumber }), securityPoolRuntimeIdentities[name], name)
	const verifyClone = async (address: Address, name: RuntimeName, bindings: Hex) => {
		await verifyCode(boundCloneImplementation(await client.getCode({ address, blockNumber }), bindings, name), name)
	}
	const verifyDelegate = async (address: Address, name: RuntimeName) => {
		await verifyCode(address, name)
		if ((await readAddress(address, 'implementation')) !== address) throw new Error(`${name} belongs to another authority`)
	}
	// The pool is a clone of the security pool implementation that binds its configuration; the factory authenticates that configuration.
	await verifyClone(snapshot.securityPool, 'SecurityPool', securityPoolCloneConfiguration(await client.getCode({ address: snapshot.securityPool, blockNumber })))
	const [settlement, reporters, fork, collateralToken, originUniverseId, securityMultiplierBps, minimumCommitmentRawCollateral, minimumOutcomeRate] = await Promise.all([
		readAddress(snapshot.securityPool, 'collateralCustody'),
		readAddress(snapshot.securityPool, 'reporters'),
		readAddress(snapshot.securityPool, 'forkController'),
		readAddress(snapshot.securityPool, 'collateralToken'),
		readUint('originUniverseId'),
		readUint('statoblastSecurityMultiplierBps'),
		readUint('minimumCommitmentRawCollateral'),
		readUint('minimumOutcomeRate'),
	])
	const [purchaseFeePeriod, resolutionFeePeriod] = await Promise.all([readPeriod('purchaseFeePeriod'), readPeriod('resolutionFeePeriod')])
	const [fees, underwriterOperationsDelegate, claimLedger, capitalSettlement, forkAuthority] = await Promise.all([
		readAddress(snapshot.underwriterLedger, 'feeStreams'),
		readAddress(snapshot.underwriterLedger, 'underwriterOperationsDelegate'),
		readAddress(settlement, 'claimLedger'),
		readAddress(snapshot.underwriterLedger, 'collateralCustody'),
		readAddress(snapshot.underwriterLedger, 'forkAuthority'),
	])
	if (capitalSettlement !== settlement) throw new Error('Underwriter ledger uses another settlement authority')
	if (forkAuthority !== fork) throw new Error('Underwriter ledger uses another fork authority')
	const pool = snapshot.securityPool
	const capitalBindings = capitalCloneBindings({ universeId: snapshot.universeId, repToken: snapshot.repToken, securityPool: pool, zoltar: protocol, securityMultiplierBps, minimumCommitmentRawCollateral, underwriterOperationsDelegate, settlementAuthority: settlement, forkAuthority: fork })
	const ledgerBindings = addressCloneBindings(snapshot.underwriterLedger)
	await Promise.all([
		verifyClone(snapshot.underwriterLedger, 'SecurityPoolUnderwriterLedger', capitalBindings),
		verifyClone(snapshot.commitmentIndex, 'SecurityPoolCommitmentIndex', ledgerBindings),
		verifyClone(fees, 'SecurityPoolCapitalFeeStreams', feeStreamsCloneBindings({ underwriterLedger: snapshot.underwriterLedger, purchaseFeePeriod, resolutionFeePeriod })),
		verifyClone(settlement, 'SecurityPoolCollateralCustody', encodeAbiParameters([{ type: 'address' }, { type: 'address' }], [pool, collateralToken])),
		verifyClone(claimLedger, 'SecurityPoolClaimLedger', encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [settlement, minimumOutcomeRate])),
		verifyClone(reporters, 'SecurityPoolReporterLedger', encodeAbiParameters([{ type: 'address' }, { type: 'address' }], [pool, protocol])),
		verifyClone(fork, 'SecurityPoolForkCoordinator', encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint248' }], [pool, protocol, originUniverseId])),
		verifyDelegate(underwriterOperationsDelegate, 'SecurityPoolUnderwriterOperationsDelegate'),
	])
}
