import { buildSecurityPoolCapitalTakeOverWithBoundsRequest } from '@zoltar/statoblast-shared/statoblast/securityPool'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact, statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact } from '../../../../types/contractArtifact'
import type { WriteClient } from '../clients'
import { MAX_UINT256 } from '../constants'
import { readLedgerPrice } from '../../../ledgerPrices'

/** Elapsed reward seconds and rewards already paid on a position's current clock. Both are zero outside liquidation. */
export async function liquidationProgress(client: WriteClient, commitmentIndex: Address, positionId: bigint) {
	const [, , , elapsed, paidAttoRep] = await client.readContract({ abi: indexArtifact.abi, address: commitmentIndex, functionName: 'liquidationTerms', args: [positionId] })
	return { elapsed, paidAttoRep }
}

/** Snapshot quote identity for tests of takeover mechanics; consent-limit tests supply explicit bounds. */
export async function takeoverRequest(client: WriteClient, underwriterLedger: Address, positionId: bigint, commitment: bigint, minimumTakeoverReward: bigint, maximumOwnAttoRep: bigint) {
	const capital = { abi: capitalArtifact.abi, address: underwriterLedger }
	const [owner, epoch] = await Promise.all([client.readContract({ ...capital, functionName: 'ownerAccount', args: [client.account.address] }), readLedgerPrice(client, capital.address, 'epoch')])
	return buildSecurityPoolCapitalTakeOverWithBoundsRequest({
		owner: client.account.address,
		underwriterLedger,
		positionId,
		commitment,
		minimumTakeoverReward,
		maximumOwnAttoRep,
		bounds: {
			maximumOwnerPrincipal: (1n << 256n) - 1n,
			maximumOwnerCommitment: (1n << 256n) - 1n,
			expectedTargetHealthFactorBps: owner.targetHealthFactorBps || 10_000n,
			expectedAcceptedPriceEpoch: epoch,
		},
	})
}

type ReportTakeoverOverrides = { gasLimit?: bigint; minimumReward?: bigint; maximumOwnAttoRep?: bigint; maximumOwnerPrincipal?: bigint; maximumOwnerCommitment?: bigint; expectedTargetHealthFactorBps?: bigint }

/** One entry of a report's takeover list. Tests of consent limits override the open bounds. Epoch zero accepts the price that the report creates. */
export function reportTakeover(positionId: bigint, commitment: bigint, { gasLimit = 3_000_000n, minimumReward = 0n, maximumOwnAttoRep = MAX_UINT256, ...bounds }: ReportTakeoverOverrides = {}) {
	return {
		positionId,
		gasLimit,
		request: { commitment, minimumReward, maximumOwnAttoRep, bounds: { maximumOwnerPrincipal: MAX_UINT256, maximumOwnerCommitment: MAX_UINT256, expectedTargetHealthFactorBps: 10_000n, ...bounds, expectedAcceptedPriceEpoch: 0n } },
	}
}

/** A takeover list with a single entry, as the app and the liquidator bot attach it. */
export function reportTakeovers({ positionId, commitment, ...terms }: { positionId: bigint; commitment: bigint; minimumPrice: bigint; maximumPrice: bigint; deadline: bigint }, overrides?: ReportTakeoverOverrides) {
	return { ...terms, takeovers: [reportTakeover(positionId, commitment, overrides)] }
}
