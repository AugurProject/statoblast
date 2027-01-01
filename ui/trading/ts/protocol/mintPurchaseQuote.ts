import { readRequiredMulticall } from '@zoltar/ui-zoltar-shared/protocol/core.js'
import { statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as servicesArtifact, statoblast_questions_QuestionLedger_QuestionLedger as poolArtifact } from '@zoltar/ui-statoblast-shared/contractArtifact.js'
import { reserveFinalClaims } from '@zoltar/ui-statoblast-shared/protocol/finalClaims.js'
import { shareErrors } from '@zoltar/ui-statoblast-shared/copy/protocolErrors.js'
import type { PublicClient, Address } from '@zoltar/core-shared/evm/ethereum'
import type { LiveMarket } from './liveMarket.js'

/** Quote after the purchase's own checkpoint so fractional fees use the same state. */
export async function loadMintPurchaseQuote(client: Pick<PublicClient, 'multicall'>, market: Pick<LiveMarket, 'pool' | 'universeId' | 'questionId'>, central: Readonly<{ collateralCustodyAddress: Address; underwriterLedgerAddress: Address }>, cash: bigint, blockNumber: bigint) {
	const [, , preview] = await readRequiredMulticall(
		client,
		[reserveFinalClaims(central.underwriterLedgerAddress), { abi: poolArtifact.abi, address: market.pool, functionName: 'refreshSecurityPoolFees', args: [] }, { abi: servicesArtifact.abi, address: central.collateralCustodyAddress, functionName: 'purchasePreview', args: [market.universeId, market.questionId, cash] }],
		blockNumber,
	)
	const [fee, estimatedResolutionFee, available] = preview
	if (typeof fee !== 'bigint' || typeof estimatedResolutionFee !== 'bigint' || typeof available !== 'boolean') throw new Error('Invalid purchase quote')
	if (!available) throw new Error(shareErrors.exhausted)
	return { fee, estimatedResolutionFee }
}
