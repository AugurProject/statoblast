const AUCTION_SECONDS = 7200n
/** Most a report's sponsor can earn from a position, as a share of the maximum payout. The report's budget can lower it. */
export const securityPoolReporterFeeBps = 200n
/** The settlement payment grows from zero to the whole bounty over this time after a report can be settled. */
export const securityPoolSettlementBountyRampSeconds = 300n
const REPORTER_FEE_STAKE_DIVISOR = 10n

/** Mirror `settlementPaymentAttoEth`: what completing a report pays `elapsed` seconds after it can be settled. */
export function securityPoolSettlementPaymentAttoEth(bountyAttoEth: bigint, elapsed: bigint) {
	const vested = elapsed < securityPoolSettlementBountyRampSeconds ? elapsed : securityPoolSettlementBountyRampSeconds
	return (bountyAttoEth * vested * vested) / securityPoolSettlementBountyRampSeconds ** 2n
}

/** The fee a report's sponsor can still earn from the positions whose reward clock the report started. */
export type SecurityPoolReporterBudget = { reporter: string; attoRep: bigint }

/** Fee budget of a report accepted at `price`: a tenth of the minimum report collateral, paid in REP. */
export function securityPoolReporterBudgetAttoRep(minimumReportRawCollateral: bigint, price: bigint) {
	return ((minimumReportRawCollateral / REPORTER_FEE_STAKE_DIVISOR) * price) / 10n ** 18n
}

/** Mirror `SecurityPoolCapitalMath.payoutRemaining`: the REP a full repair takes from the source, and the reporter's part. */
function securityPoolPayout(rep: bigint, paid: bigint, elapsed: bigint, shortfall: bigint, budget: bigint) {
	const scale = AUCTION_SECONDS * 10_000n
	const rewardWeight = (elapsed < AUCTION_SECONDS ? elapsed : AUCTION_SECONDS) * 10_000n
	const feeWeight = budget === 0n ? 0n : AUCTION_SECONDS * securityPoolReporterFeeBps
	const weight = rewardWeight + feeWeight < scale ? rewardWeight + feeWeight : scale
	if (weight === 0n) return { payout: 0n, reporterFee: 0n }
	const vested = ((rep + paid) * weight) / scale
	const unpaid = vested > paid ? vested - paid : 0n
	const repair = (2n * shortfall * weight) / scale
	const available = unpaid < repair ? unpaid : repair
	const fee = (available * feeWeight) / weight
	const reporterFee = fee < budget ? fee : budget
	const payout = (available * rewardWeight) / weight + reporterFee
	return { payout: payout < available ? payout : available, reporterFee }
}

/**
 * Quote a full takeover after the available unpaid cut. A cut that restores backing needs no transfer.
 * For a paid transfer, use securityPoolTakeoverFill to determine the proportional cut.
 * A `receiver` that sponsored the report behind the clock keeps the reporter fee with its reward.
 */
