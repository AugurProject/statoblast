export const claimPayoutDestination = 'Payouts transfer REP to the depositor’s wallet on a successful claim.'

// Mirrors EscalationGameMath.computeWinningWithdrawal. Preserve
// each Solidity division: combining them changes one-atto rounding.
export const winningPayout = ({ amount, cumulative, binding, winningBalance }: { amount: bigint; cumulative: bigint; binding: bigint; winningBalance: bigint }) => {
	if (amount < 0n || binding < 0n || winningBalance < 0n || cumulative < amount) throw new Error('Invalid payout interval')
	const cap = binding + binding / 2n
	const eligiblePrincipal = winningBalance < cap ? winningBalance : cap
	const through = (end: bigint) => {
		if (eligiblePrincipal === 0n) return { payout: end, burn: 0n }
		const eligible = end < cap ? end : cap
		return { payout: end + (eligible * ((binding * 3n) / 5n)) / eligiblePrincipal, burn: (eligible * ((binding * 2n) / 5n)) / eligiblePrincipal }
	}
	const before = through(cumulative - amount)
	const after = through(cumulative)
	return { payout: after.payout - before.payout, burn: after.burn - before.burn }
}
