import { capitalPoolStateFixture, capitalOwnerStateFixture } from '../../../../tooling/testing/capitalLensFixture.js'
import { addressCloneBindings, boundCloneRuntimeCode, capitalCloneBindings, feeStreamsCloneBindings, repairAuctionCloneBindings, SECURITY_POOL_BINDING_WORDS } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { readFileSync } from 'node:fs'
import { encodeAbiParameters, getAddress, createPublicClient, zeroAddress, type Address, type Hex } from '@zoltar/bot-shared/ethereum'
import { custom } from '@zoltar/bot-shared/ethereum/rpc-transport'
import { chainFor } from '../../src/monitoring/operator-chain.ts'
import { securityPoolObservation, securityPoolSettings, targetAddress } from './security-pool-observation.ts'

const contractSourcePaths: Readonly<Record<string, string>> = {
	SecurityPool: 'contracts/statoblast/securityPool/SecurityPool.sol',
	SecurityPoolUnderwriterLedger: 'contracts/statoblast/securityPool/capital/SecurityPoolUnderwriterLedger.sol',
	SecurityPoolCommitmentIndex: 'contracts/statoblast/securityPool/commitments/SecurityPoolCommitmentIndex.sol',
	SecurityPoolCapitalFeeStreams: 'contracts/statoblast/securityPool/capital/SecurityPoolCapitalFeeStreams.sol',
	SecurityPoolCollateralCustody: 'contracts/statoblast/securityPool/settlement/SecurityPoolCollateralCustody.sol',
	SecurityPoolClaimLedger: 'contracts/statoblast/securityPool/settlement/SecurityPoolClaimLedger.sol',
	SecurityPoolReporterLedger: 'contracts/statoblast/securityPool/reporting/SecurityPoolReporterLedger.sol',
	SecurityPoolForkCoordinator: 'contracts/statoblast/securityPool/fork/SecurityPoolForkCoordinator.sol',
	SecurityPoolUnderwriterOperationsDelegate: 'contracts/statoblast/securityPool/capital/SecurityPoolUnderwriterOperationsDelegate.sol',
	SecurityPoolRepairAuction: 'contracts/statoblast/securityPool/repair/SecurityPoolRepairAuction.sol',
	Multicall3: 'contracts/statoblast/Multicall3.sol',
}

