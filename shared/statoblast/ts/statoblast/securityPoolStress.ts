import { parseAbi, zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { securityPoolReserveDropBps, type SecurityPoolCapitalSnapshot } from './securityPoolCapital.js'
import { decodeUint } from './securityPoolDecoding.js'
import type { SecurityPoolReadClient } from './securityPoolRead.js'

const abi = parseAbi(['function healthyCommitment(uint256 price) view returns (uint256)', 'function healthyCommitmentForNewDemand(uint256 price) view returns (uint256)'])
const unit = 10n ** 18n
const ceil = (amount: bigint, divisor: bigint) => (amount + divisor - 1n) / divisor
const max = (a: bigint, b: bigint) => (a > b ? a : b)

export type SecurityPoolStress = {
	dropPercent: number
	price: bigint
	backingRawCollateral: bigint
	retainedRawCollateral: bigint
	shortageRawCollateral: bigint
}

function priceAfterDrop(price: bigint, dropPercent: number) {
	// Price is REP per collateral, so a halving of REP doubles this price.
	return ceil(price * 100n, 100n - BigInt(dropPercent))
}

/** Opt-in read. The queue-adjusted bound excludes cash and oracle exposure checks. */
export async function loadSecurityPoolStress(client: SecurityPoolReadClient, snapshot: SecurityPoolCapitalSnapshot): Promise<SecurityPoolStress[]> {
	const { blockNumber, commitmentIndex: address, conservativePrice } = snapshot
	if (!snapshot.priceValid || conservativePrice <= 0n || snapshot.forkTime !== 0n || snapshot.importing || snapshot.frozen) throw new Error('A fresh price in an open pool is required.')
	const scenarios = await Promise.all(
		[30, Number(securityPoolReserveDropBps / 100n), 50, 60, 75].map(async dropPercent => {
			const price = priceAfterDrop(conservativePrice, dropPercent)
			const read = (functionName: string) => client.readContract({ address, abi, functionName, args: [price], blockNumber })
			const [full, retained] = await Promise.all([read('healthyCommitment'), read('healthyCommitmentForNewDemand')])
			const backingRawCollateral = decodeUint(full, 'Stressed backing')
			const retainedRawCollateral = decodeUint(retained, 'Stressed backing after queued reductions')
			if (retainedRawCollateral > backingRawCollateral || backingRawCollateral > snapshot.totalCommitmentRawCollateral) throw new Error('Inconsistent stressed backing.')
			return { dropPercent, price, backingRawCollateral, retainedRawCollateral, shortageRawCollateral: max(0n, snapshot.demandRawCollateral - backingRawCollateral) }
		}),
	)
	const [chain, block] = await Promise.all([client.getChainId(), client.getBlock({ blockNumber })])
	if (chain !== snapshot.chainId || block.hash !== snapshot.blockHash) throw new Error('Chain changed while reading capital. Refresh and try again.')
	return scenarios
}

/** Estimate one owner's contribution with all other positions and demand held fixed.
 * A deposit adds to pledged REP only. Increasing commitment also pledges idle REP.
 */
export function securityPoolPreventiveOpportunity(snapshot: SecurityPoolCapitalSnapshot, scenario: SecurityPoolStress) {
	const { ownerAccount, ownerCommitmentRawCollateral: current, securityMultiplierBps: multiplier, conservativePrice } = snapshot
	const { price, shortageRawCollateral: shortage } = scenario
	if (snapshot.owner === zeroAddress || snapshot.forkChoiceExported || snapshot.frozen || snapshot.importing || snapshot.forkTime !== 0n || !snapshot.priceValid || conservativePrice <= 0n || multiplier <= 0n) return undefined
	if (shortage <= 0n || snapshot.healthyCommitmentRawCollateral < snapshot.demandRawCollateral || price !== priceAfterDrop(conservativePrice, scenario.dropPercent)) return undefined
	const position = snapshot.positions.find(item => item.id === ownerAccount.positionId)
	if (ownerAccount.positionId !== 0n && (!position || position.batch !== 0n || position.liquidationStarted !== 0n || position.maxHealthyPrice < conservativePrice)) return undefined
	if ((position?.commitment ?? 0n) !== current) return undefined
	const pledged = position?.rep ?? 0n
	const support = (((pledged * 10_000n) / multiplier) * unit) / price
	const desired = (support < current ? support : current) + shortage
	const depositOnly = desired <= current
	const suggestedCommitmentRawCollateral = depositOnly ? current : max(desired, snapshot.economics.minimumCommitmentRawCollateral)
	const required = (amount: bigint, atPrice: bigint) => ceil(ceil(amount * atPrice, unit) * multiplier, 10_000n)
	// The index floors pooled support. Allow one raw unit for a fractional
	// contribution lost when the owner's support changes within that group.
	const stressed = required(desired < suggestedCommitmentRawCollateral ? desired + 1n : desired, price)
	const ownerFloor = required(suggestedCommitmentRawCollateral, max(snapshot.ownerConservativePrice, conservativePrice))
	const target = ceil(ownerFloor * max(10_000n, ownerAccount.targetHealthFactorBps), 10_000n)
	const additionalAttoRep = depositOnly ? max(0n, stressed - pledged) : max(0n, max(stressed, target) - snapshot.ownerPrincipalAttoRep)
	const requiresFundedReport = !depositOnly && snapshot.totalCommitmentRawCollateral + suggestedCommitmentRawCollateral - current > snapshot.oracleExposureLimitRawCollateral
	return { suggestedCommitmentRawCollateral, additionalAttoRep, requiresFundedReport, depositOnly }
}
