import { readCollateralMetadata } from './collateral-metadata.ts'
import { isPlainRecord } from '@zoltar/core-shared/validation/guards'
import { errorMessage } from '@zoltar/core-shared/errors/errorMessage'
import { abiForKind } from './abi-catalog.ts'
import { underwriterLedgerSnapshot, capitalOwnerSnapshot, capitalPositionSnapshot } from './capital-snapshots.ts'
import { sampleClaimPositions } from './claim-snapshots.ts'
import { type Abi, type AbiValue, type Address, getAddress } from './ethereum.ts'
import type { SystemContractKind } from './system-interfaces.ts'

const snapshotEntityTypes = ['auction', 'underwriter-ledger', 'capital-owner', 'capital-position', 'escalation', 'pool'] as const

export type StateSnapshotTarget = {
	readonly entityType: (typeof snapshotEntityTypes)[number]
	readonly entityIdentity: string
	readonly address: Address
	readonly coordinatorAddress?: Address | undefined
	// A capital owner's identity is its ledger and its address; `address` is the ledger.
	readonly ownerAddress?: Address | undefined
	// A capital position's identity is its ledger and its id; `address` is the ledger.
	readonly positionId?: bigint | undefined
}

export type EntityStateSnapshot = {
	readonly entityType: StateSnapshotTarget['entityType']
	readonly entityIdentity: string
	readonly sourceMethod: string
} & ({ readonly readStatus: 'success'; readonly readResult: Readonly<Record<string, unknown>>; readonly readFailureReason?: never } | { readonly readStatus: 'failed'; readonly readResult?: never; readonly readFailureReason: string })

const snapshotAbi = (kind: SystemContractKind): Abi => {
	const abi = abiForKind(kind)
	if (abi === undefined) throw new Error(`Missing snapshot ABI ${kind}`)
	return abi
}

const poolAbi = snapshotAbi('questionLedger')
const coordinatorAbi = snapshotAbi('sharedPoolPriceFeed')
const escalationAbi = snapshotAbi('escalationGame')
const auctionAbi = snapshotAbi('securityPoolRepairAuction')

export type StateRead = (address: Address, abi: Abi, functionName: string, args?: readonly AbiValue[]) => Promise<unknown>

const exact = (value: unknown, name: string): string => {
	if (typeof value !== 'bigint') throw new Error(`${name} returned an invalid value`)
	return value.toString()
}

const flag = (value: unknown, name: string): boolean => {
	if (typeof value !== 'boolean') throw new Error(`${name} returned an invalid value`)
	return value
}

const tuple = (value: unknown, length: number, name: string): readonly unknown[] => {
	if (!Array.isArray(value) || value.length !== length) throw new Error(`${name} returned an invalid tuple`)
	return value
}

const failureReason = (error: unknown): string => {
	const raw = error instanceof Error ? error.message : 'Tagged contract read failed'
	return raw.replace(/\s+/gu, ' ').trim().slice(0, 500) || 'Tagged contract read failed'
}

// Sample the source collateral state used by SecurityPoolClaimLedger._quoteRedemption. A matured question with no
// frozen collateral state yet reserves its full-question cash first. In either case the wallet quote then uses two floors.
const settledClaimSnapshot = async (pool: Address, securityPool: Address, shareSupply: string, fullQuote: string, read: StateRead) => {
	const call = (target: Address, kind: SystemContractKind, name: string, args?: readonly AbiValue[]) => read(target, snapshotAbi(kind), name, args)
	const forker = getAddress(String(await read(pool, poolAbi, 'questionForker')))
	const outcome = exact(await call(forker, 'questionForker', 'getQuestionOutcome', [pool]), 'getQuestionOutcome')
	if (!['0', '1', '2'].includes(outcome)) return undefined
	const [rawSettlement, rawUniverse, rawQuestion] = await Promise.all([call(securityPool, 'securityPool', 'collateralCustody'), read(pool, poolAbi, 'universeId'), read(pool, poolAbi, 'questionId')])
	const settlement = getAddress(String(rawSettlement))
	const universe = BigInt(exact(rawUniverse, 'universeId'))
	const question = BigInt(exact(rawQuestion, 'questionId'))
	const [rawClaimLedger, rawId] = await Promise.all([call(settlement, 'securityPoolCollateralCustody', 'claimLedger'), call(settlement, 'securityPoolCollateralCustody', 'collateralStateIds', [universe])])
	const claimLedger = getAddress(String(rawClaimLedger))
	const collateralStateId = BigInt(exact(rawId, 'collateralStateIds'))
	const [rawState, rawFrozen] = tuple(await call(claimLedger, 'securityPoolClaimLedger', 'scaledQuestion', [collateralStateId, question]), 2, 'scaledQuestion')
	if (!isPlainRecord(rawState)) throw new Error('scaledQuestion returned an invalid question')
	const questionUnits = exact(rawState['units'], 'question.units')
	const supply = exact(rawState['outcomeSupplyAttoShares'], 'question.supply')
	if (supply !== shareSupply) return undefined
	const frozen = BigInt(exact(rawFrozen, 'scaledQuestion.frozenStateId'))
	if (frozen !== 0n) {
		const [cash, units, source] = tuple(await call(claimLedger, 'securityPoolClaimLedger', 'frozenStates', [frozen]), 3, 'frozenStates')
		if (source !== collateralStateId) return undefined
		return { outcome, supply, questionUnits, collateralUnits: exact(units, 'frozenState.units'), collateralCash: exact(cash, 'frozenState.cash') }
	}
	const [rawCollateralState, rawClock] = await Promise.all([
		call(claimLedger, 'securityPoolClaimLedger', 'collateralStates', [collateralStateId]),
		call(securityPool, 'securityPool', 'forkController').then(async coordinator => await call(getAddress(String(coordinator)), 'securityPoolForkCoordinator', 'securityPoolTime', [universe])),
	])
	const collateralState = tuple(rawCollateralState, 14, 'collateralStates')
	const clock = BigInt(exact(rawClock, 'securityPoolTime'))
	const deadline = BigInt(exact(rawState['finalAfter'], 'question.finalAfter'))
	if (collateralState[7] !== false || deadline === 0n || deadline >= clock || BigInt(exact(collateralState[11], 'collateralState.minimumFinalAfter')) >= clock) return undefined
	return { outcome, supply, questionUnits, collateralUnits: questionUnits, collateralCash: fullQuote }
}

