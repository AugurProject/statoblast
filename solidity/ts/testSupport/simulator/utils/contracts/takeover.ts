import { buildSecurityPoolCapitalTakeOverWithBoundsRequest, securityPoolTakeoverFill, securityPoolTakeoverSource } from '@zoltar/statoblast-shared/statoblast/securityPool'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact, statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact } from '../../../../types/contractArtifact'
import type { WriteClient } from '../clients'

/** Elapsed reward seconds and rewards already paid on a position's current clock. Both are zero outside liquidation. */
export async function liquidationProgress(client: WriteClient, commitmentIndex: Address, positionId: bigint) {
	const [, , , elapsed, paidAttoRep] = await client.readContract({ abi: indexArtifact.abi, address: commitmentIndex, functionName: 'liquidationTerms', args: [positionId] })
	return { elapsed, paidAttoRep }
}

/** The liquidation start to name in a takeover. Zero, for a position nobody can take over yet, stands for the report that carries the takeover. */
export async function liquidationEpochOf(client: WriteClient, underwriterLedger: Address, positionId: bigint) {
	const commitments = await client.readContract({ abi: capitalArtifact.abi, address: underwriterLedger, functionName: 'commitmentIndex' })
	return (await client.readContract({ abi: indexArtifact.abi, address: commitments, functionName: 'liquidationTerms', args: [positionId] }))[7]
}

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
	const [triggerPrice, conservativePrice, spare, liquidationElapsed, takeoverRewardPaidAttoRep, reporter, reporterBudgetAttoRep, liquidationEpoch] = liquidationTerms
	// Even a partial fill can fulfil the pending reduction before the queue check.
	let expectedSourceQueued = position.queued
	if (triggerPrice !== 0n) {
		const source = securityPoolTakeoverSource(
			{ conservativePrice, securityMultiplierBps, totalCommitmentRawCollateral, demandRawCollateral, economics: { minimumCommitmentRawCollateral } },
			{ ...position, liquidationTerms: [triggerPrice, conservativePrice, spare], liquidationElapsed, takeoverRewardPaidAttoRep, reporterBudget: { reporter, attoRep: reporterBudgetAttoRep } },
			client.account.address,
		)
		expectedSourceQueued = securityPoolTakeoverFill(source, commitment, minimumCommitmentRawCollateral).queued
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
			expectedSourceQueued,
			liquidationEpoch,
		},
	})
}
