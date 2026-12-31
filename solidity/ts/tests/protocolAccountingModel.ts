// Independent aggregate accounting. Wallet-level trading subdivides these
// claims without changing the pool's supply. No contract reads or quotes.
const scale = 1_000_000_000n
const ceil = (amount: bigint, divisor: bigint) => (amount + divisor - 1n) / divisor
const minimum = (a: bigint, b: bigint) => (a < b ? a : b)
type Economics = { annualBps: bigint; purchasePeriod: bigint }
type Stream = { weight: bigint; principal: bigint; rate: bigint }
type Position = { rep: bigint; commitment: bigint }
/** `unsold` is REP whose owners chose another branch or none. Activation shares it by the commitments in `chosen`; `dust` is what no share holds. */
type UniverseCollateralState = { cash: bigint; shares: Map<bigint, bigint>; positions: Map<string, Position>; chosen: Map<string, bigint>; unsold: bigint; dust: bigint }
const sum = (values: Iterable<bigint>) => Array.from(values).reduce((a, b) => a + b, 0n)
function required<T>(value: T | undefined) {
	if (value === undefined) throw new Error('Missing accounting entry')
	return value
}
function spend(shares: Map<bigint, bigint>, question: bigint, amount: bigint) {
	const balance = required(shares.get(question))
	if (amount <= 0n || amount > balance) throw new Error('Claim exceeds entitlement')
	shares.set(question, balance - amount)
}