// The claim ledger's figures for one question, as of its pool's last fee checkpoint in this universe.
const questionSnapshot = async (questionLedger: Address, securityPool: Address, read: StateRead): Promise<Readonly<Record<string, unknown>>> => {
	const settlement = getAddress(String(await read(securityPool, snapshotAbi('securityPool'), 'collateralCustody')))
	const snapshot = await read(settlement, snapshotAbi('securityPoolCollateralCustody'), 'snapshotQuestion', [questionLedger])
	if (!isPlainRecord(snapshot)) throw new Error('snapshotQuestion returned an invalid snapshot')
	return snapshot
}

const poolSnapshot = async (target: StateSnapshotTarget, read: StateRead): Promise<Readonly<Record<string, unknown>>> => {
	const address = target.address
	const boundSecurityPool = getAddress(String(await read(address, poolAbi, 'securityPool')))
	const values = await Promise.all([questionSnapshot(address, boundSecurityPool, read), read(address, poolAbi, 'systemState'), read(address, poolAbi, 'isEscalationResolved'), read(boundSecurityPool, snapshotAbi('securityPool'), 'statoblastSecurityMultiplierBps')])
	const supply = exact(values[0]['outcomeSupplyAttoShares'], 'snapshotQuestion.outcomeSupplyAttoShares')
	const settlement = exact(await read(address, poolAbi, 'attoSharesToRawCollateral', [BigInt(supply)]), 'attoSharesToRawCollateral(supply)')
	const result: Record<string, unknown> = {
		settlementRawCollateral: exact(values[0]['questionCash'], 'snapshotQuestion.questionCash'),
		questionSettlementRawCollateral: settlement,
		// Average value avoids requesting a whole share when less than one remains.
		averageRawCollateralPerShare: undefined,
		systemState: exact(values[1], 'systemState'),
		escalationResolved: flag(values[2], 'isEscalationResolved'),
		shareTokenSupplyAttoShares: supply,
		securityMultiplierBps: exact(values[3], 'statoblastSecurityMultiplierBps'),
	}
	// ERC20 metadata is optional. A failed metadata read must not erase an otherwise valid accounting snapshot.
	try {
		const factory = getAddress(String(await read(address, poolAbi, 'securityPoolFactory')))
		const securityPool = getAddress(String(await read(factory, snapshotAbi('securityPoolFactory'), 'securityPoolOf', [address])))
		if (values[2] === true && result['systemState'] === '0') {
			try {
				const claim = await settledClaimSnapshot(address, securityPool, supply, settlement, read)
				if (claim !== undefined) result['settlementClaim'] = claim
			} catch (error) {
				result['settlementClaimError'] = errorMessage(error)
			}
		}
		const token = getAddress(String(await read(securityPool, snapshotAbi('securityPool'), 'collateralToken')))
		try {
			const metadata = await readCollateralMetadata(token, read)
			const { decimals } = metadata
			result['collateral'] = metadata
			result['averageRawCollateralPerShare'] = BigInt(supply) === 0n ? '0' : ((BigInt(settlement) * 10n ** BigInt(decimals)) / BigInt(supply)).toString()
		} catch (error) {
			result['collateralMetadataError'] = errorMessage(error)
			result['collateral'] = { address: token.toLowerCase(), symbol: 'collateral units', decimals: 0 }
		}
	} catch (error) {
		result['collateralMetadataError'] = errorMessage(error)
		// Browser presentation uses explicit raw collateral units until token identity can be sampled.
	}
	if (target.coordinatorAddress !== undefined) {
		const coordinator = target.coordinatorAddress
		const price = await Promise.all([read(coordinator, coordinatorAbi, 'lastPrice'), read(coordinator, coordinatorAbi, 'lastSettlementTimestamp'), read(coordinator, coordinatorAbi, 'isPriceValid')])
		const feedAddress = coordinator
		if (typeof feedAddress !== 'string') throw new Error('priceFeed returned an invalid address')
		result['price'] = {
			repPerCollateralScaled: exact(price[0], 'lastPrice'),
			settlementTimestamp: exact(price[1], 'lastSettlementTimestamp'),
			protocolValid: flag(price[2], 'isPriceValid'),
			sourceContract: getAddress(feedAddress).toLowerCase(),
		}
	}
	return result
}

