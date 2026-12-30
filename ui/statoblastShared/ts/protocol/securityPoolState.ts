import { parseAbi, type Address } from '@zoltar/core-shared/evm/ethereum'
import type { ReadClient } from '@zoltar/ui-core-shared/wallet/clients.js'
import { requireBooleanValue, requireAddressValue, requireBigintValue, requireTupleValue, requireObjectValue, requireIntegerLikeValue } from './decoders.js'
import { getMulticall3Address } from '@zoltar/ui-zoltar-shared/protocol/zoltarDeploymentHelpers.js'
import { readRequiredMulticall } from '@zoltar/ui-zoltar-shared/protocol/core.js'
import { reserveFinalClaims } from './finalClaims.js'

const abi = parseAbi([
	'function refreshSecurityPoolFees()',
	'function getCurrentBlockTimestamp() view returns(uint256)',
	'function questionId() view returns(uint256)',
	'function claimLedger() view returns(address)',
	'function collateralStateIds(uint256 universeId) view returns(uint64)',
	'function feeTimestamp(uint256 universeId) view returns(uint48)',
	'function priceValidUntil() view returns(uint48)',
	'function question(uint64 collateralStateId,uint256 questionId) view returns((uint256 wholeUnits,uint256 outcomeSupplyAttoShares,uint48 finalAfter,bool resolutionFeeCharged,uint256 scaledFeeCashPerSecond,uint48 feeStart,uint48 feeEnd,uint256 feePrincipalCash) state,uint64 frozenStateId)',
	'function isCashFunded(uint64 collateralStateId) view returns(bool)',
	'function collateralStates(uint64 collateralStateId) view returns(uint256 cash,uint256 units,uint256 fees,uint64 questionRoot,uint64 finalityRoot,uint64 frozenRoot,uint48 timestamp,bool isSealed,uint64 feeRateRoot,uint64 feeModeRoot,bool feesEnabled,uint48 minimumFinalAfter,uint48 feeTimeOffset,uint256 finalizedUnitsPrefix)',
	'function securityPool() view returns (address)',
	'function universeId() view returns (uint256)',
	'function collateralCustody() view returns (address)',
	'function underwriterLedger(uint256 universeId) view returns (address)',
	'function additionalMintCapacityRawCollateral() view returns (uint256)',
	'function totals() view returns (uint256 rep,uint256 commitment,uint256 healthy)',
	'function snapshotQuestion(address pool) view returns ((uint256 outcomeSupplyAttoShares,uint256 questionCash,uint48 poolTime) snapshot)',
])

