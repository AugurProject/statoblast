import { capitalPoolStateFixture, capitalOwnerStateFixture } from '../../../../../../tooling/testing/capitalLensFixture.js'
import { addressCloneBindings, boundCloneRuntimeCode, capitalCloneBindings, feeStreamsCloneBindings, repairAuctionCloneBindings, SECURITY_POOL_BINDING_WORDS } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { createPublicClient, encodeAbiParameters, http, getAddress, parseAbiParameters, zeroAddress, type Address, type Hex } from '@zoltar/core-shared/evm/ethereum'
import { createMockReadClient, createBlockWithTimestamp, createMulticallStub, getContractFunctionName } from '@zoltar/ui-core-shared/tests/testUtils/protocolTestSupport.js'
import { createFakeBackend } from '@zoltar/ui-core-shared/tests/testUtils/fakeBackend.js'
import { installActiveEnvironmentForTesting } from '@zoltar/ui-core-shared/lib/activeEnvironment.js'
import { getRuntimeNetworkProfile, type NetworkProfile } from '@zoltar/ui-core-shared/wallet/networkProfile.js'
import { getInfraContractAddresses, getSecurityPoolImplementationAddress } from '@zoltar/ui-statoblast-shared/protocol/deploymentHelpers.js'
import { statoblast_securityPool_admission_SecurityPoolHorizonAdmissionPolicy_SecurityPoolHorizonAdmissionPolicy as horizonArtifact } from '@zoltar/ui-statoblast-shared/contractArtifact.js'
import { capitalSnapshot, owner, securityPool, capital, token, index } from './capitalFixture.js'
/** Per-pool module clones. Their shared implementations are the canonical infrastructure addresses. */
export const modules = {
	fees: getAddress('0x0000000000000000000000000000000000000061'),
	engine: getAddress('0x0000000000000000000000000000000000000062'),
	claimLedger: getAddress('0x0000000000000000000000000000000000000063'),
	reporters: getAddress('0x0000000000000000000000000000000000000064'),
	fork: getAddress('0x0000000000000000000000000000000000000066'),
}
const infrastructures = new WeakMap<NetworkProfile, ReturnType<typeof getInfraContractAddresses>>()
/** The runtime of a repair auction clone that the fixture's fork coordinator created for `terms`. */
/** The pool's minimum commitment defaults to the fixture snapshot's, the old backing per collateral to the auction fixtures'. */
export function auctionCloneCode(terms: { universeId: bigint; closesAt: bigint; inventoryAttoRep: bigint; shortfallRawCollateral: bigint; minimumCommitmentRawCollateral?: bigint }) {
	const defaults = capitalSnapshot()
	return boundCloneRuntimeCode(
		fixtureInfrastructure().securityPoolRepairAuctionImplementation,
		repairAuctionCloneBindings({
			forkAuthority: modules.fork,
			securityPool,
			underwriterLedger: capital,
			collateralToken: defaults.collateralToken,
			minimumCommitmentRawCollateral: defaults.economics.minimumCommitmentRawCollateral,
			securityMultiplierBps: defaults.securityMultiplierBps,
			...terms,
		}),
	)
}
/** Deriving deployment addresses hashes large init codes, so the fixture derives them once per network profile. */
export function fixtureInfrastructure() {
	const profile = getRuntimeNetworkProfile()
	const cached = infrastructures.get(profile)
	if (cached !== undefined) return cached
	const derived = getInfraContractAddresses(profile)
	infrastructures.set(profile, derived)
	return derived
}
/** Fork windows belong to the pool's fork coordinator, not to Zoltar. */
export function expectForkCoordinatorDeadlineRead(request: { address: Address; functionName: string }) {
	if ((request.functionName === 'getForkSchedule' || request.functionName === 'getBranchStatus') && getAddress(request.address) !== modules.fork) throw new Error(`Expected ${request.functionName} from the fork coordinator, got ${request.address}`)
}
export function capitalClient(initial = capitalSnapshot()) {
	let snapshot = initial
	const overrides: Record<string, unknown> = {}
	const scopedOverrides = new Map<string, unknown>()
	const reads: { address: Address; name: string; args: readonly unknown[] | undefined; blockNumber: bigint | undefined }[] = []
	const multicallBlocks: (bigint | undefined)[] = []
	// Calls to these addresses fail in a multicall that allows failures, as calls to a non-security-pool would.
	const failingMulticallAddresses = new Set<Address>()
	// Explicit code overrides; every pool module otherwise gets the canonical clone runtime for the current snapshot.
	const codes = new Map<Address, Hex>([[token, `0x${horizonArtifact.evm.deployedBytecode.object}`]])
	const capitalCode = (universeId: bigint, economics: { minimumCommitmentRawCollateral?: bigint } = {}) => {
		const infra = fixtureInfrastructure()
		return boundCloneRuntimeCode(
			infra.securityPoolUnderwriterLedgerImplementation,
			capitalCloneBindings({
				universeId,
				repToken: token,
				securityPool,
				zoltar: infra.zoltar,
				securityMultiplierBps: snapshot.securityMultiplierBps,
				minimumCommitmentRawCollateral: economics.minimumCommitmentRawCollateral ?? snapshot.economics.minimumCommitmentRawCollateral,
				underwriterOperationsDelegate: infra.securityPoolUnderwriterOperationsDelegate,
				settlementAuthority: modules.engine,
				forkAuthority: modules.fork,
			}),
		)
	}
	const moduleCode = (address: Address): Hex | undefined => {
		const infra = fixtureInfrastructure()
		const words = (types: string, values: readonly unknown[]) => encodeAbiParameters(parseAbiParameters(types), values)
		switch (address) {
			// The pool is a clone of the canonical implementation; its bound configuration words are not checked here.
			case securityPool:
				return boundCloneRuntimeCode(getSecurityPoolImplementationAddress(), `0x${'00'.repeat(32 * SECURITY_POOL_BINDING_WORDS)}`)
			case capital:
				return capitalCode(snapshot.universeId)
			case index:
				return boundCloneRuntimeCode(infra.securityPoolCommitmentIndexImplementation, addressCloneBindings(capital))
			case modules.fees:
				return boundCloneRuntimeCode(infra.securityPoolCapitalFeeStreamsImplementation, feeStreamsCloneBindings({ underwriterLedger: capital, purchaseFeePeriod: snapshot.economics.purchaseFeePeriod, resolutionFeePeriod: snapshot.economics.resolutionFeePeriod }))
			case modules.engine:
				return boundCloneRuntimeCode(infra.securityPoolCollateralCustodyImplementation, words('address, address', [securityPool, snapshot.collateralToken]))
			case modules.claimLedger:
				return boundCloneRuntimeCode(infra.securityPoolClaimLedgerImplementation, words('address, uint256', [modules.engine, snapshot.economics.minimumOutcomeRate]))
			case modules.reporters:
				return boundCloneRuntimeCode(infra.securityPoolReporterLedgerImplementation, words('address, address', [securityPool, infra.zoltar]))
			case modules.fork:
				return boundCloneRuntimeCode(infra.securityPoolForkCoordinatorImplementation, words('address, address, uint256', [securityPool, infra.zoltar, snapshot.originUniverseId]))
			default:
				return undefined
		}
	}
	const reader = createPublicClient({ transport: http('https://example.test') }).extend(() => ({
		getChainId: async () => snapshot.chainId,
		getCode: async ({ address }: { address: Address }) => codes.get(address) ?? moduleCode(address),
		getBalance: async () => snapshot.walletAttoEth,
		getBlock: async () => ({ ...createBlockWithTimestamp(snapshot.timestamp), number: snapshot.blockNumber, hash: snapshot.blockHash }),
		...createMockReadClient(async request => {
			reads.push({ address: request.address, name: request.functionName, args: request.args, blockNumber: request.blockNumber })
			expectForkCoordinatorDeadlineRead(request)
			const scopedKey = `${request.address}:${request.functionName}`
			if (scopedOverrides.has(scopedKey)) {
				// A function override answers from the call arguments.
				const scoped = scopedOverrides.get(scopedKey)
				return typeof scoped === 'function' ? Reflect.apply(scoped, undefined, [request.args]) : scoped
			}
			// Deriving deployment addresses hashes large init codes; unrelated reads need no derivation.
			const infrastructure = ['zoltar', 'factory', 'repairAuctionImplementation', 'underwriterOperationsDelegate'].includes(request.functionName) ? fixtureInfrastructure() : undefined
			const values: Record<string, unknown> = {
				collateralToken: snapshot.collateralToken,
				originUniverseId: snapshot.originUniverseId,
				universeId: snapshot.universeId,
				underwriterLedger: capital,
				zoltar: infrastructure?.zoltar,
				factory: infrastructure?.securityPoolFactory,
				isSecurityPool: true,
				collateralCustody: modules.engine,
				commitmentIndex: index,
				repToken: token,
				getRepToken: token,
				claimLedger: modules.claimLedger,
				underwriterOperationsDelegate: infrastructure?.securityPoolUnderwriterOperationsDelegate,
				repairAuctionImplementation: infrastructure?.securityPoolRepairAuctionImplementation,
				forkAuthority: modules.fork,
				minimumOutcomeExchangeRate: snapshot.economics.minimumOutcomeRate,
				...snapshot.economics,
				acceptedPrice: snapshot.acceptedPrice,
				conservativePrice: snapshot.conservativePrice,
				liquidationPrice: snapshot.liquidationPrice,
				priceFeed: snapshot.priceFeed,
				acceptedExposureLimitRawCollateral: snapshot.oracleExposureLimitRawCollateral,
				securityMultiplierBps: snapshot.securityMultiplierBps,
				statoblastSecurityMultiplierBps: snapshot.securityMultiplierBps,
				priceValidUntil: snapshot.priceValidUntil,
				isPriceValid: snapshot.priceValid,
				demandRawCollateral: snapshot.demandRawCollateral,
				availableMintCapacity: snapshot.availableMintCapacityRawCollateral,
				totalFreeAttoRep: snapshot.totalFreeAttoRep,
				frozen: snapshot.frozen,
				importing: snapshot.importing,
				forkChoiceExported: snapshot.forkChoiceExported,
				ownerAccount: snapshot.ownerAccount,
				lens: capital,
				ownerCollateral: [snapshot.ownerPrincipalAttoRep, snapshot.ownerCommitmentRawCollateral, snapshot.withdrawableAttoRep],
				unclaimedRepairAuctionBids: snapshot.unclaimedRepairAuctionBids,
				totals: [snapshot.totalPledgedAttoRep, snapshot.totalCommitmentRawCollateral, snapshot.healthyCommitmentRawCollateral],
				getForkTime: snapshot.forkTime,
				getForkChoiceDeadline: snapshot.forkChoiceDeadline,
				getForkRecapitalizationDeadline: snapshot.forkRecapitalizationDeadline,
				questionAdmissionPolicy: token,
				questionData: getInfraContractAddresses().zoltarQuestionData,
				maximumQuestionHorizonSeconds: 30n * 86400n,
				reporters: modules.reporters,
				forkController: modules.fork,
				feeStreams: modules.fees,
				questionCount: snapshot.questionCount,
				balanceOf: request.address === snapshot.collateralToken ? snapshot.walletCollateral : snapshot.walletAttoRep,
				allowance: request.address === snapshot.collateralToken ? snapshot.collateralAllowance : snapshot.allowanceAttoRep,
				securityPoolCount: 0n,
				questions: ['', '', 0n, 1000n, 1n, 0n, 0n, ''],
				getQuestionShape: { numTicks: 1n, outcomeCount: 2n },
				getOutcomeLabel: request.args?.[1] === 1n ? 'Yes' : 'No',
				getForkThresholdAttoRep: 4n * 10n ** 18n,
				getUniverseTheoreticalSupplyAttoRep: 1_000_000n * 10n ** 18n,
				unclaimedAuctionPosition: [owner, 0n, 0n, 0n, 0n, 0n, 0n, 0n],
				...overrides,
			}
			if (request.functionName === 'poolState') return overrides['poolState'] ?? capitalPoolStateFixture({ ...values, securityPool })
			if (request.functionName === 'ownerState') {
				if ('ownerState' in overrides) return overrides['ownerState']
				// Scoped ledger reads describe credited state; unscoped overrides also model checkpoint simulations.
				const ownerKey = `${capital}:ownerAccount`
				const scopedOwner = scopedOverrides.get(ownerKey)
				let account = values['ownerAccount']
				if (scopedOverrides.has(ownerKey)) account = typeof scopedOwner === 'function' ? Reflect.apply(scopedOwner, undefined, [[request.args?.[1]]]) : scopedOwner
				const position = snapshot.positions.find(position => position.id === snapshot.ownerAccount.positionId)
				const preview = position?.reductionPreview
				const statuses = ['no-request', 'imports-open', 'demand-exceeds-healthy', 'earlier-requests', 'insufficient-spare', 'ready']
				return capitalOwnerStateFixture({
					...values,
					ownerAccount: account,
					accountOf: position === undefined ? undefined : [position.owner, position.queued, position.rep, position.commitment, position.maxHealthyPrice, position.feesRawCollateral, position.targetCommitment],
					liquidationStarted: position?.liquidationStarted ?? 0n,
					liquidationElapsed: position?.liquidationElapsed ?? 0n,
					takeoverRewardPaidAttoRep: position?.takeoverRewardPaidAttoRep ?? 0n,
					previewReduction: preview === undefined ? [0n, 0n, 0n, 0n, 0n, 0n] : [BigInt(statuses.indexOf(preview.status)), preview.healthyCommitment, preview.spareCommitment, preview.queuedAheadCommitment, preview.commitmentReduction, preview.releasedRep],
				})
			}
			if (request.functionName === 'securityPool') {
				if (request.address === modules.claimLedger) return modules.engine
				return securityPool
			}
			if (request.functionName === 'liquidationTerms') {
				const position = snapshot.positions.find(item => item.id === request.args?.[0])
				const terms = position?.liquidationTerms ?? [snapshot.liquidationPrice, snapshot.conservativePrice, snapshot.totalCommitmentRawCollateral > snapshot.demandRawCollateral ? snapshot.totalCommitmentRawCollateral - snapshot.demandRawCollateral : 0n]
				return [...terms, position?.liquidationElapsed ?? 0n, position?.takeoverRewardPaidAttoRep ?? 0n, position?.reporterBudget?.reporter ?? zeroAddress, position?.reporterBudget?.attoRep ?? 0n, position?.liquidationStarted ? 1n : 0n, position?.liquidationStarted ?? 0n]
			}
			if (request.functionName === 'accountOf' || request.functionName === 'liquidationStarted') {
				const position = snapshot.positions.find(position => position.id === request.args?.[0])
				if (position === undefined) throw new Error('Unknown position')
				if (request.functionName === 'accountOf') return [position.owner, position.queued, position.rep, position.commitment, position.maxHealthyPrice, position.feesRawCollateral, position.targetCommitment]
				return position.liquidationStarted
			}
			if (request.functionName === 'previewReduction') {
				const preview = snapshot.positions.find(position => position.id === request.args?.[0])?.reductionPreview
				const statuses = ['no-request', 'imports-open', 'demand-exceeds-healthy', 'earlier-requests', 'insufficient-spare', 'ready']
				return preview === undefined ? [0n, 0n, 0n, 0n, 0n, 0n] : [BigInt(statuses.indexOf(preview.status)), preview.healthyCommitment, preview.spareCommitment, preview.queuedAheadCommitment, preview.commitmentReduction, preview.releasedRep]
			}
			if (request.functionName === 'getQuestions') {
				if ('getQuestions' in overrides) return overrides['getQuestions']
				const start = request.args?.[0]
				const count = request.args?.[1]
				if (typeof start !== 'bigint' || typeof count !== 'bigint') throw new Error('Missing page bounds')
				const remaining = snapshot.questionCount - start
				return Array.from({ length: Number(remaining < count ? remaining : count) }, (_, i) => start + BigInt(i) + 1n)
			}
			if (!(request.functionName in values)) throw new Error(`Unexpected capital read ${request.functionName}`)
			return values[request.functionName]
		}),
	}))
	const client = reader.extend(() => ({
		multicall: createMulticallStub(async request =>
			Promise.all(
				request.contracts.map(async contract => {
					const name = getContractFunctionName(contract)
					if (request.contracts.length === 4 && getContractFunctionName(request.contracts[2]) === 'liquidationTerms') {
						const inactive = snapshot.forkTime !== 0n || snapshot.importing
						if (getContractFunctionName(request.contracts[0]) !== (inactive ? 'checkpoint' : 'tryExecuteReduction')) throw new Error('Expected takeover terms after the checkpoint a takeover runs')
						if (name === 'checkpoint' || name === 'tryExecuteReduction') return undefined
						const scoped = scopedOverrides.get(`${contract.address}:${name}`)
						if (name === 'accountOf') return typeof scoped === 'function' ? Reflect.apply(scoped, undefined, [contract.args]) : scoped
						if (name === 'demandRawCollateral') return overrides[name] ?? scoped ?? snapshot.demandRawCollateral
						if (name === 'liquidationTerms') {
							const terms = overrides[name] ?? scoped ?? [snapshot.liquidationPrice, snapshot.conservativePrice, snapshot.totalCommitmentRawCollateral > snapshot.demandRawCollateral ? snapshot.totalCommitmentRawCollateral - snapshot.demandRawCollateral : 0n, 0n, 0n, zeroAddress, 0n, 1n, 1n]
							// The ledger reports the same start as the last of the index's terms.
							return Array.isArray(terms) ? [...terms.slice(0, 8), scopedOverrides.get(`${capital}:liquidationStarted`) ?? terms[8]] : terms
						}
					}
					if (request.allowFailure === true && getContractFunctionName(request.contracts[0]) === 'tryExecuteReduction') return { status: 'success', result: name === 'tryExecuteReduction' ? undefined : await reader.readContract({ ...contract, functionName: name, blockNumber: request.blockNumber }) }
					if (!(name in overrides)) throw new Error(`Unexpected capital multicall ${name}`)
					multicallBlocks.push(request.blockNumber)
					// With failures allowed, the client reports each call the node ran as its own success or failure entry.
					if (request.allowFailure !== true) return overrides[name]
					return failingMulticallAddresses.has(getAddress(contract.address)) ? { status: 'failure', error: new Error('execution reverted') } : { status: 'success', result: overrides[name] }
				}),
			),
		),
	}))
	const backend = { ...createFakeBackend({ accountAddress: owner }), createReadClient: () => client }
	return {
		client,
		backend,
		reads,
		codes,
		multicallBlocks,
		setRead: (name: string, value: unknown, address?: Address) => {
			if (address === undefined) overrides[name] = value
			else scopedOverrides.set(`${address}:${name}`, value)
		},
		failMulticallAt: (address: Address) => {
			failingMulticallAddresses.add(getAddress(address))
		},
		/** The canonical underwriter ledger clone runtime of this pool in `universeId`, bound to the pool's minimum commitment. */
		capitalCode,
		setSnapshot: (next: typeof snapshot) => {
			snapshot = next
		},
		install: () => installActiveEnvironmentForTesting(backend),
	}
}