export function securityPoolClient(overrides: Record<string, unknown> = {}) {
	const settings = securityPoolSettings()
	const observation = securityPoolObservation()
	const snapshot = observation.snapshot
	const names = [
		'SecurityPool',
		'SecurityPoolUnderwriterLedger',
		'SecurityPoolCommitmentIndex',
		'SecurityPoolCapitalFeeStreams',
		'SecurityPoolCollateralCustody',
		'SecurityPoolClaimLedger',
		'SecurityPoolReporterLedger',
		'SecurityPoolForkCoordinator',
		'SecurityPoolUnderwriterOperationsDelegate',
		'SecurityPoolRepairAuction',
	]
	const modules = new Map(names.map((name, index) => [name, index === 0 ? snapshot.securityPool : getAddress(`0x${(256 + index).toString(16).padStart(40, '0')}`)]))
	const module = (name: string) => {
		const address = modules.get(name)
		if (address === undefined) throw new Error('Fixture module missing')
		return address
	}
	snapshot.underwriterLedger = module('SecurityPoolUnderwriterLedger')
	snapshot.commitmentIndex = module('SecurityPoolCommitmentIndex')
	const raw: unknown = JSON.parse(readFileSync(new URL('../../../../solidity/artifacts/Contracts.json', import.meta.url), 'utf8'))
	if (typeof raw !== 'object' || raw === null) throw new Error('Fixture artifacts missing')
	const contracts: unknown = Reflect.get(raw, 'contracts')
	if (typeof contracts !== 'object' || contracts === null) throw new Error('Fixture contracts missing')
	const codes = new Map(
		[...modules].map(([name, address]) => {
			const sourcePath = contractSourcePaths[name]
			if (sourcePath === undefined) throw new Error(`Missing source path for ${name}`)
			const source: unknown = Reflect.get(contracts, sourcePath)
			if (typeof source !== 'object' || source === null) throw new Error(`Fixture artifact missing ${name}`)
			const artifact: unknown = Reflect.get(source, name)
			if (typeof artifact !== 'object' || artifact === null) throw new Error('Fixture artifact invalid')
			const evm: unknown = Reflect.get(artifact, 'evm')
			if (typeof evm !== 'object' || evm === null) throw new Error('Fixture EVM artifact invalid')
			const deployed: unknown = Reflect.get(evm, 'deployedBytecode')
			if (typeof deployed !== 'object' || deployed === null) throw new Error('Fixture runtime invalid')
			return [address, `0x${String(Reflect.get(deployed, 'object'))}`]
		}),
	)
	const setClone = (address: Address, implementation: Address, bindings: Hex) => {
		const runtime = codes.get(address)
		if (runtime === undefined) throw new Error('Fixture clone implementation missing')
		codes.set(implementation, runtime)
		codes.set(address, boundCloneRuntimeCode(implementation, bindings))
	}
	const implementation = (index: number) => getAddress(`0x${(170 + index).toString(16).padStart(40, '0')}`)
	const pool = snapshot.securityPool
	const protocol = settings.deployment.zoltar
	const securityMultiplierBps = 13_000n
	const word = (type: string, value: Address | bigint) => encodeAbiParameters([{ type }], [value]).slice(2)
	setClone(
		snapshot.underwriterLedger,
		implementation(0),
		capitalCloneBindings({
			universeId: snapshot.universeId,
			repToken: snapshot.repToken,
			securityPool: pool,
			zoltar: protocol,
			securityMultiplierBps,
			minimumCommitmentRawCollateral: snapshot.economics.minimumCommitmentRawCollateral,
			underwriterOperationsDelegate: module('SecurityPoolUnderwriterOperationsDelegate'),
			settlementAuthority: module('SecurityPoolCollateralCustody'),
			forkAuthority: module('SecurityPoolForkCoordinator'),
		}),
	)
	setClone(snapshot.commitmentIndex, implementation(1), addressCloneBindings(snapshot.underwriterLedger))
	// The pool itself is a clone of the security pool implementation that binds its configuration.
	setClone(pool, implementation(20), `0x${'00'.repeat(SECURITY_POOL_BINDING_WORDS * 32)}`)
	setClone(module('SecurityPoolCapitalFeeStreams'), implementation(2), feeStreamsCloneBindings({ underwriterLedger: snapshot.underwriterLedger, purchaseFeePeriod: snapshot.economics.purchaseFeePeriod, resolutionFeePeriod: snapshot.economics.resolutionFeePeriod }))
	setClone(module('SecurityPoolCollateralCustody'), implementation(3), `0x${word('address', pool)}${word('address', settings.deployment.weth)}`)
	setClone(module('SecurityPoolClaimLedger'), implementation(4), `0x${word('address', module('SecurityPoolCollateralCustody'))}${word('uint256', snapshot.economics.minimumOutcomeRate)}`)
	setClone(module('SecurityPoolReporterLedger'), implementation(5), `0x${word('address', pool)}${word('address', protocol)}`)
	setClone(module('SecurityPoolForkCoordinator'), implementation(7), `0x${word('address', pool)}${word('address', protocol)}${word('uint256', 0n)}`)
	const auctionTerms = { closesAt: 1_000n, inventoryAttoRep: 2_000n, shortfallRawCollateral: 30n }
	setClone(
		module('SecurityPoolRepairAuction'),
		implementation(9),
		repairAuctionCloneBindings({
			forkAuthority: module('SecurityPoolForkCoordinator'),
			securityPool: pool,
			universeId: snapshot.universeId,
			...auctionTerms,
			underwriterLedger: snapshot.underwriterLedger,
			collateralToken: settings.deployment.weth,
			minimumCommitmentRawCollateral: snapshot.economics.minimumCommitmentRawCollateral,
			securityMultiplierBps,
		}),
	)
	const reads: { address: string; functionName: string; blockNumber?: bigint; args?: readonly unknown[] }[] = []
	const values: Record<string, unknown> = {
		collateralToken: settings.deployment.weth,
		factory: settings.deployment.securityPoolFactory,
		zoltar: settings.deployment.zoltar,
		securityPoolFactory: settings.deployment.securityPoolFactory,
		isSecurityPool: (args: readonly unknown[]) => typeof args[0] === 'string' && getAddress(args[0]) === snapshot.securityPool,
		parent: '0x0000000000000000000000000000000000000000',
		originUniverseId: 0n,
		underwriterLedger: snapshot.underwriterLedger,
		statoblastSecurityMultiplierBps: securityMultiplierBps,
		collateralCustody: module('SecurityPoolCollateralCustody'),
		claimLedger: module('SecurityPoolClaimLedger'),
		reporters: module('SecurityPoolReporterLedger'),
		forkController: module('SecurityPoolForkCoordinator'),
		forkAuthority: module('SecurityPoolForkCoordinator'),
		feeStreams: module('SecurityPoolCapitalFeeStreams'),
		underwriterOperationsDelegate: module('SecurityPoolUnderwriterOperationsDelegate'),
		repairAuctions: '0x0000000000000000000000000000000000000000',
		...auctionTerms,
		bidderBidCount: 0n,
		unclaimedRepairAuctionBids: 0n,
		unclaimedAuctionPosition: ['0x0000000000000000000000000000000000000000', 0n, 0n, 0n, 0n, 0n, 0n, 0n],
		priceFeed: snapshot.priceFeed,
		pendingReportId: 0n,
		sponsorOperationReport: 0n,
		...snapshot.economics,
		minimumOutcomeExchangeRate: 1n,
		repToken: snapshot.repToken,
		commitmentIndex: snapshot.commitmentIndex,
		acceptedPrice: snapshot.acceptedPrice,
		conservativePrice: snapshot.conservativePrice,
		liquidationPrice: snapshot.liquidationPrice,
		acceptedExposureLimitRawCollateral: snapshot.oracleExposureLimitRawCollateral,
		securityMultiplierBps: snapshot.securityMultiplierBps,
		priceValidUntil: snapshot.priceValidUntil,
		isPriceValid: true,
		demandRawCollateral: snapshot.demandRawCollateral,
		availableMintCapacity: snapshot.availableMintCapacityRawCollateral,
		totalFreeAttoRep: 0n,
		frozen: false,
		importing: false,
		forkChoiceExported: false,
		ownerAccount: snapshot.ownerAccount,
		lens: snapshot.underwriterLedger,
		ownerCollateral: [0n, 0n, 0n],
		totals: [snapshot.totalPledgedAttoRep, snapshot.totalCommitmentRawCollateral, 0n],
		getForkTime: 0n,
		getForkChoiceDeadline: 0n,
		getForkRecapitalizationDeadline: 0n,
		securityPool: snapshot.securityPool,
		universeId: 0n,
		getRepToken: snapshot.repToken,
		acceptedPriceEpoch: observation.acceptedPriceEpoch,
		latestObservationEpoch: observation.acceptedPriceEpoch,
		lastPositionId: 1n,
		balanceOf: observation.walletRep,
		liquidationTerms: [snapshot.liquidationPrice, snapshot.conservativePrice, snapshot.totalCommitmentRawCollateral - snapshot.demandRawCollateral, snapshot.timestamp - 100n, 0n, zeroAddress, 0n, 1n, 1n],
		liquidationStarted: 100n,
		repairSource: ([, named]: readonly unknown[]) => ({ epoch: named }),
		takeoverRewardPaidAttoRep: 0n,
		liquidationElapsed: snapshot.timestamp - 100n,
		accountOf: { owner: targetAddress, queued: false, rep: 99n * 10n ** 18n, commitment: snapshot.totalCommitmentRawCollateral, maxHealthyPrice: 1n, feesRawCollateral: 0n, targetCommitment: 0n },
		...overrides,
	}
	const network = createPublicClient({
		chain: chainFor(settings),
		transport: custom({
			request: async () => {
				throw new Error('Unexpected network request')
			},
		}),
	})
	const client = new Proxy(network, {
		get(target, property) {
			if (property === 'multicall')
				return async (parameters: { contracts: readonly { address: string; functionName: string }[]; blockNumber: bigint; allowFailure: boolean; timestampOverride?: bigint }) => {
					// `maturedDemand` gives the demand of final questions that a reserving checkpoint releases at a block.
					const matured = values['maturedDemand']
					const released = typeof matured === 'function' ? matured(parameters.blockNumber) : 0n
					if (parameters.blockNumber !== snapshot.blockNumber && parameters.contracts.some(call => call.functionName === 'tryExecuteReduction')) {
						const stored = 10n ** 30n
						return [undefined, stored, undefined, stored - released]
					}
					if (parameters.allowFailure || parameters.blockNumber !== snapshot.blockNumber) throw new Error('Expected pinned required multicall')
					let checkpointed = false
					let reserved = false
					return parameters.contracts.map(call => {
						reads.push({ ...call, blockNumber: parameters.blockNumber })
						if (call.functionName === 'checkpoint') {
							checkpointed = true
							return undefined
						}
						if (call.functionName === 'tryExecuteReduction') {
							if (values['getForkTime'] !== 0n) throw new Error('Capital universe inactive')
							checkpointed = true
							reserved = true
							return undefined
						}
						if (reserved && released > 0n && call.functionName === 'liquidationTerms') return values['reserved:liquidationTerms'] ?? values['liquidationTerms']
						if (parameters.timestampOverride !== undefined && values['scheduledDemand'] instanceof Map) {
							if (call.functionName === 'getCurrentBlockTimestamp') return parameters.timestampOverride
							if (call.functionName === 'demandRawCollateral' && checkpointed) return values['scheduledDemand'].get(parameters.timestampOverride)
						}
						if (call.functionName === 'feeTimestamp') {
							const projected = values['projected:feeTimestamp']
							return Array.isArray(projected) ? projected[checkpointed ? 1 : 0] : snapshot.timestamp
						}
						const value = values[`projected:${call.functionName}`] ?? values[call.functionName]
						return reserved && call.functionName === 'demandRawCollateral' && typeof value === 'bigint' ? value - released : value
					})
				}
			if (property === 'simulateContract')
				return async (parameters: { gasPrice?: bigint }) => {
					if (values['recoveryAllowed'] !== true) throw new Error('Base fee too high')
					if (parameters.gasPrice !== values['baseFeePerGas']) throw new Error('Recovery simulation lost the pinned BASEFEE')
					return { result: undefined }
				}
			if (property === 'getChainId') return async () => 1
			if (property === 'getBlock') return async () => ({ number: snapshot.blockNumber, hash: snapshot.blockHash, timestamp: snapshot.timestamp, baseFeePerGas: values['baseFeePerGas'] ?? 0n })
			if (property === 'getCode') return async (parameters: { address: string }) => codes.get(getAddress(parameters.address))
			if (property === 'getBalance') return async () => observation.walletAttoEth
			if (property === 'readContract')
				return async (parameters: { address: string; functionName: string; blockNumber?: bigint; args?: readonly unknown[] }) => {
					reads.push(parameters)
					if (parameters.functionName === 'underwriterLedger' && [snapshot.commitmentIndex, module('SecurityPoolCapitalFeeStreams')].includes(getAddress(parameters.address))) return snapshot.underwriterLedger
					if (parameters.functionName === 'securityPool') {
						if (getAddress(parameters.address) === module('SecurityPoolClaimLedger')) return module('SecurityPoolCollateralCustody')
					}
					if (parameters.functionName === 'implementation') return getAddress(parameters.address)
					if (parameters.functionName === 'poolState') return values['poolState'] ?? capitalPoolStateFixture(values)
					if (parameters.functionName === 'ownerState') return values['ownerState'] ?? capitalOwnerStateFixture(values)
					if (!(parameters.functionName in values)) throw new Error(`Unexpected read ${parameters.functionName}`)
					const value = values[parameters.functionName]
					return typeof value === 'function' ? value(parameters.args ?? [], parameters.blockNumber) : value
				}
			return Reflect.get(target, property, target)
		},
	})
	return { client, settings, observation, values, reads, codes, module }
}