const NO_OUTCOME = '3'

const escalationSnapshot = async (target: StateSnapshotTarget, read: StateRead): Promise<Readonly<Record<string, unknown>>> => {
	const values = await Promise.all([
		read(target.address, escalationAbi, 'startTime'),
		read(target.address, escalationAbi, 'startBondAttoRep'),
		read(target.address, escalationAbi, 'nonDecisionThresholdAttoRep'),
		read(target.address, escalationAbi, 'hasReachedNonDecision'),
		read(target.address, escalationAbi, 'getDisputeBackingAttoRep'),
		read(target.address, escalationAbi, 'getEscalationGameEndDate'),
		read(target.address, escalationAbi, 'getQuestionResolution'),
		read(target.address, escalationAbi, 'getFinalQuestionResolution'),
		read(target.address, escalationAbi, 'getBindingCapitalAttoRep'),
		read(target.address, escalationAbi, 'getOutcomeBalancesAttoRep'),
	])
	const balances = tuple(values[9], 3, 'getOutcomeBalancesAttoRep')
	const reachedNonDecision = flag(values[3], 'hasReachedNonDecision')
	const finalResolution = exact(values[7], 'getFinalQuestionResolution')
	// A branch that inherited its outcome can resolve although two outcomes reached the threshold.
	const undecided = reachedNonDecision && finalResolution === NO_OUTCOME
	return {
		startTime: exact(values[0], 'startTime'),
		startBondAttoRep: exact(values[1], 'startBondAttoRep'),
		nonDecisionThresholdAttoRep: exact(values[2], 'nonDecisionThresholdAttoRep'),
		hasReachedNonDecision: reachedNonDecision,
		disputeBackingAttoRep: exact(values[4], 'getDisputeBackingAttoRep'),
		// An undecided game has no end date; its `NonDecisionReached` event holds the time it became undecided.
		...(undecided ? {} : { endTimestamp: exact(values[5], 'getEscalationGameEndDate') }),
		questionResolution: exact(values[6], 'getQuestionResolution'),
		finalQuestionResolution: finalResolution,
		bindingCapitalAttoRep: exact(values[8], 'getBindingCapitalAttoRep'),
		outcomeBalancesAttoRep: balances.map((value, index) => exact(value, `getOutcomeBalancesAttoRep[${index}]`)),
	}
}

const auctionSnapshot = async (target: StateSnapshotTarget, read: StateRead): Promise<Readonly<Record<string, unknown>>> => {
	const quantities = ['closesAt', 'lotRawCollateral', 'targetLots', 'inventoryAttoRep', 'maximumBidAttoRepPerLot', 'repGrid', 'depositedRawCollateral', 'bidCount'] as const
	const values = await Promise.all(quantities.map(name => read(target.address, auctionAbi, name)))
	const [finalized, rawClearing] = await Promise.all([read(target.address, auctionAbi, 'finalized'), read(target.address, auctionAbi, 'clearing')])
	const clearing = tuple(rawClearing, 2, 'clearing')
	const [, lotRawCollateral, targetLots] = values
	const attoRepPerLot = BigInt(exact(clearing[0], 'clearing.attoRepPerLot'))
	const filledLots = BigInt(exact(clearing[1], 'clearing.filledLots'))
	// Bids, clearing proceeds and refunds are amounts of the auction's collateral token, not native ETH.
	// Token metadata is optional: a failed read keeps the accounting snapshot and leaves explicit raw collateral units.
	const collateral: Record<string, unknown> = {}
	try {
		const token = getAddress(String(await read(target.address, auctionAbi, 'collateralToken')))
		try {
			collateral['collateral'] = await readCollateralMetadata(token, read)
		} catch (error) {
			collateral['collateralMetadataError'] = errorMessage(error)
			collateral['collateral'] = { address: token.toLowerCase(), symbol: 'collateral units', decimals: 0 }
		}
	} catch (error) {
		collateral['collateralMetadataError'] = errorMessage(error)
	}
	return {
		...Object.fromEntries(quantities.map((name, index) => [name, exact(values[index], name)])),
		finalized: flag(finalized, 'finalized'),
		clearing: {
			attoRepPerLot: attoRepPerLot.toString(),
			filledLots: filledLots.toString(),
			raisedRawCollateral: (filledLots * BigInt(exact(lotRawCollateral, 'lotRawCollateral'))).toString(),
			soldAttoRep: (filledLots * attoRepPerLot).toString(),
			raiseLimitReached: filledLots !== 0n && filledLots === BigInt(exact(targetLots, 'targetLots')),
		},
		...collateral,
	}
}

