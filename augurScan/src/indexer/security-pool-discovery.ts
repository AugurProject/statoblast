import { abiForKind } from '../abi-catalog.ts'
import { securityPoolComponentKinds } from '../contract-discovery.ts'
import { getAddress, zeroAddress, type AbiValue, type Address } from '../ethereum.ts'
import type { StateRead } from '../snapshots.ts'
import type { ContractMetadata, DecodedRecord } from '../types.ts'
import type { SystemContractKind } from '../system-interfaces.ts'

type Discovery = Omit<ContractMetadata, 'provenance'>

const component = (name: keyof typeof securityPoolComponentKinds, address: Address): Discovery => ({ address, ...securityPoolComponentKinds[name] })

/**
 * Follow immutable custody edges from canonical factory events, universe preparations and branch starts. Every edge is read at the event's block and, except for the shared fork branch oracle, checked in the reverse direction, so an
 * address is registered only when the component names the contract that named it.
 */
export async function discoverSecurityPoolEventDependencies(emitter: ContractMetadata, decoded: DecodedRecord, read: StateRead): Promise<readonly Discovery[]> {
	if (decoded.status !== 'decoded') return []
	const emitterAddress = getAddress(emitter.address)
	const call = async (address: Address, kind: SystemContractKind, name: string, args: readonly AbiValue[] = []) => {
		const abi = abiForKind(kind)
		if (abi === undefined) throw new Error(`Missing security pool discovery ABI ${kind}`)
		return await read(address, abi, name, args)
	}
	const address = (value: unknown): Address => {
		if (typeof value !== 'string') throw new Error('Security pool discovery returned an invalid address')
		return getAddress(value)
	}
	const universeArgument = (value: unknown) => {
		if ((typeof value !== 'string' && typeof value !== 'bigint') || !/^\d+$/.test(String(value)) || BigInt(value) >= 2n ** 256n) throw new Error('Security pool capital discovery is missing its universe')
		return BigInt(value)
	}
	const discoverCapital = async (securityPool: Address, universe: bigint): Promise<readonly Discovery[]> => {
		const capital = address(await call(securityPool, 'securityPool', 'underwriterLedger', [universe]))
		if (capital === zeroAddress || address(await call(capital, 'securityPoolUnderwriterLedger', 'securityPool')) !== securityPool || (await call(capital, 'securityPoolUnderwriterLedger', 'universeId')) !== universe) throw new Error('Security pool capital binding mismatch')
		if (decoded.name === 'UniversePrepared' && address(decoded.arguments?.['underwriterLedger']) !== capital) throw new Error('Security pool capital event mismatch')
		// The ledger holds the tokens; its commitment index and its fee streams, which vest purchase and resolution fees, only account for them and emit nothing.
		const index = address(await call(capital, 'securityPoolUnderwriterLedger', 'commitmentIndex'))
		if (index === zeroAddress || address(await call(index, 'securityPoolCommitmentIndex', 'underwriterLedger')) !== capital) throw new Error('Security pool capital commitment index binding mismatch')
		const streams = address(await call(capital, 'securityPoolUnderwriterLedger', 'feeStreams'))
		if (streams === zeroAddress || address(await call(streams, 'securityPoolCapitalFeeStreams', 'underwriterLedger')) !== capital) throw new Error('Security pool capital fee streams binding mismatch')
		return [component('underwriterLedger', capital), component('commitmentIndex', index), component('feeStreams', streams)]
	}
	const discoverSettlement = async (securityPool: Address) => {
		const settlement = address(await call(securityPool, 'securityPool', 'collateralCustody'))
		if (settlement === zeroAddress || address(await call(settlement, 'securityPoolCollateralCustody', 'securityPool')) !== securityPool) throw new Error('Security pool settlement binding mismatch')
		const claimLedger = address(await call(settlement, 'securityPoolCollateralCustody', 'claimLedger'))
		if (claimLedger === zeroAddress || address(await call(claimLedger, 'securityPoolClaimLedger', 'settlementAuthority')) !== settlement) throw new Error('Security pool claim ledger binding mismatch')
		return [component('settlement', settlement), component('claimLedger', claimLedger)]
	}
	const discoverReporters = async (securityPool: Address) => {
		const reporters = address(await call(securityPool, 'securityPool', 'reporters'))
		if (reporters === zeroAddress || address(await call(reporters, 'securityPoolReporterLedger', 'securityPool')) !== securityPool) throw new Error('Security pool reporter ledger binding mismatch')
		return component('reporterLedger', reporters)
	}
	const discoverController = async (securityPool: Address) => {
		const controller = address(await call(securityPool, 'securityPool', 'forkController'))
		if (controller === zeroAddress || address(await call(controller, 'securityPoolForkCoordinator', 'securityPool')) !== securityPool) throw new Error('Security pool fork controller binding mismatch')
		return component('forkCoordinator', controller)
	}
	// The factory creates one oracle for the branches of every fork. The oracle knows no pool or factory, so only the factory's immutable names it.
	const discoverForkBranchOracle = async () => {
		const oracle = address(await call(emitterAddress, 'securityPoolFactory', 'forkBranchOracle'))
		if (oracle === zeroAddress) throw new Error('Factory is missing its fork branch oracle')
		return component('forkBranchOracle', oracle)
	}
	if (emitter.kind === 'securityPoolFactory' && (decoded.name === 'SecurityPoolDeployed' || decoded.name === 'DeployQuestionLedger')) {
		const deployment = decoded.name === 'SecurityPoolDeployed'
		const securityPool = deployment ? address(decoded.arguments?.['securityPool']) : address(await call(emitterAddress, 'securityPoolFactory', 'securityPoolOf', [address(decoded.arguments?.['questionLedger'])]))
		if (securityPool === zeroAddress) throw new Error('Factory event is missing its security pool binding')
		if (address(await call(securityPool, 'securityPool', 'factory')) !== emitterAddress) throw new Error('Security pool factory binding mismatch')
		// The factory creates and initializes the pool in one transaction, so every module and the origin capital
		// ledger exist at the deployment block. The same reads recover the binding when scanning starts later.
		const capitalUniverse = universeArgument(deployment ? await call(securityPool, 'securityPool', 'originUniverseId') : decoded.arguments?.['universeId'])
		return [component('securityPool', securityPool), await discoverController(securityPool), await discoverForkBranchOracle(), ...(await discoverSettlement(securityPool)), await discoverReporters(securityPool), ...(await discoverCapital(securityPool, capitalUniverse))]
	}
	if (emitter.kind === 'securityPool' && decoded.name === 'UniversePrepared') return await discoverCapital(emitterAddress, universeArgument(decoded.arguments?.['universeId']))
	if (emitter.kind === 'securityPoolForkCoordinator' && decoded.name === 'BranchStarted') {
		const universe = decoded.arguments?.['universeId']
		if ((typeof universe !== 'string' && typeof universe !== 'bigint') || !/^\d+$/.test(String(universe))) throw new Error('Branch start is missing its universe')
		const auction = address(await call(emitterAddress, 'securityPoolForkCoordinator', 'repairAuctions', [BigInt(universe)]))
		if (auction === zeroAddress) return []
		if (address(await call(auction, 'securityPoolRepairAuction', 'forkAuthority')) !== emitterAddress) throw new Error('Branch auction authority mismatch')
		return [component('securityPoolRepairAuction', auction)]
	}
	return []
}
