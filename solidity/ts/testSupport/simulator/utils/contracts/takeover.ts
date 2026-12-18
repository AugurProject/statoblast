import { buildSecurityPoolCapitalTakeOverWithBoundsRequest, securityPoolTakeoverSource } from '@zoltar/statoblast-shared/statoblast/securityPool'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact, statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact } from '../../../../types/contractArtifact'
import type { WriteClient } from '../clients'

/** Snapshot quote identity for tests of takeover mechanics; consent-limit tests supply explicit bounds. */
export async function takeoverRequest(client: WriteClient, underwriterLedger: Address, positionId: bigint, commitment: bigint, minimumTakeoverReward: bigint, maximumOwnAttoRep: bigint) {
	const capital = { abi: capitalArtifact.abi, address: underwriterLedger }
	const [owner, epoch, index] = await Promise.all([client.readContract({ ...capital, functionName: 'ownerAccount', args: [client.account.address] }), client.readContract({ ...capital, functionName: 'acceptedPriceEpoch' }), client.readContract({ ...capital, functionName: 'commitmentIndex' })])
	const commitments = { abi: indexArtifact.abi, address: index }
	const [position, liquidationTerms, [, totalCommitmentRawCollateral], demandRawCollateral, securityMultiplierBps, minimumCommitmentRawCollateral, conservativePrice] = await Promise.all([
		client.readContract({ ...commitments, functionName: 'accountOf', args: [positionId] }),
		client.readContract({ ...commitments, functionName: 'liquidationTerms', args: [positionId] }),
		client.readContract({ ...capital, functionName: 'totals' }),
		client.readContract({ ...capital, functionName: 'demandRawCollateral' }),
		client.readContract({ ...capital, functionName: 'securityMultiplierBps' }),
		client.readContract({ ...capital, functionName: 'minimumCommitmentRawCollateral' }),
		client.readContract({ ...capital, functionName: 'conservativePrice' }),
	])
	const [triggerPrice] = liquidationTerms
	// The ledger checks the batch after its own removal of unbacked commitment, which can fulfil the pending reduction. Without an auction the call reverts first.
	const expectedSourceBatch = triggerPrice === 0n ? position.batch : securityPoolTakeoverSource({ conservativePrice, securityMultiplierBps, totalCommitmentRawCollateral, demandRawCollateral, economics: { minimumCommitmentRawCollateral } }, { ...position, liquidationTerms }).batch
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
			expectedSourceBatch,
		},
	})
}