export function securityPoolTakeoverSource(
	snapshot: { timestamp?: bigint; conservativePrice: bigint; securityMultiplierBps: bigint; totalCommitmentRawCollateral: bigint; demandRawCollateral: bigint; economics: { minimumCommitmentRawCollateral: bigint } },
	position: {
		rep: bigint
		commitment: bigint
		batch: bigint
		targetCommitment: bigint
		liquidationTerms?: readonly [bigint, bigint, bigint] | undefined
		liquidationStarted?: bigint
		takeoverRewardPaidAttoRep?: bigint
		/** REP the owner added since the reward clock started. It lowers the shortfall but not the pledge ceiling. */
		repairDepositsAttoRep?: bigint | undefined
		liquidationElapsed?: bigint
		owner?: string
		reporterBudget?: SecurityPoolReporterBudget | undefined
	},
	receiver?: string,
) {
	const [, conservativePrice, allowance] = position.liquidationTerms?.[0] ? position.liquidationTerms : [undefined, snapshot.conservativePrice, undefined]
	if (conservativePrice <= 0n || snapshot.securityMultiplierBps <= 0n) throw new Error('Takeover requires a valid collateral price and multiplier')
	const minimum = snapshot.economics.minimumCommitmentRawCollateral
	const backing = (position.rep * 10_000n) / snapshot.securityMultiplierBps
	const supported = (backing * 10n ** 18n) / conservativePrice
	const available = snapshot.totalCommitmentRawCollateral > snapshot.demandRawCollateral ? snapshot.totalCommitmentRawCollateral - snapshot.demandRawCollateral : 0n
	const spare = allowance !== undefined && allowance < available ? allowance : available
	// A cut to the backing would leave a fully covered position below the minimum. Only its queued target or an exit can shrink it.
	const minimumBlocked = allowance !== undefined && supported < minimum && supported < position.commitment && spare >= position.commitment - supported
	// The ledger cuts to a queued target that is above the backing. The position stays in liquidation.
	const targetCut = minimumBlocked && position.targetCommitment > supported && position.targetCommitment < position.commitment ? position.commitment - position.targetCommitment : 0n
	let removed = 0n
	if (!minimumBlocked && supported < position.commitment) {
		const reduction = position.commitment - supported
		removed = reduction < spare ? reduction : spare
		// What the removal leaves stays the owner's live commitment, so the cut shrinks to leave at least the minimum.
		const rest = position.commitment - removed
		if (rest !== 0n && rest < minimum) removed = position.commitment > minimum ? position.commitment - minimum : 0n
	}
	if (position.rep !== 0n && removed === position.commitment) removed = 0n
	const commitment = position.commitment - removed
	const reductionFulfilled = clearsReduction(removed, commitment, position.targetCommitment)
	const started = position.liquidationStarted ?? 0n
	const elapsed = position.liquidationElapsed ?? (started === 0n || snapshot.timestamp === undefined || snapshot.timestamp <= started ? 0n : snapshot.timestamp - started)
	const takeoverRewardPaidAttoRep = position.takeoverRewardPaidAttoRep ?? 0n
	// Use all available relief before trimming a cut to the position minimum.
	// A larger mandatory transfer must not inflate the reward. Round up at each conversion.
	const rewardCommitment = position.commitment > spare ? position.commitment - spare : 0n
	const base = (rewardCommitment * conservativePrice + 10n ** 18n - 1n) / 10n ** 18n
	const required = (base * snapshot.securityMultiplierBps + 9999n) / 10_000n
	const shortfall = required > position.rep ? required - position.rep : 0n
	// The pledge ceiling includes earlier payments. The live shortfall already
	// reflects earlier transfers, so its ceiling needs no further deduction.
	const budget = position.reporterBudget
	// An owner who funded the report cannot use the fee to free its own pledge.
	const ownReport = budget !== undefined && sameParty(budget.reporter, position.owner)
	const unpaid = securityPoolPayout(position.rep - (position.repairDepositsAttoRep ?? 0n), takeoverRewardPaidAttoRep, elapsed, shortfall, budget === undefined || ownReport ? 0n : budget.attoRep)
	const healthy = commitment <= supported
	const { payout: maximumPayout, reporterFee: maximumReporterFee } = minimumBlocked || healthy ? { payout: 0n, reporterFee: 0n } : unpaid
	const receiverIsReporter = budget !== undefined && sameParty(budget.reporter, receiver)
	const maximumTakeoverReward = receiverIsReporter ? maximumPayout : maximumPayout - maximumReporterFee
	const repairSupported = ((((position.rep - maximumPayout) * 10_000n) / snapshot.securityMultiplierBps) * 10n ** 18n) / conservativePrice
	let maximumTakeoverCommitment = !minimumBlocked && commitment > repairSupported ? commitment - repairSupported : 0n
	if (maximumTakeoverCommitment !== 0n && commitment - maximumTakeoverCommitment < minimum) maximumTakeoverCommitment = commitment
	return {
		removed,
		conservativePrice,
		securityMultiplierBps: snapshot.securityMultiplierBps,
		originalBatch: position.batch,
		originalTargetCommitment: position.targetCommitment,
		maximumTakeoverCommitment,
		/** REP the receiver earns, including the reporter fee when it sponsored the report. */
		maximumTakeoverReward,
		/** REP leaving the source: the reward plus a fee owed to another reporter. */
		maximumPayout,
		maximumReporterFee,
		receiverIsReporter,
		commitment,
		rep: position.rep,
		batch: reductionFulfilled ? 0n : position.batch,
		targetCommitment: reductionFulfilled ? 0n : position.targetCommitment,
		healthy,
		minimumBlocked,
		/** Commitment a free cut removes to reach the queued target when the backing is below the minimum. */
		targetCut,
	}
}

