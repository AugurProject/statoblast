import { escalationGameAbi, questionLedgerAbi } from '@zoltar/bot-shared/contracts/abi'
import { type Address, zeroAddress } from '@zoltar/bot-shared/ethereum'
import { sameAddress } from '@zoltar/core-shared/evm/address'
import { genesisUniswapSeederDeployment } from '../core/genesis-uniswap.ts'
import { canonicalUintString } from '../core/units.ts'
import type { EcosystemDeployments, PoolSnapshot } from '../operations/types.ts'
import { type ChaosReadClient, contractSimulationReverted, drainConcurrent } from './discovery-client.ts'

export function relevantTokenSpenders(deployments: EcosystemDeployments, pools: readonly PoolSnapshot[], token: Address): Address[] {
	const spenders = new Map<string, Address>()
	if (deployments.uniswapV3Factory !== undefined) {
		const genesisSeeder = genesisUniswapSeederDeployment().address
		spenders.set(genesisSeeder.toLowerCase(), genesisSeeder)
	}
	spenders.set(deployments.zoltar.toLowerCase(), deployments.zoltar)
	spenders.set(deployments.openOracle.toLowerCase(), deployments.openOracle)
	for (const pool of pools) {
		if (!sameAddress(token, deployments.weth) && !sameAddress(token, pool.repToken)) continue
		spenders.set(pool.coordinator.toLowerCase(), pool.coordinator)
		if (sameAddress(token, deployments.weth) && pool.purchaseQuote !== undefined) spenders.set(pool.purchaseQuote.spender.toLowerCase(), pool.purchaseQuote.spender)
		if (sameAddress(token, pool.repToken)) {
			spenders.set(pool.address.toLowerCase(), pool.address)
			if (pool.ownQuestionForkSpender !== zeroAddress && BigInt(pool.ownQuestionForkShortfallAttoRep) > 0n) spenders.set(pool.ownQuestionForkSpender.toLowerCase(), pool.ownQuestionForkSpender)
		}
	}
	return [...spenders.values()].sort((left, right) => left.toLowerCase().localeCompare(right.toLowerCase()))
}

export function emptyEscalationDepositQuote(): PoolSnapshot['escalationDepositQuotes'][number] {
	return {
		acceptedAmountAttoRep: canonicalUintString(0n),
		maximumDepositAttoRep: canonicalUintString(0n),
		mutationExpectedSuccess: false,
		resultingCumulativeAmountAttoRep: canonicalUintString(0n),
	}
}

/** Anchored quotes for a wallet deposit into an existing game, made through its question ledger. */
export async function discoverEscalationDepositQuotes(
	client: ChaosReadClient,
	wallet: Address,
	questionLedger: Address,
	escalationGame: Address,
	requestedAmountAttoRep: bigint,
	outcomeBalancesAttoRep: readonly [bigint, bigint, bigint],
	nonDecisionThresholdAttoRep: bigint,
	blockNumber: bigint,
): Promise<PoolSnapshot['escalationDepositQuotes']> {
	const quotes: PoolSnapshot['escalationDepositQuotes'] = [emptyEscalationDepositQuote(), emptyEscalationDepositQuote(), emptyEscalationDepositQuote()]
	if (requestedAmountAttoRep === 0n) return quotes
	await drainConcurrent(
		[0, 1, 2].map(async outcome => {
			let preview: readonly [bigint, bigint]
			try {
				preview = await client.readContract({ abi: escalationGameAbi, address: escalationGame, args: [outcome, requestedAmountAttoRep], blockNumber, functionName: 'previewDepositOnOutcome' })
			} catch (error) {
				if (!contractSimulationReverted(error)) throw error
				return
			}
			const [acceptedAmountAttoRep, resultingCumulativeAmountAttoRep] = preview
			const currentBalanceAttoRep = outcomeBalancesAttoRep[outcome]
			if (currentBalanceAttoRep === undefined) throw new Error(`Escalation outcome ${outcome.toString()} is missing its anchored balance`)
			if (acceptedAmountAttoRep === 0n || acceptedAmountAttoRep > requestedAmountAttoRep || resultingCumulativeAmountAttoRep !== currentBalanceAttoRep + acceptedAmountAttoRep) {
				throw new Error(`Escalation game ${escalationGame} returned an invalid escalation deposit preview for outcome ${outcome.toString()}`)
			}
			// Authorize only a full start-bond deposit that exactly reaches the threshold. The game
			// caps an offer at the remaining room, so a deposit on this outcome that lands first makes
			// it accept less: the exact amount evidence then fails and the workflow blocks for review.
			if (acceptedAmountAttoRep !== requestedAmountAttoRep || resultingCumulativeAmountAttoRep !== nonDecisionThresholdAttoRep) return
			let mutationExpectedSuccess = false
			try {
				await client.simulateContract({ abi: questionLedgerAbi, account: wallet, address: questionLedger, args: [outcome, acceptedAmountAttoRep], blockNumber, functionName: 'depositWalletRepToEscalationGame' })
				mutationExpectedSuccess = true
			} catch (error) {
				if (!contractSimulationReverted(error)) throw error
				// A missing allowance is expected before the workflow's approval step.
			}
			quotes[outcome] = {
				acceptedAmountAttoRep: acceptedAmountAttoRep.toString(),
				maximumDepositAttoRep: requestedAmountAttoRep.toString(),
				mutationExpectedSuccess,
				resultingCumulativeAmountAttoRep: resultingCumulativeAmountAttoRep.toString(),
			}
		}),
	)
	return quotes
}

/** The REP that settling the game would burn now, or zero when it cannot settle. Settlement also succeeds with nothing left to burn. */
export async function escalationSettlementBurnAttoRep(client: ChaosReadClient, wallet: Address, escalationGame: Address, blockNumber: bigint) {
	try {
		const { result: burnedAttoRep } = await client.simulateContract({ abi: escalationGameAbi, account: wallet, address: escalationGame, blockNumber, functionName: 'settleGame' })
		return burnedAttoRep
	} catch (error) {
		if (!contractSimulationReverted(error)) throw error
		// Finality and winner-reserve guards fail closed.
		return 0n
	}
}
