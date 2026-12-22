import { getShareId } from '@zoltar/statoblast-shared/statoblast/shareToken'
import { zeroAddress, type Address, type Hex } from '@zoltar/core-shared/evm/ethereum'
import { encodeReceiveRequest, RECEIVE_REQUEST_VERSION } from '@zoltar/trading-shared/trading/receiveRequest'
import { statoblast_tokens_ShareToken_ShareToken } from '@zoltar/ui-statoblast-shared/contractArtifact.js'
import type { DeploymentConfiguration } from './config.js'
import type { LiveMarket } from './liveMarket.js'

export const shareTokenAbi = statoblast_tokens_ShareToken_ShareToken.abi

type ReceiveMarket = Pick<LiveMarket, 'pair' | 'shareToken' | 'pool' | 'universeId' | 'questionId'>

export function shareOperationRouter(configuration: DeploymentConfiguration) {
	return configuration.router
}

function encodeReceiveBasedExitRequest(market: ReceiveMarket, side: 'YES' | 'NO', completeSetShares: bigint, maximumLongShares: bigint, minimumRawCollateral: bigint, recipient: Address, deadline: bigint): Hex {
	if (market.pair === undefined) throw new Error('The trading pool is unavailable')
	return encodeReceiveRequest([RECEIVE_REQUEST_VERSION, 0, market.pool, market.pair, side === 'YES' ? 1 : 2, completeSetShares, maximumLongShares, minimumRawCollateral, recipient, recipient, deadline])
}

export function encodeReceiveBasedRedeemRequest(market: ReceiveMarket, completeSetShares: bigint, minimumRawCollateral: bigint, recipient: Address, deadline: bigint): Hex {
	const noLongOutcome = 3 // BinaryOutcomes.BinaryOutcome.None: redemption has no directional leg.
	return encodeReceiveRequest([RECEIVE_REQUEST_VERSION, 1, market.pool, market.pair ?? zeroAddress, noLongOutcome, completeSetShares, 0n, minimumRawCollateral, recipient, recipient, deadline])
}

export function receiveBasedExitArguments(market: ReceiveMarket, side: 'YES' | 'NO', completeSetShares: bigint, maximumLongShares: bigint, minimumRawCollateral: bigint, recipient: Address, deadline: bigint) {
	const invalidTokenId = getShareId(market.universeId, 0)
	return {
		ids: [invalidTokenId, getShareId(market.universeId, side === 'YES' ? 1 : 2)],
		amounts: [completeSetShares, maximumLongShares],
		data: encodeReceiveBasedExitRequest(market, side, completeSetShares, maximumLongShares, minimumRawCollateral, recipient, deadline),
	}
}