const ENTITY_SNAPSHOTS: Record<StateSnapshotTarget['entityType'], (target: StateSnapshotTarget, read: StateRead) => Promise<Readonly<Record<string, unknown>>>> = {
	auction: auctionSnapshot,
	'underwriter-ledger': (target, read) => underwriterLedgerSnapshot(target.address, read),
	'capital-owner': (target, read) => {
		if (target.ownerAddress === undefined) throw new Error('Capital owner snapshot is missing its owner')
		return capitalOwnerSnapshot(target.address, target.ownerAddress, read)
	},
	'capital-position': (target, read) => {
		if (target.positionId === undefined) throw new Error('Capital position snapshot is missing its id')
		return capitalPositionSnapshot(target.address, target.positionId, read)
	},
	escalation: escalationSnapshot,
	pool: poolSnapshot,
}

const entitySnapshot = (target: StateSnapshotTarget, read: StateRead) => ENTITY_SNAPSHOTS[target.entityType](target, read)

export const sampleEntityStateWithRead = async (target: StateSnapshotTarget, read: StateRead, onFailure: (error: unknown) => void = () => {}): Promise<EntityStateSnapshot> => {
	const sourceMethod = `augurscan.${target.entityType}-state.v1`
	const failures: unknown[] = []
	const pending = new Set<Promise<unknown>>()
	const observedRead: StateRead = (address, abi, functionName, args) => {
		const operation = read(address, abi, functionName, args).catch((error: unknown) => {
			failures.push(error)
			throw error
		})
		pending.add(operation)
		void operation.then(
			() => pending.delete(operation),
			() => pending.delete(operation),
		)
		return operation
	}
	try {
		let readResult = await entitySnapshot(target, observedRead)
		if (target.entityType === 'escalation') {
			try {
				readResult = { ...readResult, claimEvidence: await sampleClaimPositions(target.address, read, readResult) }
			} catch (error) {
				onFailure(error)
				readResult = { ...readResult, claimEvidence: { status: 'unavailable', reason: failureReason(error) } }
			}
		}
		return { entityType: target.entityType, entityIdentity: target.entityIdentity, sourceMethod, readStatus: 'success', readResult }
	} catch (error) {
		await Promise.allSettled([...pending])
		if (failures.length === 0) onFailure(error)
		else for (const failure of failures) onFailure(failure)
		return {
			entityType: target.entityType,
			entityIdentity: target.entityIdentity,
			sourceMethod,
			readStatus: 'failed',
			readFailureReason: failureReason(error),
		}
	}
}

export const normalizeSnapshotTarget = (row: Record<string, unknown>): StateSnapshotTarget => {
	const entityType = snapshotEntityTypes.find(type => type === row['entity_type'])
	if (entityType === undefined) throw new Error(`Unsupported snapshot entity type ${String(row['entity_type'])}`)
	const positionId = row['position_id']
	if (positionId !== null && positionId !== undefined && (typeof positionId !== 'string' || !/^\d+$/.test(positionId))) throw new Error('Snapshot target position id is invalid')
	const optionalAddress = (key: string): Address | undefined => {
		const value = row[key]
		return value === null || value === undefined ? undefined : getAddress(String(value))
	}
	return {
		entityType,
		entityIdentity: String(row['entity_identity']),
		address: getAddress(String(row['address'])),
		...(optionalAddress('coordinator_address') === undefined ? {} : { coordinatorAddress: optionalAddress('coordinator_address') }),
		...(optionalAddress('owner_address') === undefined ? {} : { ownerAddress: optionalAddress('owner_address') }),
		...(typeof positionId === 'string' ? { positionId: BigInt(positionId) } : {}),
	}
}
