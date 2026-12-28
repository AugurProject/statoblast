import { buildSecurityPoolCapitalTakeOverWithBoundsRequest, securityPoolTakeoverFill, securityPoolTakeoverSource } from '@zoltar/statoblast-shared/statoblast/securityPool'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact, statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact } from '../../../../types/contractArtifact'
import type { WriteClient } from '../clients'

/** Snapshot quote identity for tests of takeover mechanics; consent-limit tests supply explicit bounds. */
export async function takeoverRequest(client: WriteClient, underwriterLedger: Address, positionId: bigint, commitment: bigint, minimumTakeoverReward: bigint, maximumOwnAttoRep: bigint) {
	const capital = { abi: capitalArtifact.abi, address: underwriterLedger }
	const [owner, epoch, index] = await Promise.all([client.readContract({ ...capital, functionName: 'ownerAccount', args: [client.account.address] }), client.readContract({ ...capital, functionName: 'acceptedPriceEpoch' }), client.readContract({ ...capital, functionName: 'commitmentIndex' })])
	const commitments = { abi: indexArtifact.abi, address: index }
	const [position, liquidationTerms, [, totalCommitmentRawCollateral], demandRawCollateral, securityMultiplierBps, minimumCommitmentRawCollateral] = await Promise.all([
		client.readContract({ ...commitments, functionName: 'accountOf', args: [positionId] }),
		client.readContract({ ...commitments, functionName: 'liquidationTerms', args: [positionId] }),
		client.readContract({ ...capital, functionName: 'totals' }),
		client.readContract({ ...capital, functionName: 'demandRawCollateral' }),
		client.readContract({ ...capital, functionName: 'securityMultiplierBps' }),
		client.readContract({ ...capital, functionName: 'minimumCommitmentRawCollateral' }),
	])
	const [triggerPrice, conservativePrice, spare, liquidationElapsed, takeoverRewardPaidAttoRep, reporter, reporterBudgetAttoRep, repairDepositsAttoRep] = liquidationTerms
	// Even a partial fill can fulfil the pending reduction before the batch check.
	let expectedSourceBatch = position.batch
	if (triggerPrice !== 0n) {
		const source = securityPoolTakeoverSource(
			{ conservativePrice, securityMultiplierBps, totalCommitmentRawCollateral, demandRawCollateral, economics: { minimumCommitmentRawCollateral } },
			{ ...position, liquidationTerms: [triggerPrice, conservativePrice, spare], liquidationElapsed, takeoverRewardPaidAttoRep, reporterBudget: { reporter, attoRep: reporterBudgetAttoRep }, repairDepositsAttoRep },
			client.account.address,
		)
		expectedSourceBatch = securityPoolTakeoverFill(source, commitment, minimumCommitmentRawCollateral).batch
	}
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
