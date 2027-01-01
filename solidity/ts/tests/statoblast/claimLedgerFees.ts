import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as artifact } from '../../types/contractArtifact'
import type { AnvilWindowEthereum } from '../../testSupport/simulator/AnvilWindowEthereum'
import { writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'

// Each collateral state starts with fee accrual disabled. These helpers mirror
// the settlement contract by enabling accrual when the universe activates.

const setFeeAccrual = async (client: WriteClient, address: Address, collateralStateId: bigint, enabled: boolean, securityPoolTimestamp: number) => {
	await writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'setFeeAccrualEnabled', args: [collateralStateId, enabled, securityPoolTimestamp] }))
}

/** Creates a root collateral state and enables its fee accrual at `securityPoolTimestamp`. */
export const createCollateralStateWithFees = async (client: WriteClient, address: Address, securityPoolTimestamp: number) => {
	await writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'createCollateralState', args: [securityPoolTimestamp] }))
	const collateralStateId = await client.readContract({ abi: artifact.abi, address, functionName: 'lastCollateralStateId' })
	await setFeeAccrual(client, address, collateralStateId, true, securityPoolTimestamp)
	return collateralStateId
}

/** Creates a child collateral state whose fee accrual matches its source's and returns the creation transaction hash. Its fee clock moves forward to `nativeFeeStart`. */
export const createChildCollateralStateWithSourceFees = async (client: WriteClient, address: Address, sourceStateId: bigint, rawCash: bigint, nativeFeeStart = 0) => {
	const source = await client.readContract({ abi: artifact.abi, address, functionName: 'collateralStates', args: [sourceStateId] })
	const hash = await writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'createChildCollateralState', args: [sourceStateId, rawCash, nativeFeeStart] }))
	const collateralStateId = await client.readContract({ abi: artifact.abi, address, functionName: 'lastCollateralStateId' })
	// The `collateralStates` getter returns the security pool timestamp at index 6 and `feesEnabled` at index 10.
	const sourceFeesEnabled = source.feesEnabled
	if (sourceFeesEnabled) await setFeeAccrual(client, address, collateralStateId, true, Number(source.securityPoolTimestamp))
	return hash
}

const SEEDED_FEE_SECONDS = 3_600

/**
 * Funds `questionId` in `rootCollateralStateId` at time zero, then runs one hour of a fee stream on it, so the collateral state's raw
 * cash over its units is non-integral. The collateral state clock ends at one hour.
 */
export const seedRootWithFeeDust = async (client: WriteClient, address: Address, ethereum: AnvilWindowEthereum, rootCollateralStateId: bigint, questionId: bigint, rawCash: bigint) => {
	const write = async (request: Parameters<WriteClient['writeContract']>[0]) => await writeContractAndWait(client, () => client.writeContract(request))
	await write({ abi: artifact.abi, address, functionName: 'mint', args: [rootCollateralStateId, questionId, rawCash, 0] })
	await write({ abi: artifact.abi, address, functionName: 'replaceFeeStream', args: [rootCollateralStateId, questionId, 123_456_789n, SEEDED_FEE_SECONDS, 0] })
	await ethereum.advanceTime(BigInt(SEEDED_FEE_SECONDS))
	await write({ abi: artifact.abi, address, functionName: 'checkpointFees', args: [rootCollateralStateId, SEEDED_FEE_SECONDS] })
}

/**
 * Seeds the root as {@link seedRootWithFeeDust} does, seals it and funds a child collateral state. The child snapshots the
 * root's non-integral cash per unit as its funding target, so its index is off one and attoshare prices round.
 */
export const forkChildFromSeededRoot = async (client: WriteClient, address: Address, ethereum: AnvilWindowEthereum, rootCollateralStateId: bigint, rawCash: bigint) => {
	await seedRootWithFeeDust(client, address, ethereum, rootCollateralStateId, 1n, rawCash)
	await writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'sealForFork', args: [rootCollateralStateId, SEEDED_FEE_SECONDS] }))
	const childCash = await client.readContract({ abi: artifact.abi, address, functionName: 'requiredForkCollateral', args: [rootCollateralStateId] })
	await createChildCollateralStateWithSourceFees(client, address, rootCollateralStateId, childCash)
}

/** The largest purchase that still mints exactly one attoshare into a question with supply: just under two attoshares' value. */
export const largestSingleShareCash = async (client: WriteClient, address: Address, collateralStateId: bigint, questionId: bigint) => {
	const quoteMint = async (cash: bigint) => await client.readContract({ abi: artifact.abi, address, functionName: 'quoteMint', args: [collateralStateId, questionId, cash] })
	let low = 1n
	let high = 2n
	while ((await quoteMint(high)) < 2n) high *= 2n
	while (high - low > 1n) {
		const middle = (low + high) / 2n
		if ((await quoteMint(middle)) < 2n) low = middle
		else high = middle
	}
	return low
}
