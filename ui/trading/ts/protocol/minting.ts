import { loadMintPurchaseQuote } from './mintPurchaseQuote.js'
import { ABIS } from '@zoltar/ui-core-shared/abis.js'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import type { DeploymentConfiguration } from './config.js'
import { collateralAsset, tokenFunded } from './collateral.js'
import { securityPoolMintFee, securityPoolMintForQuotedBudget, securityPoolMintWithinBudget, type SecurityPoolMintFees } from '@zoltar/trading-shared/trading/securityPoolMint'
import { statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact, statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as servicesArtifact } from '@zoltar/ui-statoblast-shared/contractArtifact.js'
import { loadCentralSecurityPoolQuestion } from '@zoltar/ui-statoblast-shared/protocol/securityPoolState.js'
import type { PublicClient } from '@zoltar/core-shared/evm/ethereum'
import type { LiveMarket } from './liveMarket.js'

export async function loadMintFees(client: PublicClient, central: Awaited<ReturnType<typeof loadCentralSecurityPoolQuestion>>, blockNumber: bigint) {
	const target = { abi: securityPoolArtifact.abi, address: central.securityPoolAddress, blockNumber }
	const [minimumPurchaseFeeRawCollateral, annualFeeBps, purchaseFeePeriod] = await Promise.all([client.readContract({ ...target, functionName: 'minimumPurchaseFeeRawCollateral' }), client.readContract({ ...target, functionName: 'annualFeeBps' }), client.readContract({ ...target, functionName: 'purchaseFeePeriod' })])
	return { minimumPurchaseFeeRawCollateral, annualFeeBps, purchaseFeePeriod: BigInt(purchaseFeePeriod), feePrincipalRawCollateral: central.feePrincipalRawCollateral }
}

function mintWithMargin(budget: bigint, state: SecurityPoolMintFees) {
	const maximum = securityPoolMintWithinBudget(budget, state)
	if (maximum === 0n) return 0n
	// Keep one percent of the fee available for accrual before mining. The router
	// refunds everything it does not spend; the user's total collateral ceiling is unchanged.
	const margin = (securityPoolMintFee(maximum, state) + 99n) / 100n
	return securityPoolMintWithinBudget(budget > margin ? budget - margin : 0n, state)
}

export function estimateBudgetMint(market: Pick<LiveMarket, 'mintFees' | 'settlementRawCollateral' | 'shareTokenSupplyAttoShares' | 'requiresMintQuote' | 'mintQuote' | 'mintQuoteError'>, budget: bigint) {
	if (market.requiresMintQuote) return market.mintQuote?.budget === budget ? market.mintQuote.cash : undefined
	if (market.mintFees === undefined || market.mintQuoteError !== undefined || (market.shareTokenSupplyAttoShares > 0n && market.settlementRawCollateral === 0n)) return undefined
	return mintWithMargin(budget, { ...market.mintFees, cashRawCollateral: market.settlementRawCollateral, outcomeSupplyAttoShares: market.shareTokenSupplyAttoShares })
}

export async function loadBudgetMintState(client: PublicClient, market: LiveMarket, budget: bigint, blockNumber: bigint) {
	const central = await loadCentralSecurityPoolQuestion(client, market.pool, blockNumber)
	const fees = await loadMintFees(client, central, blockNumber)
	const seed = mintWithMargin(budget, { ...fees, cashRawCollateral: central.settlementRawCollateral, outcomeSupplyAttoShares: central.shareTokenSupplyAttoShares })
	if (seed === 0n) throw new Error('Collateral budget is too small to cover the security pool purchase fee')
	let estimatedResolutionFee = 0n
	// The search accepts the last amount it quotes, so the latest estimate belongs to the returned cash.
	const { cash, fee } = await securityPoolMintForQuotedBudget(budget, seed, async amount => {
		const quote = await loadMintPurchaseQuote(client, market, central.collateralCustodyAddress, amount, blockNumber)
		estimatedResolutionFee = quote.estimatedResolutionFee
		return quote.fee
	})
	return { cash, fee, estimatedResolutionFee, central }
}

export async function loadBudgetMint(client: PublicClient, market: LiveMarket, budget: bigint, blockNumber: bigint) {
	return (await loadBudgetMintState(client, market, budget, blockNumber)).cash
}

/** Budget headroom is a ceiling; ERC20 routers transfer only the mint and its actual fee. */
export function estimateBudgetSpend(market: LiveMarket, budget: bigint) {
	const cash = estimateBudgetMint(market, budget)
	if (cash === undefined || market.mintFees === undefined) return undefined
	if (market.mintQuote?.budget === budget) return cash + market.mintQuote.fee
	return cash + securityPoolMintFee(cash, { ...market.mintFees, cashRawCollateral: market.settlementRawCollateral, outcomeSupplyAttoShares: market.shareTokenSupplyAttoShares })
}

/** Recheck the actual transfer inside the final wallet guard, preserving the approved budget. */
export async function requireTokenMintFunding(client: PublicClient, configuration: DeploymentConfiguration, market: LiveMarket, account: Address, cash: bigint, budget: bigint) {
	if (!tokenFunded(market)) return
	const block = await client.getBlock()
	if (block.number === undefined) throw new Error('A mined block is required to check collateral funding')
	const blockNumber = block.number
	const central = await loadCentralSecurityPoolQuestion(client, market.pool, blockNumber)
	const fee = await client.readContract({ abi: servicesArtifact.abi, address: central.collateralCustodyAddress, functionName: 'purchaseQuote', args: [market.universeId, market.questionId, cash], blockNumber })
	const required = cash + fee
	if (required > budget) throw new Error('Purchase cost exceeds the approved budget; refresh the quote')
	const address = collateralAsset(market).token
	const [balance, allowance] = await Promise.all([client.readContract({ abi: ABIS.mainnet.erc20, address, functionName: 'balanceOf', args: [account], blockNumber }), client.readContract({ abi: ABIS.mainnet.erc20, address, functionName: 'allowance', args: [account, configuration.router], blockNumber })])
	if (balance < required) throw new Error('Insufficient collateral balance')
	if (allowance < required) throw new Error('Collateral approval required')
}

/** Components of the same input-specific quote used by the budget preview. */
export function estimatePurchaseCharges(market: LiveMarket, budget: bigint) {
	const cash = estimateBudgetMint(market, budget)
	const spent = estimateBudgetSpend(market, budget)
	if (cash === undefined || spent === undefined || market.mintFees === undefined) return undefined
	const fee = spent - cash
	// Only an authoritative quote estimates the later reporting fee.
	const estimatedResolutionFee = market.mintQuote?.budget === budget ? market.mintQuote.estimatedResolutionFee : 0n
	return { cash, fee, spent, estimatedResolutionFee }
}