export function accountingModel(origin: bigint, purchaseFee: bigint, economics?: Economics, securityMultiplierBps = 20_000n) {
	const root: UniverseCollateralState = { cash: 0n, shares: new Map(), positions: new Map(), chosen: new Map(), unsold: 0n, dust: 0n }
	const collateralStates = new Map([[origin, root]])
	const collateralState = (id: bigint) => required(collateralStates.get(id))
	/** Frozen universes and the cash no child received, which stays locked in settlement. */
	const locked = new Map<bigint, bigint>()
	let fees = 0n
	let purchases = 0n
	let repairs = 0n
	let payouts = 0n
	const underwrite = (owner: string, rep: bigint, commitment: bigint) => {
		if (locked.has(origin) || root.positions.has(owner)) throw new Error('Invalid origin position')
		root.positions.set(owner, { rep, commitment })
	}
	// For funded origin collateral states one weight unit is 1e-9 raw collateral units.
	// Keep the fraction until the whole collateral state crosses a cash boundary. Traces
	// stay inside the stream budget and supply only price-valid elapsed time.
	const streams = new Map<bigint, Stream>()
	let holdingFees = 0n
	const settleWeights = () => {
		const cash = ceil(sum([...streams.values()].map(stream => stream.weight)), scale)
		holdingFees += root.cash - cash
		root.cash = cash
	}
	const accrue = (seconds: bigint) => {
		if (seconds < 0n || !economics) throw new Error('Invalid fee interval')
		for (const stream of streams.values()) {
			if (stream.rate * seconds > stream.weight) throw new Error('Stream budget exceeded')
			stream.weight -= stream.rate * seconds
		}
		settleWeights()
	}
	const purchasesByTime: { at: bigint; fee: bigint }[] = []
	const unvested = (now: bigint) => {
		if (!economics) throw new Error('Missing vesting period')
		const period = economics.purchasePeriod
		const integral = sum(purchasesByTime.map(({ fee, at }) => fee * minimum(now - at, period)))
		return fees - integral / period
	}
	const mint = (question: bigint, amount: bigint, timestamp = 0n) => {
		if (locked.has(origin) || amount <= 0n) throw new Error('Invalid purchase')
		const supply = root.shares.get(question) ?? 0n
		let minted = amount
		let fee = purchaseFee
		if (economics) {
			const stream = streams.get(question) ?? { weight: 0n, principal: 0n, rate: 0n }
			if (supply > 0n) minted = (amount * scale * supply) / stream.weight
			if (minted === 0n) throw new Error('Purchase below share precision')
			const increment = supply === 0n ? amount * scale : ceil(stream.principal * minted, supply)
			stream.weight += supply === 0n ? amount * scale : ceil(stream.weight * minted, supply)
			stream.principal += increment
			const denominator = 10000n * 365n * 86400n
			stream.rate = ceil(stream.principal * economics.annualBps, denominator)
			const proportional = ceil(minimum(amount, ceil(increment, scale)) * economics.annualBps * economics.purchasePeriod, denominator)
			if (proportional > fee) fee = proportional
			streams.set(question, stream)
		}
		root.shares.set(question, supply + minted)
		root.cash += amount
		if (economics) settleWeights()
		purchases += amount
		fees += fee
		if (economics) purchasesByTime.push({ at: timestamp, fee })
		return minted
	}
	const redeem = (id: bigint, question: bigint, amount: bigint) => {
		if (locked.has(id)) throw new Error('Frozen collateral state')
		const live = collateralState(id)
		const total = sum(live.shares.values())
		const supply = required(live.shares.get(question))
		spend(live.shares, question, amount)
		let cash = (live.cash * amount) / total
		if (economics) {
			const stream = required(streams.get(question))
			const released = (stream.weight * amount) / supply
			cash = amount === total ? live.cash : released / scale
			stream.weight -= released
			stream.principal = ceil(stream.principal * (supply - amount), supply)
			stream.rate = ceil(stream.principal * economics.annualBps, 10000n * 365n * 86400n)
		}
		live.cash -= cash
		if (economics) settleWeights()
		payouts += cash
		return cash
	}
	// One adverse observation with no spare commitment for removing unbacked commitment. A receiver's
	// idle deposit joins its active position on the first successful fill.
	const liquidation = (owner: string, price: bigint, multiplier: bigint, minimumCommitment: bigint) => {
		const source = required(root.positions.get(owner))
		const original = source.rep
		let paid = 0n
		return (receiver: string, requested: bigint, elapsed: bigint, deposit: bigint) => {
			const target = root.positions.get(receiver) ?? { rep: 0n, commitment: 0n }
			const weight = minimum(elapsed, 7200n)
			const backing = ceil(ceil(source.commitment * price, 10n ** 18n) * multiplier, 10000n)
			const vested = (original * weight) / 7200n
			const rewardBudget = minimum((2n * (backing - source.rep) * weight) / 7200n, vested > paid ? vested - paid : 0n)
			const supported = ((((source.rep - rewardBudget) * 10000n) / multiplier) * 10n ** 18n) / price
			const full = source.commitment - (supported < minimumCommitment ? 0n : supported)
			let commitment = minimum(requested, full)
			if (commitment < source.commitment && source.commitment - commitment < minimumCommitment) commitment = source.commitment - minimumCommitment
			if (receiver === owner || commitment <= 0n || rewardBudget < 0n) throw new Error('Invalid takeover')
			const reward = (rewardBudget * commitment) / full
			const rep = target.rep + deposit + reward
			if ((((rep * 10000n) / multiplier) * 10n ** 18n) / price < target.commitment + commitment) throw new Error('Insufficient backing')
			source.rep -= reward
			source.commitment -= commitment
			paid += reward
			root.positions.set(receiver, { rep, commitment: target.commitment + commitment })
			return { reward, paid, commitment }
		}
	}
	const capital = (id: bigint) => {
		const { positions: held, dust } = collateralState(id)
		const positions = [...held.values()]
		return { rep: sum(positions.map(p => p.rep)) + dust, commitment: sum(positions.map(p => p.commitment)) }
	}
	// Child REP is reusable across siblings. Cash is partitioned once by the pledged
	// REP that chose: each branch's own share, or a share of passive providers' cash
	// too up to 60% of the security multiplier. The rest (and dust) stays locked.
	const fork = (source: bigint, choices: Map<bigint, string[]>) => {
		if (economics) throw new Error('Fork allocation requires equal share weights')
		const parent = collateralState(source)
		if (locked.has(source)) throw new Error('Already frozen')
		const remaining = new Map(parent.positions)
		const children = new Map<bigint, UniverseCollateralState>()
		for (const [id, owners] of choices) {
			if (collateralStates.has(id)) throw new Error('Duplicate branch')
			const positions = new Map<string, Position>()
			for (const owner of owners) {
				positions.set(owner, required(remaining.get(owner)))
				remaining.delete(owner)
			}
			const chosen = new Map([...positions].map(([owner, { commitment }]) => [owner, commitment] as const))
			// The same REP exists in every branch, so each one offers all that did not choose it.
			children.set(id, { cash: 0n, positions, shares: new Map(parent.shares), chosen, unsold: capital(source).rep - sum([...positions.values()].map(position => position.rep)), dust: 0n })
		}
		const commitmentOf = (state: UniverseCollateralState) => sum([...state.positions.values()].map(position => position.commitment))
		const pledgedOf = (state: UniverseCollateralState) => sum([...state.positions.values()].map(position => position.rep))
		const chosen = sum([...children.values()].map(pledgedOf))
		let rest = parent.cash
		for (const [id, child] of children) {
			const commitment = commitmentOf(child)
			if (commitment !== 0n) {
				const own = (parent.cash * pledgedOf(child)) / pledgedOf(parent)
				const carried = minimum((parent.cash * pledgedOf(child)) / chosen, (commitment * securityMultiplierBps * 6_000n) / 100_000_000n)
				child.cash = own > carried ? own : carried
			}
			rest -= child.cash
			collateralStates.set(id, child)
		}
		locked.set(source, rest)
	}
	// Uniform lots, one bid per new provider. Enumerate affordable lots in
	// stable price order instead of reproducing the on-chain auction tree.
	const repair = (id: bigint, lot: bigint, bids: { owner: string; lots: bigint; limit: bigint }[]) => {
		const child = collateralState(id)
		if (lot <= 0n || locked.has(id)) throw new Error('Invalid repair')
		const inventory = child.unsold
		const deficit = sum(child.shares.values()) - child.cash
		const fills = new Map<string, bigint>()
		let filled = 0n
		let price = 0n
		const lots = ceil(deficit, lot)
		for (const bid of [...bids].sort((a, b) => Number(a.limit - b.limit))) {
			if (bid.limit * lots > inventory) throw new Error('Ask above the share of one lot')
			if (fills.has(bid.owner) || child.positions.has(bid.owner)) throw new Error('Expected one bid per new provider')
			const next = bid.limit > price ? bid.limit : price
			let count = 0n
			while (count < bid.lots && filled * lot < deficit) {
				count++
				filled++
				price = next
			}
			fills.set(bid.owner, count)
		}
		for (const [owner, count] of fills) if (count > 0n) child.positions.set(owner, { rep: price * count, commitment: lot * count })
		const gross = filled * lot
		const net = gross > deficit ? deficit : gross
		child.cash += net
		child.unsold -= filled * price
		repairs += net
		return { fills, gross, surplus: gross - net, sold: filled * price }
	}
	// Owners who chose the branch share what it did not sell. It is burned only if nobody chose the branch.
	const activate = (id: bigint) => {
		const child = collateralState(id)
		const amount = child.unsold
		const total = sum(child.chosen.values())
		child.unsold = 0n
		if (total === 0n) return { burned: amount }
		child.dust = amount
		for (const [owner, chosen] of child.chosen) {
			const { rep, commitment } = required(child.positions.get(owner))
			const share = (amount * chosen) / total
			child.positions.set(owner, { rep: rep + share, commitment })
			child.dust -= share
		}
		return { burned: 0n }
	}
	/** Settlement holds both `settlement`, the cash that backs claims plus accrued holding fees, and `fees`, the purchase fees not yet paid to owners. */
	const custody = () => {
		let settlement = holdingFees
		for (const [id, current] of collateralStates) settlement += locked.get(id) ?? current.cash
		if (settlement + payouts !== purchases + repairs) throw new Error('Unbalanced settlement')
		return { settlement, fees, traderDelta: payouts - purchases - fees }
	}
	const position = (id: bigint, owner: string) => collateralState(id).positions.get(owner) ?? { rep: 0n, commitment: 0n }
	return {
		unvested,
		accrue,
		holdingFees: () => holdingFees,
		liquidation,
		position,
		underwrite,
		mint,
		redeem,
		capital,
		fork,
		repair,
		activate,
		unsold: (id: bigint) => collateralState(id).unsold,
		custody,
		locked: (id: bigint) => required(locked.get(id)),
		shares: (id: bigint, q: bigint) => required(collateralState(id).shares.get(q)),
		cash: (id: bigint) => collateralState(id).cash,
	}
}
