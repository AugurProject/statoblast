import { claimPayoutDestination, winningPayout } from './claim-payout.ts'
import { isObjectRecord } from '@zoltar/core-shared/validation/guards'
import { runtimeConfig } from './config.ts'
import { abiForKind } from './abi-catalog.ts'
import { type AbiValue, type Address, getAddress, zeroAddress } from './ethereum.ts'
import type { StateRead } from './snapshots.ts'
import type { SystemContractKind } from './system-interfaces.ts'

const object = (value: unknown): Record<string, unknown> => {
	if (!isObjectRecord(value)) throw new Error('Invalid claim state object')
	return value
}
const uint = (value: unknown): bigint => {
	if (typeof value === 'bigint' && value >= 0n) return value
	if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value)
	throw new Error('Invalid claim integer')
}
const array = (value: unknown): unknown[] => {
	if (!Array.isArray(value)) throw new Error('Invalid claim array')
	return value
}
const address = (value: unknown): Address => {
	if (typeof value !== 'string') throw new Error('Invalid claim address')
	return getAddress(value)
}
const flag = (value: unknown): boolean => {
	if (typeof value !== 'boolean') throw new Error('Invalid claim status')
	return value
}

/** One id for a deposit in every game that holds or carries it: game | outcome | index in that game's list. */
const escalationDepositId = (game: Address, outcome: number, depositIndex: bigint) => (BigInt(game) << 96n) | (BigInt(outcome) << 88n) | depositIndex

type Deposit = { depositor: Address; amountAttoRep: bigint; cumulativeAmountAttoRep: bigint }
const PAGE_SIZE = 100n
const MAX_POSITIONS = 250
const UNRESOLVED = 3n
const OUTCOMES = [0, 1, 2]

/** Splits the position slots between outcomes: each gets an equal share, and what a shorter list leaves over goes to the longer ones. */
const positionShares = (counts: readonly number[]): number[] => {
	const shares = counts.map(() => 0)
	let slots = MAX_POSITIONS
	const shortestFirst = [...counts.entries()].sort(([, left], [, right]) => left - right)
	for (const [rank, [index, count]] of shortestFirst.entries()) {
		const share = Math.min(count, Math.floor(slots / (counts.length - rank)))
		shares[index] = share
		slots -= share
	}
	return shares
}