/** Bound native fields are caches. Read the central economic supply, including inherited outcomes. */
export async function loadCentralSecurityPoolQuestion(client: Pick<ReadClient, 'multicall'>, pool: Address, blockNumber: bigint) {
	const [securityPoolValue, universeValue, questionIdValue] = await readRequiredMulticall(
		client,
		[
			{ address: pool, abi, functionName: 'securityPool', args: [] },
			{ address: pool, abi, functionName: 'universeId', args: [] },
			{ address: pool, abi, functionName: 'questionId', args: [] },
		],
		blockNumber,
	)
	const securityPool = requireAddressValue(securityPoolValue, 'linked security pool')
	const universeId = requireBigintValue(universeValue, 'question universe')
	const [collateralCustodyValue, capitalValue] = await readRequiredMulticall(
		client,
		[
			{ address: securityPool, abi, functionName: 'collateralCustody', args: [] },
			{ address: securityPool, abi, functionName: 'underwriterLedger', args: [universeId] },
		],
		blockNumber,
	)
	const collateralCustody = requireAddressValue(collateralCustodyValue, 'payout contract')
	const capital = requireAddressValue(capitalValue, 'security pool capital')
	const [claimLedgerValue, collateralStateIdValue] = await readRequiredMulticall(
		client,
		[
			{ address: collateralCustody, abi, functionName: 'claimLedger', args: [] },
			{ address: collateralCustody, abi, functionName: 'collateralStateIds', args: [universeId] },
		],
		blockNumber,
	)
	const claimLedger = requireAddressValue(claimLedgerValue, 'payout records')
	const collateralStateId = requireBigintValue(collateralStateIdValue, 'payout record ID')
	const questionId = requireBigintValue(questionIdValue, 'question ID')
	const [, , snapshotValue, feeTimestampValue, totalsValue, remainingValue, checkpointValue, questionValue, collateralStateValue, fundedValue, validUntilValue] = await readRequiredMulticall(
		client,
		[
			// eth_call executes these checkpoints and all dependent reads atomically, without
			// broadcasting a transaction or retaining any simulated state changes.
			reserveFinalClaims(capital),
			{ address: pool, abi, functionName: 'refreshSecurityPoolFees', args: [] },
			{ address: collateralCustody, abi, functionName: 'snapshotQuestion', args: [pool] },
			{ address: collateralCustody, abi, functionName: 'feeTimestamp', args: [universeId] },
			{ address: capital, abi, functionName: 'totals', args: [] },
			{ address: pool, abi, functionName: 'additionalMintCapacityRawCollateral', args: [] },
			{ address: getMulticall3Address(), abi, functionName: 'getCurrentBlockTimestamp', args: [] },
			{ address: claimLedger, abi, functionName: 'question', args: [collateralStateId, questionId] },
			{ address: claimLedger, abi, functionName: 'collateralStates', args: [collateralStateId] },
			{ address: claimLedger, abi, functionName: 'isCashFunded', args: [collateralStateId] },
			{ address: capital, abi, functionName: 'priceValidUntil', args: [] },
		],
		blockNumber,
	)
	const totals = requireTupleValue(totalsValue, 3, 'capital totals')
	const remainingCapacity = requireBigintValue(remainingValue, 'available capacity')
	const question = requireTupleValue(questionValue, 2, 'question fee details')
	const stream = requireObjectValue(question[0], 'question fee state')
	const collateralState = requireTupleValue(collateralStateValue, 14, 'payout status')
	const feeTime = BigInt(requireIntegerLikeValue(feeTimestampValue, 'last fee update time'))
	const feeEnd = BigInt(requireIntegerLikeValue(Reflect.get(stream, 'feeEnd'), 'fee end time'))
	const feesActive = requireBooleanValue(collateralState[10], 'holding fee status') && !requireBooleanValue(collateralState[7], 'payout fork status') && requireBooleanValue(fundedValue, 'collateral funding status') && requireBigintValue(question[1], 'frozen payout record ID') === 0n && feeTime < feeEnd
	const linearFee = { rateRawCollateralPerSecond: feesActive ? requireBigintValue(Reflect.get(stream, 'scaledFeeCashPerSecond'), 'question fee rate') : 0n, rateScale: 1_000_000_000n, endTime: feeEnd }
	const snapshot = requireObjectValue(snapshotValue, 'question payout details')
	const cash = requireBigintValue(Reflect.get(snapshot, 'questionCash'), 'question cash')
	return {
		securityPoolAddress: securityPool,
		collateralCustodyAddress: collateralCustody,
		underwriterLedgerAddress: capital,
		feePrincipalRawCollateral: requireBigintValue(Reflect.get(stream, 'feePrincipalCash'), 'holding fee base amount'),
		centralSettlement: true as const,
		priceValidUntil: requireBigintValue(validUntilValue, 'accepted price expiry'),
		centralCheckpointTimestamp: requireBigintValue(checkpointValue, 'time of the payout read'),
		settlementRawCollateral: cash,
		shareTokenSupplyAttoShares: requireBigintValue(Reflect.get(snapshot, 'outcomeSupplyAttoShares'), 'shares outstanding'),
		mintingCapacityRawCollateral: cash + remainingCapacity,
		totalPoolHeldAttoRep: requireBigintValue(totals[0], 'total REP'),
		totalUnderwritingLimitRawCollateral: requireBigintValue(totals[1], 'total commitment'),
		healthyUnderwritingLimitRawCollateral: requireBigintValue(totals[2], 'commitment backed by REP'),
		lastFeeCheckpointNativeTime: feeTime,
		linearFee,
		feeEndTimestamp: feeEnd,
	}
}