function sameParty(left: string, right: string | undefined) {
	return right !== undefined && left.toLowerCase() === right.toLowerCase()
}

function clearsReduction(removed: bigint, commitment: bigint, target: bigint) {
	return removed !== 0n && target !== 0n && commitment <= target
}

/** Clamp a requested fill to a legal source remainder and allocate only its share of the current reward and reporter fee. */
export function securityPoolTakeoverFill(source: ReturnType<typeof securityPoolTakeoverSource>, requested: bigint, minimum: bigint) {
	let commitment = requested < source.maximumTakeoverCommitment ? requested : source.maximumTakeoverCommitment
	if (source.commitment - commitment !== 0n && source.commitment - commitment < minimum) commitment = source.commitment > minimum ? source.commitment - minimum : 0n
	const share = (amount: bigint) => (source.maximumTakeoverCommitment === 0n ? 0n : (amount * commitment) / source.maximumTakeoverCommitment)
	const payout = share(source.maximumPayout)
	// Rounding favors the receiver, as in the ledger.
	const reporterFee = source.receiverIsReporter ? 0n : share(source.maximumReporterFee)
	// The reduction batch depends on the cut applied before the paid transfer.
	const removed = source.maximumTakeoverCommitment === 0n ? source.removed : (source.removed * commitment) / source.maximumTakeoverCommitment
	const beforeTransfer = source.commitment + source.removed - removed
	const fulfilled = clearsReduction(removed, beforeTransfer, source.originalTargetCommitment)
	return {
		commitment,
		takeoverReward: payout - reporterFee,
		/** Fee paid to a reporter other than the receiver. */
		reporterFee,
		/** REP the source gives up, unless the transfer closes it. */
		payout,
		removed,
		batch: fulfilled ? 0n : source.originalBatch,
		targetCommitment: fulfilled ? 0n : source.originalTargetCommitment,
		remainingCommitment: beforeTransfer - commitment,
	}
}

// A larger vested payout can leave the owner short even if the transfer still
// clears the receiver's minimum reward. Check the actual rounded transfer.
export function securityPoolFillRestoresSource(source: ReturnType<typeof securityPoolTakeoverSource>, fill: ReturnType<typeof securityPoolTakeoverFill>, minimum: bigint) {
	const units = ((source.rep - fill.payout) * 10_000n) / source.securityMultiplierBps
	return fill.remainingCommitment > 0n && fill.remainingCommitment >= minimum && fill.remainingCommitment <= (units * 10n ** 18n) / source.conservativePrice
}

/**
 * Find a smaller paid transfer that restores the source instead of closing it.
 * The upper bound must itself restore a legal remainder. Each retained candidate
 * is checked with both integer floors, so rounding can skip a smaller solution
 * but cannot produce an underbacked quote. Receiver limits are checked separately.
 */
export function securityPoolRestorativeFill(source: ReturnType<typeof securityPoolTakeoverSource>, minimum: bigint) {
	if (minimum <= 0n || source.maximumTakeoverCommitment !== source.commitment || source.commitment <= minimum || source.maximumTakeoverReward === 0n) return undefined
	const candidate = (requested: bigint) => {
		const fill = securityPoolTakeoverFill(source, requested, minimum)
		return securityPoolFillRestoresSource(source, fill, minimum) ? fill : undefined
	}
	let best = candidate(source.commitment - minimum)
	if (best === undefined) return undefined
	let low = 1n
	while (low < best.commitment) {
		const middle: bigint = (low + best.commitment) / 2n
		const smaller = candidate(middle)
		if (smaller === undefined) low = middle + 1n
		else best = smaller
	}
	return best.takeoverReward > 0n ? best : undefined
}
