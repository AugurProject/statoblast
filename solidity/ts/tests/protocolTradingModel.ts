// The pair owns YES and NO. INVALID stays with complete-set holders.
// Each action debits a participant and credits the pair or vice versa.
type Wallet = { yes: bigint; no: bigint; invalid: bigint; lp: bigint }
type Action = { kind: 'add'; amount: bigint } | { kind: 'remove'; amount: bigint } | { kind: 'input' | 'output'; yesForNo: boolean; amount: bigint }
const min = (a: bigint, b: bigint) => (a < b ? a : b)
const wallet = (sets: bigint): Wallet => ({ yes: sets, no: sets, invalid: sets, lp: 0n })
export function tradingModel(feeBps: bigint) {
	const reserves = wallet(0n)
	const wallets = new Map<string, Wallet>()
	const balance = (owner: string) => {
		const account = wallets.get(owner)
		if (!account) throw new Error('Unknown participant')
		return account
	}
	const mint = (owner: string, sets: bigint) => {
		const account = wallets.get(owner) ?? wallet(0n)
		account.invalid += sets
		account.yes += sets
		account.no += sets
		wallets.set(owner, account)
	}
	let supply = 0n
	const apply = (owner: string, action: Action) => {
		const account = balance(owner)
		const { amount } = action
		if (amount <= 0n) throw new Error('Invalid trade size')
		let yes = 0n
		let no = 0n
		let liquidity = 0n
		if (action.kind === 'add') {
			if (!supply) {
				yes = amount
				no = amount
				liquidity = amount - 1000n
			} else {
				const larger = reserves.yes > reserves.no ? reserves.yes : reserves.no
				yes = (amount * reserves.yes) / larger
				no = (amount * reserves.no) / larger
				liquidity = min((yes * supply) / reserves.yes, (no * supply) / reserves.no)
				yes = (liquidity * reserves.yes + supply - 1n) / supply
				no = (liquidity * reserves.no + supply - 1n) / supply
			}
			if (liquidity <= 0n) throw new Error('No liquidity minted')
		} else if (action.kind === 'remove') {
			if (amount > account.lp) throw new Error('Insufficient LP shares')
			yes = -((amount * reserves.yes) / supply)
			no = -((amount * reserves.no) / supply)
			if (!yes && !no) throw new Error('Liquidity below precision')
			liquidity = -amount
		} else {
			if (!supply) throw new Error('Empty pair')
			const [x, y] = action.yesForNo ? [reserves.yes, reserves.no] : [reserves.no, reserves.yes]
			const factor = 10000n - feeBps
			if (action.kind === 'output' && amount >= y) throw new Error('Output exceeds reserve')
			const denominator = (y - amount) * factor
			const input = action.kind === 'input' ? amount : (x * amount * 10000n + denominator - 1n) / denominator
			const output = action.kind === 'output' ? amount : (y * input * factor) / (x * 10000n + input * factor)
			if (!output) throw new Error('Trade below precision')
			yes = action.yesForNo ? input : -output
			no = action.yesForNo ? -output : input
		}
		if (yes > account.yes || no > account.no) throw new Error('Insufficient outcome shares')
		reserves.yes += yes
		reserves.no += no
		account.yes -= yes
		account.no -= no
		account.lp += liquidity
		supply += liquidity + (supply === 0n ? 1000n : 0n)
	}
	const redeem = (owner: string, amount: bigint) => {
		const account = balance(owner)
		if (amount <= 0n || amount > min(account.invalid, min(account.yes, account.no))) throw new Error('Incomplete set')
		account.invalid -= amount
		account.yes -= amount
		account.no -= amount
	}
	return { mint, apply, redeem, balance, reserves, supply: () => supply }
}
