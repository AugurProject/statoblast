/**
 * The money of one fork, worked out from the rules alone. Yes is the true answer and the attacker holds every No share.
 * Amounts are whole collateral units, and one REP was worth one unit before the fall.
 * auditFalseBranchMargin.test.ts checks the model against the contracts.
 */
export type ModelStake = { size: number; choice: 'yes' | 'no' | undefined; ours: boolean /** Pledged REP, as a multiple of the least the commitment needed. */; pledge?: number /** REP added just before the fork. */; late?: number }
/** `ask` is REP per unit of collateral. The auction refuses one above its most. */
export type ModelBid = { by: 'attacker' | 'rival'; ask: number /** Share of all lots. */; share: number }
export type ModelPool = { multiplier: number /** Complete sets sold. */; sold: number /** What one REP is worth after the fall. */; repValue: number }

const DEPOSIT_RATIO = 0.95
const CARRY_LIMIT = 0.6
const MINIMUM_LOT = 1

export function falseBranchModel({ multiplier, sold, repValue }: ModelPool, stakes: readonly ModelStake[], bids: readonly ModelBid[]) {
	const pledged = ({ size, pledge = 1, late = 0 }: ModelStake) => (size * multiplier * pledge) / DEPOSIT_RATIO + late
	const sum = (value: (stake: ModelStake) => number) => stakes.reduce((total, stake) => total + value(stake), 0)
	const commitment = sum(stake => stake.size)
	const allRep = sum(pledged)
	const chosen = sum(stake => (stake.choice === undefined ? 0 : pledged(stake)))
	const carried = (choice: 'yes' | 'no') => {
		const size = sum(stake => (stake.choice === choice ? stake.size : 0))
		const rep = sum(stake => (stake.choice === choice ? pledged(stake) : 0))
		return size === 0 ? 0 : Math.max((sold * rep) / allRep, Math.min((sold * rep) / chosen, CARRY_LIMIT * multiplier * size))
	}
	const falseCollateral = carried('no')
	const shortfall = Math.max(0, sold - carried('yes'))
	const yesSize = sum(stake => (stake.choice === 'yes' ? stake.size : 0))
	const yesRep = sum(stake => (stake.choice === 'yes' ? pledged(stake) : 0))
	const unchosen = allRep - yesRep
	const departed = commitment - yesSize
	// At most twice the part of the departed commitment, or of its claims, that the repair stands for.
	const forSale = departed === 0 ? 0 : unchosen * Math.min(1, 2 * Math.max(shortfall / ((sold * departed) / commitment), MINIMUM_LOT / departed))

	const lots = Math.max(1, Math.floor(shortfall + 1e-9))
	const lot = shortfall / lots
	const most = forSale / lots
	const bought = { attacker: 0, rival: 0 }
	let price = 0
	if (shortfall > 0.01) {
		const book: { by: ModelBid['by']; ask: number; lots: number }[] = []
		for (const bid of bids) {
			const ask = bid.ask * lot
			const ahead = book.reduce((total, other) => total + (other.ask <= ask + 1e-9 ? other.lots : 0), 0)
			if (ask <= most + 1e-9 && ahead < lots) book.push({ by: bid.by, ask, lots: Math.ceil(bid.share * lots - 1e-9) })
		}
		book.sort((left, right) => (Math.abs(left.ask - right.ask) < 1e-9 ? 0 : left.ask - right.ask))
		let free = lots
		for (const bid of book) {
			const filled = Math.min(free, bid.lots)
			if (filled === 0) break
			bought[bid.by] += filled
			free -= filled
			price = bid.ask
		}
	}
	const filled = bought.attacker + bought.rival
	// Whatever is not sold belongs to the owners who chose Yes, by the commitment they brought.
	const leftover = yesSize === 0 ? 0 : unchosen - filled * price
	const ourYesRep = sum(stake => (stake.ours && stake.choice === 'yes' ? pledged(stake) : 0))
	const ourRep = sum(stake => (stake.ours ? pledged(stake) : 0))
	const share = yesSize === 0 ? 0 : sum(stake => (stake.ours && stake.choice === 'yes' ? stake.size : 0)) / yesSize
	return {
		/** Change of the attacker's wealth across the fork, with false-branch REP worth nothing. */
		net: falseCollateral - bought.attacker * lot + repValue * (bought.attacker * price + ourYesRep + leftover * share - ourRep),
		/** What holders of Yes shares are not paid. */
		short: shortfall > 0.01 ? (lots - filled) * lot : 0,
		rival: bought.rival * (repValue * price - lot),
		/** What the leftover adds to the wealth of the other owners who chose Yes. */
		othersGain: repValue * leftover * (1 - share),
		forSale,
		poolRep: yesRep + filled * price + leftover,
		mostAsk: shortfall > 0.01 ? most / lot : 0,
	}
}