// All calls inherit the sampler's one canonical block tag. The budget fails closed
// instead of returning valid-looking evidence. Deposits have no minimum, so a list anyone can lengthen is
// truncated and flagged instead: it must not hide every other depositor's evidence. Dust on one outcome must not
// hide the others either: a final game lists its winning outcome first, an open one gives each outcome its own share.
export const sampleClaimPositions = async (gameAddress: Address, read: StateRead, state: Readonly<Record<string, unknown>>, limits = runtimeConfig.claimReconstruction) => {
	const cache = new Map<string, Promise<unknown>>()
	let reads = 0
	const call = (target: Address, kind: SystemContractKind, name: string, args: readonly AbiValue[] = []) => {
		const key = `${target.toLowerCase()}:${name}:${args.map(String).join(':')}`
		const cached = cache.get(key)
		if (cached !== undefined) return cached
		if (++reads > limits.maxReads) throw new Error(`Claim reconstruction exceeds the ${limits.maxReads}-read budget`)
		const abi = abiForKind(kind)
		if (abi === undefined) throw new Error(`Missing claim ABI ${kind}`)
		const pending = read(target, abi, name, args)
		cache.set(key, pending)
		return pending
	}
	const pool = address(await call(gameAddress, 'escalationGame', 'questionLedger'))
	const forker = address(await call(pool, 'questionLedger', 'questionForker'))
	// The sampled game first, then the games it carries deposits from: each continuation names its source,
	// and an ordinary game (no source) ends the chain.
	const lineage: Address[] = []
	for (let game = gameAddress; game !== zeroAddress; game = address(await call(game, 'escalationGame', 'sourceGame'))) {
		if (lineage.includes(game) || lineage.length >= limits.maxGenerations) throw new Error(`Carry ancestry cycle or ${limits.maxGenerations}-generation limit exceeded`)
		lineage.push(game)
	}
	let truncated = false
	const deposits = async (game: Address, outcome: number): Promise<Deposit[]> => {
		const count = uint(await call(game, 'escalationGame', 'getDepositCount', [outcome]))
		const readable = count < BigInt(limits.maxLeaves) ? count : BigInt(limits.maxLeaves)
		if (readable < count) truncated = true
		const result: Deposit[] = []
		for (let start = 0n; start < readable; start += PAGE_SIZE) {
			for (const item of array(await call(game, 'escalationGame', 'getDeposits', [outcome, start, readable - start < PAGE_SIZE ? readable - start : PAGE_SIZE]))) {
				const deposit = object(item)
				result.push({ depositor: address(deposit['depositor']), amountAttoRep: uint(deposit['amountAttoRep']), cumulativeAmountAttoRep: uint(deposit['cumulativeAmountAttoRep']) })
			}
		}
		if (BigInt(result.length) !== readable) throw new Error('Deposit list is incomplete')
		return result
	}
	const resolution = uint(state['finalQuestionResolution'])
	const poolResolution = uint(await call(forker, 'questionForker', 'getQuestionOutcome', [pool]))
	const settled = resolution !== UNRESOLVED && flag(await call(gameAddress, 'escalationGame', 'settlementInitialized'))
	// Settlement reserves every winning payout and each claim spends its own, so an empty reserve means all are paid.
	const nothingLeftToClaim = settled && uint(await call(gameAddress, 'escalationGame', 'winningReserveAttoRep')) === 0n
	const sampleOutcome = async (outcome: number) => {
		const view = object(await call(gameAddress, 'escalationGame', 'getOutcomeState', [outcome]))
		// The balance counts every deposit of the lineage, so an empty outcome has nothing to read.
		if (uint(view['balanceAttoRep']) === 0n || nothingLeftToClaim) return { outcome, view, origins: [] }
		// A final game pays no losing deposit: carried ones are not listed, its own are until settlement retires them.
		if (resolution === UNRESOLVED || resolution === BigInt(outcome)) return { outcome, view, origins: lineage }
		return { outcome, view, origins: settled ? [] : [gameAddress] }
	}
	const readableDepositCount = async (origins: readonly Address[], outcome: number) => {
		let total = 0
		for (const origin of origins) {
			const count = uint(await call(origin, 'escalationGame', 'getDepositCount', [outcome]))
			total += count < BigInt(limits.maxLeaves) ? Number(count) : limits.maxLeaves
		}
		return total
	}
	const winnerFirst = [...OUTCOMES].sort((left, right) => Number(BigInt(right) === resolution) - Number(BigInt(left) === resolution))
	const samples = []
	for (const outcome of winnerFirst) samples.push(await sampleOutcome(outcome))
	// An open game has consumed nothing, so its list lengths are the number of positions to share the slots between.
	const shares = resolution === UNRESOLVED ? positionShares(await Promise.all(samples.map(({ origins, outcome }) => readableDepositCount(origins, outcome)))) : samples.map(() => MAX_POSITIONS)
	const positions: Record<string, unknown>[] = []
	for (const [sampleIndex, { outcome, view, origins }] of samples.entries()) {
		const share = shares[sampleIndex]
		if (share === undefined) throw new Error('Missing claim position share')
		const end = Math.min(positions.length + share, MAX_POSITIONS)
		collect: for (const origin of origins) {
			const isInherited = origin !== gameAddress
			for (const [index, deposit] of (await deposits(origin, outcome)).entries()) {
				const depositIndex = BigInt(index)
				const depositId = escalationDepositId(origin, outcome, depositIndex)
				// The claiming game records consumption of its own and its carried deposits alike.
				if (flag(await call(gameAddress, 'escalationGame', 'isConsumed', [depositId]))) continue
				if (positions.length >= end) {
					truncated = true
					// Checking the rest would only spend the read budget.
					break collect
				}
				let status = 'pending'
				if (resolution !== UNRESOLVED && resolution === poolResolution) status = resolution === BigInt(outcome) ? 'claimable' : 'losing'
				else if (resolution !== poolResolution) status = 'resolution-mismatch'
				const principal = deposit.amountAttoRep
				const result = status === 'claimable' ? winningPayout({ amount: principal, cumulative: deposit.cumulativeAmountAttoRep, binding: uint(state['bindingCapitalAttoRep']), winningBalance: uint(view['balanceAttoRep']) }) : undefined
				positions.push({
					depositor: deposit.depositor.toLowerCase(),
					outcome: String(outcome),
					origin_game: origin.toLowerCase(),
					deposit_index: depositIndex.toString(),
					deposit_id: depositId.toString(),
					kind: isInherited ? 'inherited' : 'local',
					status,
					principal_atto_rep: principal.toString(),
					source_principal_atto_rep: principal.toString(),
					retained_principal_atto_rep: principal.toString(),
					reward_amount_atto_rep: principal.toString(),
					reward_cumulative_atto_rep: deposit.cumulativeAmountAttoRep.toString(),
					calculation: { binding_capital_atto_rep: state['bindingCapitalAttoRep'], winning_balance_atto_rep: uint(view['balanceAttoRep']).toString() },
					payout_atto_rep: result?.payout.toString(),
					burn_atto_rep: result?.burn.toString(),
				})
			}
		}
	}
	return { status: 'available', positions, truncated, reads, basis: `Deposits read from the claiming game and the ancestor games it carries, less those it has consumed, at this block; refresh after any claim. ${claimPayoutDestination}` }
}
