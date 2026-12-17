import { beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { encodeFunctionData, type Address, type Hex } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_securityPool_settlement_SecurityPoolCollateralLedger_SecurityPoolCollateralLedger as artifact } from '../types/contractArtifact'
import { deployCollateralLedger } from '../testSupport/boundClones'
import { useIsolatedAnvilNode } from '../testSupport/simulator/useIsolatedAnvilNode'
import type { AnvilWindowEthereum } from '../testSupport/simulator/AnvilWindowEthereum'
import { createWriteClient, type WriteClient } from '../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../testSupport/simulator/utils/constants'
import { setupTestAccounts } from '../testSupport/simulator/utils/utilities'

// Stateful fuzz of SecurityPoolCollateralLedger collateral accounting against an eager, per-question
// reference model (no trees, no lazy fees, no prefix sums). The model predicts for EVERY
// operation whether it must succeed and the exact resulting state; any difference fails.
// Long run: AUDIT_FUZZ_SEEDS=40 AUDIT_FUZZ_FIRST_SEED=1 AUDIT_FUZZ_STEPS=150 AUDIT_FUZZ_SHRINK_MS=60000 bun ./tooling/testing/bun-test.mts --timeout 3000000 solidity/ts/tests/auditCollateralLedgerFuzz.test.ts

const SEEDS = Number(process.env['AUDIT_FUZZ_SEEDS'] ?? '6')
const FIRST_SEED = Number(process.env['AUDIT_FUZZ_FIRST_SEED'] ?? '1')
// Seeds 9100038 and 51312 (#1463, minimum outcome rate 1 attoETH) erode a question with a fee stream until the next mint
// exceeds the settlement principal bound.
const PRINCIPAL_BOUND_SEEDS = [9100038, 51312]
const REGRESSION_SEEDS = process.env['AUDIT_FUZZ_SEEDS'] === undefined ? PRINCIPAL_BOUND_SEEDS : []
const STEPS = Number(process.env['AUDIT_FUZZ_STEPS'] ?? '150')
const SHRINK_MS = Number(process.env['AUDIT_FUZZ_SHRINK_MS'] ?? '60000')
const QUESTIONS = [1, 2, 3, 4, 5, 6] as const
const SCALE = 10n ** 18n
const UNIT_SCALE = 10n ** 9n
const ceilDiv = (n: bigint, d: bigint) => (n + d - 1n) / d
const UNIT_BOUND = 1n << 128n
const RESPONSE = 259_200
const START = 1_000
const MAX_COLLATERAL_STATES = 8

const makeRandom = (seed: number) => {
	let state = BigInt(seed) * 0x9e3779b97f4a7c15n + 1n
	const next = () => {
		state ^= (state << 13n) & 0xffffffffffffffffn
		state ^= state >> 7n
		state ^= (state << 17n) & 0xffffffffffffffffn
		return state & 0xffffffffffffffffn
	}
	return {
		int: (maxExclusive: number) => Number(next() % BigInt(maxExclusive)),
		big: (maxInclusive: bigint) => (maxInclusive <= 0n ? 0n : ((next() << 128n) | (next() << 64n) | next()) % (maxInclusive + 1n)),
		pick: <T>(items: readonly T[]): T => {
			const item = items[Number(next() % BigInt(items.length))]
			if (item === undefined) throw new Error('empty pick')
			return item
		},
	}
}
type Random = ReturnType<typeof makeRandom>

type Op =
	| { k: 'mint'; b: number; q: number; cash: bigint; ts: number }
	| { k: 'redeem'; b: number; q: number; shares: bigint; ts: number }
	| { k: 'fee'; b: number; q: number; rate: bigint; end: number; ts: number }
	| { k: 'sched'; b: number; q: number; finalAfter: number; ts: number }
	| { k: 'freeze'; b: number; ts: number }
	| { k: 'enable'; b: number; on: boolean; ts: number }
	| { k: 'clock'; b: number; native: number }
	| { k: 'collect'; b: number; amount: bigint }
	| { k: 'seal'; b: number; ts: number }
	| { k: 'child'; b: number; cash: bigint }
	| { k: 'finalize'; b: number; q: number; ts: number }
	| { k: 'repair'; b: number }
const show = (value: unknown) => JSON.stringify(value, (_key, item) => (typeof item === 'bigint' ? `${item}n` : item))

// principal mirrors principalUnits: claim weights at mint, scaled down by redemptions, untouched by fees.
type ModelQuestion = { units: bigint; supply: bigint; principal: bigint; finalAfter: number; rate: bigint; feeEnd: number; frozen: number }
type ModelCollateralState = {
	remainder: bigint
	targetNumerator: bigint
	targetDenominator: bigint
	cash: bigint
	units: bigint
	feeCash: bigint
	ts: number
	offset: number
	isSealed: boolean
	enabled: boolean
	minimumFinalAfter: number
	depth: number
	children: number
	questions: Map<number, ModelQuestion>
	// conservation trackers (chain-observed)
	cashIn: bigint
	cashPaid: bigint
	feesAccrued: bigint
	// Times the collateral state emptied and reset its index; an operation that resets may legitimately raise the index.
	empties: number
	// The one frozen state pooling claims that matured here below target, and the target they left at.
	reserve: number
	reserveNumerator: bigint
	reserveDenominator: bigint
}
type ModelFrozen = { cash: bigint; units: bigint; source: number }

// Price the public view directly from the eager model. An inherited reserve
// still determines the displayed principal even when only its source can pay.
const cashProjection = (question: ModelQuestion, active: ModelCollateralState, reserve: ModelFrozen | undefined) => {
	const basket = reserve ?? active
	const net = basket.cash * UNIT_SCALE - (reserve === undefined ? active.remainder : 0n)
	return {
		wholeUnits: ceilDiv(question.units, UNIT_SCALE),
		principalCash: basket.units === 0n ? 0n : ceilDiv(question.principal * net, basket.units * UNIT_SCALE),
		scaledRate: basket.units === 0n ? 0n : (question.rate * net) / basket.units,
	}
}

// granularity mirrors the collateral state's feeEndGranularity: stream ends round down to a multiple of it.
type Model = { collateralStates: Map<number, ModelCollateralState>; frozen: Map<number, ModelFrozen>; minimum: bigint; granularity: bigint }
const FEE_END_LIMIT = 1n << 33n

const emptyQuestion = (): ModelQuestion => ({ units: 0n, supply: 0n, principal: 0n, finalAfter: 0, rate: 0n, feeEnd: 0, frozen: 0 })
const questionOf = (collateralState: ModelCollateralState, id: number) => {
	let state = collateralState.questions.get(id)
	if (state === undefined) {
		state = emptyQuestion()
		collateralState.questions.set(id, state)
	}
	return state
}
const cashFor = (cash: bigint, units: bigint, redeemed: bigint, remainder = 0n) => {
	if (redeemed === 0n) return 0n
	return redeemed === units ? cash : ((cash * UNIT_SCALE - remainder) * redeemed) / (units * UNIT_SCALE)
}
const reserved = (model: Model, supply: bigint) => (supply * model.minimum + SCALE - 1n) / SCALE
const netCash = (collateralState: ModelCollateralState) => collateralState.cash * UNIT_SCALE - collateralState.remainder
const requiredCash = (collateralState: ModelCollateralState) => ceilDiv(ceilDiv(collateralState.units * collateralState.targetNumerator, collateralState.targetDenominator) + collateralState.remainder, UNIT_SCALE)
const isCashFunded = (collateralState: ModelCollateralState) => collateralState.cash >= requiredCash(collateralState)
const repairDeficit = (model: Model, collateralState: ModelCollateralState) => {
	const frozen = model.frozen.get(collateralState.reserve)
	const missing = (target: bigint, cash: bigint) => (target > cash ? target - cash : 0n)
	return {
		active: missing(requiredCash(collateralState), collateralState.cash),
		reserve: frozen === undefined ? 0n : missing(ceilDiv(ceilDiv(frozen.units * collateralState.reserveNumerator, collateralState.reserveDenominator), UNIT_SCALE), frozen.cash),
	}
}
const isFunded = (collateralState: ModelCollateralState) => isCashFunded(collateralState) && collateralState.enabled
const feeBudget = (model: Model, collateralState: ModelCollateralState, state: ModelQuestion) => {
	// A paused stream starts earning only after the active shortfall has been filled.
	const net = netCash(collateralState) + repairDeficit(model, collateralState).active * UNIT_SCALE
	if (net === 0n || collateralState.units === 0n) return 0n
	const floor = reserved(model, state.supply)
	if (floor > (state.units * net) / (collateralState.units * UNIT_SCALE)) return 0n
	const floorUnits = ceilDiv(floor * collateralState.units * UNIT_SCALE, net)
	return state.units > floorUnits ? state.units - floorUnits : 0n
}
const clearEmpty = (collateralState: ModelCollateralState) => {
	if (collateralState.units === 0n) {
		collateralState.empties += 1
		collateralState.remainder = 0n
		collateralState.targetNumerator = 1n
		collateralState.targetDenominator = 1n
	}
}
// #1827: rounding dust backs no unit. It joins the fee carry, and every whole raw unit moves to fee escrow.
// #1832: a mint's dust includes the purchased fraction of a share, so it can exceed one raw unit.
const carryDust = (collateralState: ModelCollateralState, dust: bigint) => {
	collateralState.remainder += dust
	const escrowed = collateralState.remainder / UNIT_SCALE
	collateralState.remainder %= UNIT_SCALE
	collateralState.cash -= escrowed
	collateralState.feeCash += escrowed
	collateralState.feesAccrued += escrowed
}
// Only the final removal takes every remaining raw unit. Partial removals from a funded collateral state carry
// their dust, except a fork seal's freeze; in runoff it stays as backing for the underfunded units.
const releaseUnits = (collateralState: ModelCollateralState, units: bigint, carry = true) => {
	let cash = collateralState.cash
	if (units !== collateralState.units) {
		const value = (units * netCash(collateralState)) / collateralState.units
		cash = value / UNIT_SCALE
		if (carry && isCashFunded(collateralState)) carryDust(collateralState, value % UNIT_SCALE)
	}
	collateralState.cash -= cash
	collateralState.units -= units
	clearEmpty(collateralState)
	return cash
}
const initialModel = (minimum: bigint, granularity: bigint): Model => ({
	minimum,
	granularity,
	frozen: new Map(),
	collateralStates: new Map([
		[
			1,
			{
				cash: 0n,
				units: 0n,
				remainder: 0n,
				targetNumerator: 1n,
				targetDenominator: 1n,
				feeCash: 0n,
				ts: START,
				offset: 0,
				isSealed: false,
				enabled: true,
				minimumFinalAfter: 0,
				depth: 0,
				children: 0,
				questions: new Map(),
				cashIn: 0n,
				cashPaid: 0n,
				feesAccrued: 0n,
				empties: 0,
				reserve: 0,
				reserveNumerator: 1n,
				reserveDenominator: 1n,
			},
		],
	]),
})
const cloneModel = (model: Model): Model => ({
	minimum: model.minimum,
	granularity: model.granularity,
	frozen: new Map([...model.frozen].map(([id, value]) => [id, { ...value }])),
	collateralStates: new Map([...model.collateralStates].map(([id, value]) => [id, { ...value, questions: new Map([...value.questions].map(([questionId, state]) => [questionId, { ...state }])) }])),
})

type Outcome = { ok: true; touched: number[]; frozenTouched: number[]; paid?: bigint; wholeUnitsBurned?: bigint; created?: number } | { ok: false; why: string }
const reject = (why: string): Outcome => ({ ok: false, why })

const isMature = (collateralState: ModelCollateralState, state: ModelQuestion) => collateralState.ts > collateralState.minimumFinalAfter && state.finalAfter !== 0 && state.finalAfter < collateralState.ts

// Reference semantics. Mutates `model`; callers clone first and discard on rejection.
const advance = (model: Model, collateralStateId: number, collateralState: ModelCollateralState, ts: number, frozenTouched: number[], maturity?: number | 'all', carryDust = true): string | undefined => {
	if (ts < collateralState.ts) return 'clock backwards'
	const before = collateralState.ts + collateralState.offset
	const after = ts + collateralState.offset
	if (isFunded(collateralState) && after > before) {
		let fees = 0n
		for (const state of collateralState.questions.values()) {
			if (state.frozen !== 0 || state.rate === 0n) continue
			const seconds = Math.min(after, state.feeEnd) - Math.min(before, state.feeEnd)
			if (seconds <= 0) continue
			const fee = state.rate * BigInt(seconds)
			state.units -= fee
			if (state.units < 0n) throw new Error('MODEL: fee exhausted question weights')
			fees += fee
		}
		const earned = (fees * netCash(collateralState)) / (collateralState.units === 0n ? 1n : collateralState.units) + collateralState.remainder
		const paid = earned / UNIT_SCALE
		collateralState.remainder = earned % UNIT_SCALE
		collateralState.cash -= paid
		collateralState.units -= fees
		collateralState.feeCash += paid
		collateralState.feesAccrued += paid
	}
	collateralState.ts = ts
	if (maturity === undefined) return undefined
	const candidates = maturity === 'all' ? [...collateralState.questions.values()] : [questionOf(collateralState, maturity)]
	const due = candidates.filter(state => state.frozen === 0 && isMature(collateralState, state))
	const matured = due.reduce((total, state) => total + state.units, 0n)
	if (matured === 0n) return undefined
	// Only a fork seal's freeze keeps its rounding dust with the live units.
	const funded = isCashFunded(collateralState)
	const { targetNumerator, targetDenominator } = collateralState
	const cash = releaseUnits(collateralState, matured, carryDust)
	const shared = funded ? undefined : model.frozen.get(collateralState.reserve)
	const frozenId = shared === undefined ? model.frozen.size + 1 : collateralState.reserve
	model.frozen.set(frozenId, { cash: cash + (shared?.cash ?? 0n), units: matured + (shared?.units ?? 0n), source: collateralStateId })
	if (!funded && shared === undefined) Object.assign(collateralState, { reserve: frozenId, reserveNumerator: targetNumerator, reserveDenominator: targetDenominator })
	for (const state of due) state.frozen = frozenId
	frozenTouched.push(frozenId)
	return undefined
}

const apply = (model: Model, op: Op, blockTime: number): Outcome => {
	const collateralState = model.collateralStates.get(op.b)
	if (collateralState === undefined) return reject('unknown collateral state')
	const frozenTouched: number[] = []
	const touched = [op.b]
	const active = () => (collateralState.isSealed ? 'sealed' : undefined)
	switch (op.k) {
		case 'mint': {
			const problem = active() ?? advance(model, op.b, collateralState, op.ts, frozenTouched)
			if (problem !== undefined) return reject(problem)
			if (!isCashFunded(collateralState)) return reject('runoff')
			if (op.cash === 0n) return reject('zero funding')
			const state = questionOf(collateralState, op.q)
			if (state.frozen !== 0 || state.finalAfter !== 0) return reject('mint closed')
			const added = collateralState.units === 0n ? op.cash * UNIT_SCALE : (op.cash * UNIT_SCALE * collateralState.units) / netCash(collateralState)
			if (added === 0n || (collateralState.units !== 0n && (added * netCash(collateralState)) / collateralState.units < (op.cash - 1n) * UNIT_SCALE)) return reject('unit precision')
			let shares: bigint
			if (state.supply === 0n) {
				if (state.units !== 0n) throw new Error('MODEL: units without supply')
				shares = op.cash
			} else {
				if (state.units === 0n) return reject('exhausted')
				if ((((state.units * netCash(collateralState)) / collateralState.units) * (SCALE / UNIT_SCALE)) / state.supply < model.minimum) return reject('below minimum')
				shares = (added * state.supply) / state.units
			}
			if (shares === 0n) return reject('no shares')
			// #1832: an existing question credits only what its whole new shares are worth, rounded up for the incumbents.
			const credited = state.supply === 0n ? added : ceilDiv(shares * state.units, state.supply)
			// A fee-eroded question mints many shares per weight, so its principal can outgrow the bound.
			const principal = state.principal + (state.supply === 0n ? added : ceilDiv(state.principal * shares, state.supply))
			if (principal >= UNIT_BOUND) return reject('principal precision bound')
			if (collateralState.units + added >= UNIT_BOUND || collateralState.cash + op.cash >= UNIT_BOUND) return reject('precision bound')
			const dust = collateralState.units === 0n ? 0n : op.cash * UNIT_SCALE - ceilDiv(credited * netCash(collateralState), collateralState.units)
			// I-SHARE-ROUNDING: the mint raises the question's units per share by under one scaled unit.
			if ((state.units + credited) * state.supply - state.units * (state.supply + shares) >= (state.supply === 0n ? 1n : state.supply)) throw new Error('MODEL: mint raised units per share')
			state.units += credited
			state.supply += shares
			state.principal = principal
			collateralState.cash += op.cash
			collateralState.units += credited
			carryDust(collateralState, dust)
			collateralState.cashIn += op.cash
			return { ok: true, touched, frozenTouched }
		}
		case 'redeem': {
			if (!collateralState.isSealed) {
				const problem = advance(model, op.b, collateralState, op.ts, frozenTouched, op.q)
				if (problem !== undefined) return reject(problem)
			}
			const state = questionOf(collateralState, op.q)
			if (op.shares === 0n || op.shares > state.supply) return reject('invalid burn')
			const burned = op.shares === state.supply ? state.units : (state.units * op.shares) / state.supply
			let cash: bigint
			let availableCash: bigint
			if (state.frozen === 0) {
				if (collateralState.isSealed) return reject('use child')
				availableCash = collateralState.cash
				cash = releaseUnits(collateralState, burned)
			} else {
				const frozen = model.frozen.get(state.frozen)
				if (frozen === undefined) throw new Error('MODEL: missing frozen collateral state')
				if (frozen.source !== op.b) return reject('use source final claim')
				availableCash = frozen.cash
				cash = cashFor(frozen.cash, frozen.units, burned)
				frozen.cash -= cash
				frozen.units -= burned
				frozenTouched.push(state.frozen)
			}
			// A payout is bounded by its own active or frozen collateral state's cash custody.
			if (cash > availableCash) throw new Error(`MODEL: redemption pays ${cash} beyond its collateralState's ${availableCash} cash`)
			state.units -= burned
			state.principal = ceilDiv(state.principal * (state.supply - op.shares), state.supply)
			state.rate = (state.rate * (state.supply - op.shares)) / state.supply
			state.supply -= op.shares
			collateralState.cashPaid += cash
			return { ok: true, touched, frozenTouched, paid: cash, wholeUnitsBurned: ceilDiv(burned, UNIT_SCALE) }
		}
		case 'fee': {
			const problem = active() ?? advance(model, op.b, collateralState, op.ts, frozenTouched)
			if (problem !== undefined) return reject(problem)
			const state = questionOf(collateralState, op.q)
			if (state.frozen !== 0) return reject('final claim fees closed')
			const clock = collateralState.ts + collateralState.offset
			let rate = op.rate
			let end = op.end
			if (rate !== 0n) {
				if (state.finalAfter !== 0 || end <= clock) return reject('invalid interval')
				const affordable = BigInt(clock) + feeBudget(model, collateralState, state) / rate
				const requested = BigInt(end) < FEE_END_LIMIT ? BigInt(end) : FEE_END_LIMIT - 1n
				let last = requested < affordable ? requested : affordable
				last -= last % model.granularity
				if (last <= BigInt(clock)) rate = 0n
				else end = Number(last)
			}
			state.rate = rate
			state.feeEnd = rate === 0n ? 0 : end
			return { ok: true, touched, frozenTouched }
		}
		case 'sched': {
			const problem = active() ?? advance(model, op.b, collateralState, op.ts, frozenTouched)
			if (problem !== undefined) return reject(problem)
			const state = questionOf(collateralState, op.q)
			if (state.frozen !== 0) return reject('final claim fees closed')
			if (isMature(collateralState, state)) return reject('final claim immutable')
			if (op.finalAfter !== 0 && op.finalAfter < op.ts) return reject('finality elapsed')
			// Scheduling stops the question's fee stream.
			state.rate = 0n
			state.feeEnd = 0
			state.finalAfter = op.finalAfter
			return { ok: true, touched, frozenTouched }
		}
		case 'freeze': {
			const problem = active() ?? advance(model, op.b, collateralState, op.ts, frozenTouched, 'all')
			if (problem !== undefined) return reject(problem)
			return { ok: true, touched, frozenTouched }
		}
		case 'finalize': {
			if (collateralState.isSealed) return { ok: true, touched, frozenTouched }
			const problem = advance(model, op.b, collateralState, op.ts, frozenTouched, op.q)
			if (problem !== undefined) return reject(problem)
			return { ok: true, touched, frozenTouched }
		}
		case 'repair': {
			if (collateralState.isSealed) return reject('sealed')
			const deficit = repairDeficit(model, collateralState)
			const frozen = model.frozen.get(collateralState.reserve)
			if (frozen !== undefined) frozen.cash += deficit.reserve
			collateralState.cash += deficit.active
			collateralState.cashIn += deficit.active + deficit.reserve
			return { ok: true, touched, frozenTouched }
		}
		case 'enable': {
			const problem = active() ?? advance(model, op.b, collateralState, op.ts, frozenTouched)
			if (problem !== undefined) return reject(problem)
			if (op.on && collateralState.ts + collateralState.offset > blockTime) return reject('fee activation in the future')
			collateralState.enabled = op.on
			return { ok: true, touched, frozenTouched }
		}
		case 'clock': {
			if (collateralState.isSealed) return reject('sealed')
			if (collateralState.enabled) return reject('pause first')
			if (op.native < collateralState.ts + collateralState.offset) return reject('fee clock backwards')
			collateralState.offset = op.native - collateralState.ts
			return { ok: true, touched, frozenTouched }
		}
		case 'collect': {
			if (op.amount > collateralState.feeCash) return reject('fee escrow insufficient')
			collateralState.feeCash -= op.amount
			return { ok: true, touched, frozenTouched }
		}
		case 'seal': {
			const problem = active() ?? advance(model, op.b, collateralState, op.ts, frozenTouched, 'all', false)
			if (problem !== undefined) return reject(problem)
			collateralState.isSealed = true
			return { ok: true, touched, frozenTouched }
		}
		case 'child': {
			if (!collateralState.isSealed) return reject('source not sealed')
			const targetNumerator = collateralState.units !== 0n && isCashFunded(collateralState) ? collateralState.cash * UNIT_SCALE : collateralState.targetNumerator
			const targetDenominator = collateralState.units !== 0n && isCashFunded(collateralState) ? collateralState.units : collateralState.targetDenominator
			if (op.cash > ceilDiv(ceilDiv(collateralState.units * targetNumerator, targetDenominator), UNIT_SCALE)) return reject('child cash exceeds liabilities')
			const childId = model.collateralStates.size + 1
			model.collateralStates.set(childId, {
				cash: op.cash,
				remainder: 0n,
				targetNumerator,
				targetDenominator,
				units: collateralState.units,
				feeCash: 0n,
				ts: collateralState.ts,
				offset: collateralState.offset,
				isSealed: false,
				// Child collateral states start with fee accrual disabled.
				enabled: false,
				minimumFinalAfter: collateralState.ts,
				depth: collateralState.depth + 1,
				children: 0,
				questions: new Map([...collateralState.questions].map(([id, state]) => [id, { ...state }])),
				cashIn: op.cash,
				cashPaid: 0n,
				feesAccrued: 0n,
				empties: 0,
				reserve: 0,
				reserveNumerator: 1n,
				reserveDenominator: 1n,
			})
			collateralState.children++
			return { ok: true, touched: [op.b, childId], frozenTouched, created: childId }
		}
		default:
			throw new Error('Unknown operation')
	}
}

// #1827: rounding dust must not compound the cash per unit. With net cash N and units U before a rounding step and
// N', U' after, N'U - NU' = dU, where a fee accrual, mint or release keeps d < 1 scaled cash unit with the live units.
// Only a fork seal, or a release while the collateral state is in runoff, keeps up to one raw unit (d < UNIT_SCALE).
// #2050: an operation first accrues fees and then mints or releases. The two steps are compared separately, because
// measured together a mint from U1 to U' units multiplies the accrual's harmless remainder by U'/U1.
const indexGrowthProblem = (model: Model, op: Op, before: ModelCollateralState, after: ModelCollateralState): string | undefined => {
	// A repair raises the index to its target on purpose. An operation that empties the collateral state resets its index.
	if (op.k === 'repair' || after.empties !== before.empties) return undefined
	const exceeds = (step: string, from: ModelCollateralState, to: ModelCollateralState, dustLimit: bigint) => {
		if (from.units === 0n || to.units === 0n) return undefined
		const growth = netCash(to) * from.units - netCash(from) * to.units
		return growth < dustLimit * from.units ? undefined : `net cash per unit rose by ${growth}/${from.units * to.units} during ${step}`
	}
	const accrued = cloneModel(model).collateralStates.get(op.b)
	if (accrued === undefined) throw new Error('MODEL: missing collateral state')
	if ('ts' in op && !before.isSealed) {
		const problem = advance(model, op.b, accrued, op.ts, [])
		if (problem !== undefined) throw new Error(`MODEL: fee accrual failed after the operation succeeded: ${problem}`)
	}
	const keepsDust = op.k === 'seal' || !isCashFunded(accrued) || !isCashFunded(after)
	return exceeds('fee accrual', before, accrued, 1n) ?? exceeds(op.k, accrued, after, keepsDust ? UNIT_SCALE : 1n)
}

// Finalize mature claims and occasionally donate a whole deficit, mostly in underfunded states.
const settleOps = (model: Model, random: Random): Op[] => {
	if (random.int(4) !== 0) return []
	const open = [...model.collateralStates].filter(([, state]) => !state.isSealed)
	if (open.length === 0) return []
	const underfunded = open.filter(([, state]) => !isCashFunded(state))
	const [b, state] = random.pick(underfunded.length === 0 ? open : underfunded)
	const { active, reserve } = repairDeficit(model, state)
	if (active + reserve !== 0n && random.int(5) === 0) return [{ k: 'repair', b }]
	return [{ k: 'finalize', b, q: random.pick(QUESTIONS), ts: state.ts }]
}

// Random operation generator. It only reads the model; every emitted operation is concrete.
const generate = (model: Model, random: Random, blockStart: number, index: number): Op[] => {
	const ids = [...model.collateralStates.keys()]
	const open = ids.filter(id => model.collateralStates.get(id)?.isSealed === false)
	const needChild = ids.filter(id => {
		const collateralState = model.collateralStates.get(id)
		return collateralState?.isSealed && collateralState.children < 2
	})
	if (needChild.length !== 0 && model.collateralStates.size < MAX_COLLATERAL_STATES && random.int(3) !== 0) {
		const b = random.pick(needChild)
		const source = model.collateralStates.get(b)
		if (source === undefined) throw new Error('unreachable')
		const limit = source.units !== 0n && isCashFunded(source) ? source.cash : ceilDiv(ceilDiv(source.units * source.targetNumerator, source.targetDenominator), UNIT_SCALE)
		const cash = random.pick([0n, limit, limit, limit, source.units, source.units, source.units === 0n ? 0n : source.units - 1n, random.big(limit), limit / 2n, 1n, limit + 1n])
		// Former recovery REP draws, still consumed so each seed keeps its operation stream.
		if (source.units !== 0n && random.int(4) === 0) random.pick([1n, 3n, 10n ** 6n, random.big(10n ** 18n), 0n])
		return [{ k: 'child', b, cash }]
	}
	const b = open.length !== 0 && random.int(5) !== 0 ? random.pick(open) : random.pick(ids)
	const collateralState = model.collateralStates.get(b)
	if (collateralState === undefined) throw new Error('unreachable')
	const anyQuestion = random.pick(QUESTIONS)
	const prefer = (wanted: (state: ModelQuestion) => boolean) => {
		const matching = QUESTIONS.filter(id => wanted(collateralState.questions.get(id) ?? emptyQuestion()))
		return matching.length !== 0 && random.int(6) !== 0 ? random.pick(matching) : anyQuestion
	}
	const choice = collateralState.isSealed ? random.int(20) : random.int(100)
	const pickQuestion = () => {
		if (collateralState.isSealed) return anyQuestion
		if (choice < 20) return prefer(state => state.finalAfter === 0 && state.frozen === 0)
		if (choice < 36) return prefer(state => state.supply !== 0n)
		if (choice < 56) return prefer(state => state.supply !== 0n && state.finalAfter === 0)
		return choice < 65 ? prefer(state => state.supply !== 0n && state.frozen === 0) : anyQuestion
	}
	const q = pickQuestion()
	const state = collateralState.questions.get(q) ?? emptyQuestion()
	const shares = () => (state.supply === 0n ? 1n : random.pick([state.supply, state.supply, random.big(state.supply - 1n) + 1n, random.big(state.supply - 1n) + 1n, 1n, state.supply > 1n ? state.supply - 1n : 1n, state.supply + 1n]))
	if (collateralState.isSealed) {
		if (choice < 15) {
			const frozenQuestions = QUESTIONS.filter(id => (collateralState.questions.get(id)?.frozen ?? 0) !== 0 && (collateralState.questions.get(id)?.supply ?? 0n) !== 0n)
			const target = frozenQuestions.length !== 0 && random.int(6) !== 0 ? random.pick(frozenQuestions) : q
			const supply = collateralState.questions.get(target)?.supply ?? 0n
			return [{ k: 'redeem', b, q: target, shares: supply === 0n ? 1n : random.pick([supply, random.big(supply - 1n) + 1n]), ts: collateralState.ts }]
		}
		if (choice < 17) return [{ k: 'collect', b, amount: random.pick([collateralState.feeCash, random.big(collateralState.feeCash), collateralState.feeCash + 1n]) }]
		if (choice < 18) return [{ k: 'freeze', b, ts: collateralState.ts + 1 }]
		if (choice < 19) return [{ k: 'mint', b, q, cash: 5n, ts: collateralState.ts }]
		return [{ k: 'sched', b, q, finalAfter: 0, ts: collateralState.ts }]
	}
	const ts = random.int(40) === 0 ? Math.max(0, collateralState.ts - 1) : collateralState.ts + random.pick([0, 0, 0, 0, 1, 1, 1, 2, 3, 5, 30, 1_000, 86_400, RESPONSE - 1, RESPONSE, RESPONSE + 1])
	const clock = ts + collateralState.offset
	if (choice < 20) {
		const cash = random.int(40) === 0 ? (1n << 120n) + random.big(1n << 100n) : random.pick([1n, 2n, 7n, 1000n, 10n ** 9n, 10n ** 18n, 3n * 10n ** 20n]) + random.big(1000n)
		return [{ k: 'mint', b, q, cash: random.int(50) === 0 ? 0n : cash, ts }]
	}
	if (choice < 36) return [{ k: 'redeem', b, q, shares: shares(), ts }]
	if (choice < 56) {
		const budget = feeBudget(model, collateralState, state)
		const seconds = random.pick([1, 2, 5, 60, 5_000, 300_000, 20_000_000])
		const divisor = BigInt(random.pick([1, 2, 3, 7, 50, 1_000, 100_000, 5_000_000]))
		let rate = random.pick([0n, 1n, budget / divisor, budget / divisor, budget / divisor + 1n, budget / divisor + 1n, budget / divisor + random.big(3n), budget + 1n, random.big(budget)])
		if (rate >= 1n << 96n) rate = (1n << 96n) - 1n
		const end = random.int(12) === 0 ? Math.max(0, clock - random.int(3)) : clock + seconds
		const stream: Op[] = [{ k: 'fee', b, q, rate, end, ts }]
		if (random.int(2) === 0) stream.push({ k: 'freeze', b, ts: ts + random.pick([1, 2, 5, 60, 5_000]) })
		return stream
	}
	if (choice < 65) {
		const finalAfter = random.pick([0, 0, 0, ts, ts + 1, ts + 1, ts + 2, ts + 5, ts + 30, ts + 1_000, ts + RESPONSE, ts + 300_000, Math.max(1, ts - 1), collateralState.minimumFinalAfter === 0 ? ts + 3 : collateralState.minimumFinalAfter, collateralState.minimumFinalAfter + 1])
		const ops: Op[] = []
		if (state.rate !== 0n && state.feeEnd > clock && random.int(4) !== 0) ops.push({ k: 'fee', b, q, rate: 0n, end: 0, ts })
		ops.push({ k: 'sched', b, q, finalAfter, ts })
		return ops
	}
	if (choice < 80) return [{ k: 'freeze', b, ts }]
	if (choice < 86) return [{ k: 'enable', b, on: collateralState.enabled ? random.int(3) !== 0 : random.int(5) !== 0, ts }]
	if (choice < 90) {
		const native = random.int(15) === 0 ? blockStart + 5_000_000 : collateralState.ts + collateralState.offset + random.pick([0, 1, 7, 3_000, 400_000])
		if (collateralState.enabled && random.int(5) !== 0)
			return [
				{ k: 'enable', b, on: false, ts },
				{ k: 'clock', b, native: Math.max(native, clock) },
			]
		return [{ k: 'clock', b, native: random.int(10) === 0 ? Math.max(0, native - 2) : native }]
	}
	if (choice < 94) return [{ k: 'collect', b, amount: random.pick([collateralState.feeCash, random.big(collateralState.feeCash), collateralState.feeCash + 1n]) }]
	if (collateralState.depth <= 1 && model.collateralStates.size + 2 <= MAX_COLLATERAL_STATES && index >= 35 * (collateralState.depth + 1)) return [{ k: 'seal', b, ts }]
	return [{ k: 'freeze', b, ts }]
}

// Final phase: every payable claim must be redeemable, leaving no cash behind.
const drainOps = (model: Model): Op[] => {
	const ops: Op[] = []
	for (const [b, collateralState] of model.collateralStates) {
		let ts = collateralState.ts
		if (!collateralState.isSealed) {
			let last = Math.max(collateralState.ts, collateralState.minimumFinalAfter)
			for (const state of collateralState.questions.values()) last = Math.max(last, state.finalAfter)
			ts = last + 2
			ops.push({ k: 'freeze', b, ts })
		}
		for (const [q, state] of collateralState.questions) {
			if (state.supply === 0n) continue
			const frozen = state.frozen === 0 ? undefined : model.frozen.get(state.frozen)
			if (frozen === undefined ? collateralState.isSealed : frozen.source !== b) continue
			if (state.supply > 3n) ops.push({ k: 'redeem', b, q, shares: state.supply / 3n, ts })
			ops.push({ k: 'redeem', b, q, shares: state.supply - (state.supply > 3n ? state.supply / 3n : 0n), ts })
		}
	}
	return ops
}

describe('audit fuzz: collateral ledger ETH accounting against an eager reference model', () => {
	const { getAnvilWindowEthereum, setBaselineSnapshot } = useIsolatedAnvilNode()
	let client: WriteClient
	let ethereum: AnvilWindowEthereum
	let blockStart = 0
	let baseline = ''

	beforeAll(async () => {
		ethereum = getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		client = createWriteClient(ethereum, TEST_ADDRESSES[0])
		await ethereum.advanceTime(50_000_000n)
		blockStart = Number((await client.getBlock()).timestamp)
		await setBaselineSnapshot()
	})
	// Each test starts from the shared baseline; lifecycles revert to this per-test snapshot.
	beforeEach(async () => {
		baseline = await ethereum.anvilSnapshot()
	})

	// Runs one lifecycle. `source` yields the next operations given the model; returns the failure text or undefined.
	const run = async (minimum: bigint, granularity: bigint, source: (model: Model, index: number) => Op[] | undefined, record: Op[] | undefined): Promise<string | undefined> => {
		// Anvil slows down as blocks accumulate, so every lifecycle starts from the same snapshot.
		await ethereum.anvilRevert(baseline)
		baseline = await ethereum.anvilSnapshot()
		const address: Address = await deployCollateralLedger(client, client.account.address, minimum, Number(granularity))
		const target = { abi: artifact.abi, address }
		// Raw sends skip the provider's 100 ms receipt polling; a failed receipt is replayed for its reason.
		const transact = async (data: Hex) => {
			const request = { from: client.account.address, to: address, data, gas: '0x1000000', gasPrice: '0x0' }
			const hash = await ethereum.requestRaw({ method: 'eth_sendTransaction', params: [request] })
			for (let attempt = 0; attempt < 20_000; attempt++) {
				const mined = await ethereum.requestRaw({ method: 'eth_getTransactionReceipt', params: [hash] }).catch(() => undefined)
				if (typeof mined === 'object' && mined !== null && 'status' in mined) {
					if (mined.status === '0x1') return
					const reason = await ethereum.requestRaw({ method: 'eth_call', params: [request, 'latest'] }).then(
						() => 'reverted on chain (replay succeeds)',
						error => String(error instanceof Error ? error.message : error),
					)
					throw new Error(reason)
				}
				await new Promise(resolve => setTimeout(resolve, 1))
			}
			throw new Error('no receipt')
		}
		await transact(encodeFunctionData({ abi: artifact.abi, functionName: 'createCollateralState', args: [START] }))
		// Collateral states start with fees disabled; the reference model's root collateral state starts with fees enabled.
		await transact(encodeFunctionData({ abi: artifact.abi, functionName: 'setFeeAccrualEnabled', args: [1n, true, START] }))
		let model = initialModel(minimum, granularity)
		const history: string[] = []

		const send = async (op: Op): Promise<{ reverted: string | undefined; returned?: readonly [bigint, bigint] }> => {
			try {
				const b = BigInt(op.b)
				switch (op.k) {
					case 'mint': {
						const minted = await client.simulateContract({ ...target, functionName: 'mint', args: [b, BigInt(op.q), op.cash, op.ts] })
						await transact(encodeFunctionData({ abi: artifact.abi, functionName: 'mint', args: [b, BigInt(op.q), op.cash, op.ts] }))
						return { reverted: undefined, returned: [minted.result, 0n] }
					}
					case 'redeem': {
						const execution = await client.simulateContract({ ...target, functionName: 'redeem', args: [b, BigInt(op.q), op.shares, op.ts] })
						await transact(encodeFunctionData({ abi: artifact.abi, functionName: 'redeem', args: [b, BigInt(op.q), op.shares, op.ts] }))
						return { reverted: undefined, returned: execution.result }
					}
					case 'finalize':
						await transact(encodeFunctionData({ abi: artifact.abi, functionName: 'finalizeQuestion', args: [b, BigInt(op.q), op.ts] }))
						return { reverted: undefined }
					case 'repair':
						await transact(encodeFunctionData({ abi: artifact.abi, functionName: 'topUp', args: [b, await client.readContract({ ...target, functionName: 'repairDeficit', args: [b] })] }))
						return { reverted: undefined }
					case 'fee':
						await transact(encodeFunctionData({ abi: artifact.abi, functionName: 'replaceFeeStream', args: [b, BigInt(op.q), op.rate, op.end, op.ts] }))
						return { reverted: undefined }
					case 'sched':
						await transact(encodeFunctionData({ abi: artifact.abi, functionName: 'scheduleFinality', args: [b, BigInt(op.q), op.finalAfter, op.ts, 0n] }))
						return { reverted: undefined }
					case 'freeze':
						await transact(encodeFunctionData({ abi: artifact.abi, functionName: 'freezeMatured', args: [b, op.ts] }))
						return { reverted: undefined }
					case 'enable':
						await transact(encodeFunctionData({ abi: artifact.abi, functionName: 'setFeeAccrualEnabled', args: [b, op.on, op.ts] }))
						return { reverted: undefined }
					case 'clock':
						await transact(encodeFunctionData({ abi: artifact.abi, functionName: 'setFeeClock', args: [b, op.native] }))
						return { reverted: undefined }
					case 'collect':
						await transact(encodeFunctionData({ abi: artifact.abi, functionName: 'collectFees', args: [b, op.amount] }))
						return { reverted: undefined }
					case 'seal':
						await transact(encodeFunctionData({ abi: artifact.abi, functionName: 'sealForFork', args: [b, op.ts] }))
						return { reverted: undefined }
					case 'child':
						await transact(encodeFunctionData({ abi: artifact.abi, functionName: 'createChildCollateralState', args: [b, op.cash] }))
						return { reverted: undefined }
					default:
						throw new Error('Unknown operation')
				}
			} catch (error) {
				return { reverted: String(error instanceof Error ? error.message : error).slice(0, 400) }
			}
		}

		const readCollateralState = async (collateralStateId: number) => {
			const [value, required] = await Promise.all([client.readContract({ ...target, functionName: 'collateralStates', args: [BigInt(collateralStateId)] }), client.readContract({ ...target, functionName: 'requiredCash', args: [BigInt(collateralStateId)] })])
			return { required, cash: value[0], units: value[1], feeCash: value[2], ts: Number(value[6]), isSealed: value[7], enabled: value[10], minimumFinalAfter: Number(value[11]), offset: Number(value[12]) }
		}
		const readFrozen = async (frozenId: number) => {
			const value = await client.readContract({ ...target, functionName: 'frozenStates', args: [BigInt(frozenId)] })
			return { cash: value[0], units: value[1], source: Number(value[2]) }
		}

		// Compare one collateral state (and its own frozen collateral states) with the model and check chain-side invariants.
		const checkCollateralState = async (collateralStateId: number, quotes: boolean): Promise<string | undefined> => {
			const expected = model.collateralStates.get(collateralStateId)
			if (expected === undefined) return undefined
			const [chain, ...questions] = await Promise.all([readCollateralState(collateralStateId), ...QUESTIONS.map(id => client.readContract({ ...target, functionName: 'scaledQuestion', args: [BigInt(collateralStateId), BigInt(id)] }))])
			const where = `collateral state ${collateralStateId}`
			if (chain.required !== requiredCash(expected)) return `${where}: required cash ${chain.required} != model ${requiredCash(expected)}`
			const deficit = repairDeficit(model, expected)
			const chainDeficit = await client.readContract({ ...target, functionName: 'repairDeficit', args: [BigInt(collateralStateId)] })
			if (chainDeficit !== deficit.active + deficit.reserve) return `${where}: repair deficit ${chainDeficit} != model ${show(deficit)}`
			if (chain.cash !== expected.cash) return `${where}: cash ${chain.cash} != model ${expected.cash}`
			if (chain.units !== expected.units) return `${where}: units ${chain.units} != model ${expected.units}`
			if (chain.feeCash !== expected.feeCash) return `${where}: feeCash ${chain.feeCash} != model ${expected.feeCash}`
			if (chain.ts !== expected.ts) return `${where}: security pool clock ${chain.ts} != model ${expected.ts}`
			if (chain.offset !== expected.offset) return `${where}: fee offset ${chain.offset} != model ${expected.offset}`
			if (chain.isSealed !== expected.isSealed || chain.enabled !== expected.enabled || chain.minimumFinalAfter !== expected.minimumFinalAfter) return `${where}: flags differ ${show(chain)}`
			let liveUnits = 0n
			for (const [index, id] of QUESTIONS.entries()) {
				const read = questions[index]
				if (read === undefined) throw new Error('missing read')
				const [state, frozenStateId] = read
				const want = expected.questions.get(id) ?? emptyQuestion()
				const label = `${where} q${id}`
				if (state.units !== want.units) return `${label}: units ${state.units} != model ${want.units} (collateralState units ${chain.units})`
				if (state.outcomeSupplyAttoShares !== want.supply) return `${label}: supply ${state.outcomeSupplyAttoShares} != model ${want.supply}`
				if (state.principalUnits !== want.principal) return `${label}: principal ${state.principalUnits} != model ${want.principal}`
				if (Number(state.finalAfter) !== want.finalAfter) return `${label}: finalAfter ${state.finalAfter} != model ${want.finalAfter}`
				if (state.unitsPerSecond !== want.rate) return `${label}: rate ${state.unitsPerSecond} != model ${want.rate}`
				if (want.rate !== 0n && Number(state.feeEnd) !== want.feeEnd) return `${label}: feeEnd ${state.feeEnd} != model ${want.feeEnd}`
				if (Number(frozenStateId) !== want.frozen) return `${label}: frozen collateral state ${frozenStateId} != model ${want.frozen}`
				// Claim weights are compared exactly above; their cash value changes with redemption dust.
				if (frozenStateId === 0n) liveUnits += state.units
				if (quotes && want.supply !== 0n) {
					const [quoteCash, quoteUnits] = await client.readContract({ ...target, functionName: 'redemptionValueAtCheckpoint', args: [BigInt(collateralStateId), BigInt(id), want.supply] })
					const frozen = want.frozen === 0 ? undefined : model.frozen.get(want.frozen)
					const [view, reserveId] = await client.readContract({ ...target, functionName: 'question', args: [BigInt(collateralStateId), BigInt(id)] })
					const projection = cashProjection(want, expected, frozen)
					if (reserveId !== frozenStateId || view.outcomeSupplyAttoShares !== want.supply) return `${label}: cash and weight views disagree on reserve or supply`
					if (view.wholeUnits !== projection.wholeUnits || view.feePrincipalCash !== projection.principalCash || view.scaledFeeCashPerSecond !== projection.scaledRate) {
						return `${label}: cash view ${show(view)} != model ${show(projection)}`
					}
					const frozenCash = (collateralState: ModelFrozen) => (collateralState.source === collateralStateId ? cashFor(collateralState.cash, collateralState.units, want.units) : 0n)
					const unfrozenCash = () => {
						const released = cashFor(expected.cash, expected.units, want.units, expected.remainder)
						// An underfunded mature claim is priced after joining the shared reserve.
						const joined = isMature(expected, want) && !isCashFunded(expected) ? model.frozen.get(expected.reserve) : undefined
						return joined === undefined ? released : cashFor(released + joined.cash, joined.units + want.units, want.units)
					}
					const wantCash = frozen === undefined ? unfrozenCash() : frozenCash(frozen)
					const wantUnits = frozen !== undefined && frozen.source !== collateralStateId ? 0n : want.units
					if (quoteCash !== wantCash || quoteUnits !== ceilDiv(wantUnits, UNIT_SCALE)) return `${label}: redemptionValueAtCheckpoint (${quoteCash}, ${quoteUnits}) != model (${wantCash}, ${wantUnits})`
					const [localSupply, localCash] = await client.readContract({ ...target, functionName: 'questionClaim', args: [BigInt(collateralStateId), BigInt(id)] })
					const wantLocalSupply = frozen !== undefined && frozen.source !== collateralStateId ? 0n : want.supply
					if (localSupply !== wantLocalSupply || localCash !== wantCash) return `${label}: local question claim (${localSupply}, ${localCash}) != model (${wantLocalSupply}, ${wantCash})`
					// At the checkpoint the quotes agree except for sealed active claims.
					// Frozen reserves belonging to this source remain payable after sealing.
					const [payableCash, payableUnits] = await client.readContract({ ...target, functionName: 'previewRedemptionWithFeeCutoff', args: [BigInt(collateralStateId), BigInt(id), want.supply, expected.ts, expected.ts] })
					const blocked = expected.isSealed && frozen === undefined
					if (payableCash !== (blocked ? 0n : wantCash) || payableUnits !== (blocked ? 0n : ceilDiv(wantUnits, UNIT_SCALE))) return `${label}: payable quote (${payableCash}, ${payableUnits}) disagrees with source reserve ownership`
				}
				if (quotes) {
					// Would sealing at `cutoff` copy this question to children as a live liability?
					for (const cutoff of expected.isSealed ? [expected.ts] : [expected.ts, expected.ts + 1, expected.ts + RESPONSE + 1]) {
						const right = await client.readContract({ ...target, functionName: 'hasLiveForkRecoveryRight', args: [BigInt(collateralStateId), BigInt(id), cutoff] })
						const matures = cutoff > expected.minimumFinalAfter && want.finalAfter !== 0 && want.finalAfter <= cutoff - 1
						const wantRight = want.frozen === 0 && want.supply !== 0n && !(expected.isSealed ? false : matures)
						if (right !== wantRight) return `${label}: hasLiveForkRecoveryRight(${cutoff}) ${right} != model ${wantRight}`
						const [supply, units] = await client.readContract({ ...target, functionName: 'forkRecoveryTerms', args: [BigInt(collateralStateId), BigInt(id), cutoff] })
						if (supply !== (wantRight ? want.supply : 0n) || units !== (wantRight ? want.units : 0n)) return `${label}: unexpected recovery terms at ${cutoff} (${supply}, ${units})`
					}
				}
			}
			// The aggregate fee integral and the per-question lazy fees must agree exactly.
			if (liveUnits !== chain.units) return `${where}: INVARIANT sum of live question units ${liveUnits} != collateralState units ${chain.units} (fee drift ${chain.units - liveUnits})`
			let frozenCash = 0n
			let frozenUnits = 0n
			for (const [frozenId, frozenModel] of model.frozen) {
				if (frozenModel.source !== collateralStateId) continue
				const frozen = await readFrozen(frozenId)
				if (frozen.cash !== frozenModel.cash || frozen.units !== frozenModel.units || frozen.source !== frozenModel.source) return `frozen collateral state ${frozenId}: ${show(frozen)} != model ${show(frozenModel)}`
				frozenCash += frozen.cash
				frozenUnits += frozen.units
			}
			let frozenQuestionUnits = 0n
			for (const want of expected.questions.values()) {
				const frozen = want.frozen === 0 ? undefined : model.frozen.get(want.frozen)
				if (frozen !== undefined && frozen.source === collateralStateId) frozenQuestionUnits += want.units
			}
			if (frozenQuestionUnits !== frozenUnits) return `${where}: INVARIANT frozen question units ${frozenQuestionUnits} != own frozen collateralStates ${frozenUnits}`
			if (expected.cashIn !== expected.cashPaid + expected.feesAccrued + chain.cash + frozenCash) return `${where}: CASH CONSERVATION funded ${expected.cashIn} != paid ${expected.cashPaid} + fees ${expected.feesAccrued} + collateral state ${chain.cash} + frozen ${frozenCash}`
			if (chain.cash === chain.units && chain.cash !== expected.cashIn - expected.cashPaid - expected.feesAccrued - frozenCash) return `${where}: fully backed collateralState lost cash`
			return undefined
		}
		const checkAll = async () => {
			if (Number(await client.readContract({ ...target, functionName: 'lastCollateralStateId' })) !== model.collateralStates.size) return 'collateralState count differs'
			if (Number(await client.readContract({ ...target, functionName: 'lastFrozenStateId' })) !== model.frozen.size) return `frozen collateralState count ${await client.readContract({ ...target, functionName: 'lastFrozenStateId' })} != model ${model.frozen.size}`
			for (const id of model.collateralStates.keys()) {
				const problem = await checkCollateralState(id, true)
				if (problem !== undefined) return problem
			}
			return undefined
		}

		const execute = async (op: Op, index: number): Promise<string | undefined> => {
			history.push(`#${index} ${show(op)}`)
			const context = () => `\n  last operations:\n    ${history.slice(-25).join('\n    ')}`
			const collateralState = model.collateralStates.get(op.b)
			const blockTime = op.k === 'enable' ? Number((await client.getBlock()).timestamp) + 1 : 0
			const next = cloneModel(model)
			let outcome: Outcome
			try {
				outcome = apply(next, op, blockTime)
			} catch (error) {
				return `${String(error instanceof Error ? error.message : error)} at ${show(op)}${context()}`
			}
			// Compare the projected fee and finality clocks with the actual redeem path
			// before the transaction changes the collateral state. A failed preview must never count
			// as an expected redemption revert.
			const preview = outcome.ok && op.k === 'redeem' ? await client.readContract({ ...target, functionName: 'previewRedemptionWithFeeCutoff', args: [BigInt(op.b), BigInt(op.q), op.shares, op.ts, op.ts] }) : undefined
			// Simulate an explicit fee pause partway through the interval. Independently
			// simulate pausing there and then burning at the original finality time.
			if (outcome.ok && op.k === 'redeem' && collateralState !== undefined && !collateralState.isSealed && op.ts > collateralState.ts) {
				const cutoff = collateralState.ts + Math.floor((op.ts - collateralState.ts) / 2)
				const paused = cloneModel(model)
				const pause = apply(paused, { k: 'enable', b: op.b, on: false, ts: cutoff }, blockTime)
				if (!pause.ok) return `unexpected model pause failure: ${pause.why}${context()}`
				const burn = apply(paused, op, blockTime)
				if (!burn.ok) return `unexpected paused model burn failure: ${burn.why}${context()}`
				const [cash, units] = await client.readContract({ ...target, functionName: 'previewRedemptionWithFeeCutoff', args: [BigInt(op.b), BigInt(op.q), op.shares, op.ts, cutoff] })
				if (cash !== burn.paid || units !== burn.wholeUnitsBurned) return `capped quote (${cash}, ${units}) != paused model (${burn.paid}, ${burn.wholeUnitsBurned}) at ${cutoff}${context()}`
			}
			const result = await send(op)
			if (outcome.ok && result.reverted !== undefined) return `UNEXPECTED REVERT (model: must succeed) at ${show(op)}: ${result.reverted}${context()}`
			if (!outcome.ok && result.reverted === undefined) return `UNEXPECTED SUCCESS (model: must revert, ${outcome.why}) at ${show(op)}${context()}`
			if (!outcome.ok) return undefined
			const after = next.collateralStates.get(op.b)
			if (collateralState !== undefined && after !== undefined) {
				const growth = indexGrowthProblem(model, op, collateralState, after)
				if (growth !== undefined) return `INDEX GROWTH collateral state ${op.b}: ${growth} at ${show(op)}${context()}`
			}
			model = next
			if (op.k === 'redeem') {
				if (preview === undefined || result.returned === undefined) return `missing redemption result at ${show(op)}${context()}`
				const [cash, burned] = result.returned
				if (preview[0] !== cash || preview[1] !== burned) return `preview (${preview}) != redeem (${cash},${burned}) at ${show(op)}${context()}`
				// Preview and execution share rounding code. Check both against independent full-precision weights.
				if (burned !== outcome.wholeUnitsBurned) return `redeem reported ${burned} units != model ${outcome.wholeUnitsBurned} at ${show(op)}${context()}`
				if (cash !== outcome.paid) return `redeem returned cash ${cash} != model ${outcome.paid} at ${show(op)}${context()}`
			}
			for (const id of outcome.touched) {
				const problem = await checkCollateralState(id, false)
				if (problem !== undefined) return `${problem}\n  after ${show(op)}${context()}`
			}
			return undefined
		}

		let index = 0
		for (;;) {
			const ops = source(model, index)
			if (ops === undefined) break
			for (const op of ops) {
				record?.push(op)
				const problem = await execute(op, index)
				if (problem !== undefined) return problem
				index++
			}
			if (index % 16 === 0) {
				const problem = await checkAll()
				if (problem !== undefined) return `${problem} (periodic full check)\n    ${history.slice(-25).join('\n    ')}`
			}
		}
		const problem = await checkAll()
		if (problem !== undefined) return `${problem} (final full check)\n    ${history.slice(-25).join('\n    ')}`
		return undefined
	}

	const runSeed = async (seed: number): Promise<string | undefined> => {
		const random = makeRandom(seed)
		const minimum = random.pick([1n, 1n, 1n, SCALE / 2n, SCALE / 2n, (SCALE * 9n) / 10n, 333_333_333_333_333_333n, 333_333_333_333_333_333n, seed % 9 === 0 ? SCALE : SCALE - 1n])
		// Derived from the seed so the random stream, and every existing seed's operations, stay unchanged.
		const granularity = [1n, 16n, 4_096n][seed % 3] ?? 1n
		const recorded: Op[] = []
		// A separate stream adds finalizations and donations between the generated operations.
		const extra = makeRandom(seed ^ 0x2039)
		let drained = false
		const failure = await run(
			minimum,
			granularity,
			(model, index) => {
				if (index < STEPS) return [...generate(model, random, blockStart, index), ...settleOps(model, extra)]
				if (drained) {
					// After the drain every question must be empty and no cash may remain claimable-but-stuck.
					for (const [collateralStateId, collateralState] of model.collateralStates) {
						for (const [questionId, state] of collateralState.questions) {
							const frozen = state.frozen === 0 ? undefined : model.frozen.get(state.frozen)
							const payableHere = frozen === undefined ? !collateralState.isSealed : frozen.source === collateralStateId
							if (payableHere && state.supply !== 0n) throw new Error(`drain left supply in collateral state ${collateralStateId} q${questionId}`)
						}
						if (!collateralState.isSealed && (collateralState.units !== 0n || collateralState.cash !== 0n)) throw new Error(`LOCKED CASH: drained collateral state ${collateralStateId} retains cash ${collateralState.cash} units ${collateralState.units}`)
					}
					for (const [frozenId, frozen] of model.frozen) if (frozen.units !== 0n || frozen.cash !== 0n) throw new Error(`LOCKED CASH: frozen collateral state ${frozenId} retains cash ${frozen.cash} units ${frozen.units}`)
					return undefined
				}
				drained = true
				return drainOps(model)
			},
			recorded,
		).catch(error => String(error instanceof Error ? error.message : error))
		if (failure === undefined) return undefined
		// Shrink: drop operations while the lifecycle still fails (any failure).
		const replay = (ops: Op[]) => run(minimum, granularity, (_model, index) => (index < ops.length ? ops.slice(index, index + 1) : undefined), undefined).catch(error => String(error instanceof Error ? error.message : error))
		let best = recorded
		let bestFailure = failure
		const deadline = Date.now() + SHRINK_MS
		for (let chunk = Math.max(1, Math.floor(best.length / 2)); chunk >= 1 && Date.now() < deadline; chunk = Math.floor(chunk / 2)) {
			for (let start = 0; start < best.length && Date.now() < deadline; ) {
				const candidate = [...best.slice(0, start), ...best.slice(start + chunk)]
				const result = await replay(candidate)
				if (result !== undefined) {
					best = candidate
					bestFailure = result
				} else start += chunk
			}
			if (chunk === 1) break
		}
		return `seed ${seed} (minimum rate ${minimum}, fee end granularity ${granularity}): ${failure}\n--- shrunk to ${best.length} operations ---\n${best.map(show).join('\n')}\n--- shrunk failure ---\n${bestFailure}`
	}

	test('#1463 mints into a fee-eroded question revert at the settlement principal bound', async () => {
		// Shrunk traces of seeds 9100038 and 51312 at minimum outcome rate 1 attoETH and fee end granularity 1.
		const traces: Op[][] = [
			[
				{ k: 'mint', b: 1, q: 1, cash: 1000000000000000981n, ts: 606844 },
				{ k: 'fee', b: 1, q: 1, rate: 1000000000000000979000000000n, end: 21386461, ts: 1386461 },
				{ k: 'mint', b: 1, q: 1, cash: 1000000000000000954n, ts: 1386525 },
			],
			[
				{ k: 'mint', b: 1, q: 1, cash: 1000000000000000968n, ts: 1042812 },
				{ k: 'mint', b: 1, q: 1, cash: 300000000000000000191n, ts: 1302018 },
				{ k: 'fee', b: 1, q: 1, rate: 6020000000000000017140000000n, end: 21302022, ts: 1302022 },
				{ k: 'mint', b: 1, q: 1, cash: 1000000000000000804n, ts: 1906977 },
			],
		]
		for (const trace of traces) {
			// The model predicts the final mint's revert; the chain replay must agree with every step.
			const model = initialModel(1n, 1n)
			const outcomes = trace.map(op => apply(model, op, 0))
			expect(outcomes.at(-1)).toEqual({ ok: false, why: 'principal precision bound' })
			expect(outcomes.slice(0, -1).every(outcome => outcome.ok)).toBe(true)
			expect(await run(1n, 1n, (_model, index) => (index < trace.length ? trace.slice(index, index + 1) : undefined), undefined)).toBeUndefined()
		}
	})

	test('#2050 fee rounding before a much larger mint stays within the index growth bound', async () => {
		// Shrunk trace of seed 314. The last mint first accrues fees on a basket of about 1,839 raw units, then mints 10^18.
		const minimum = (SCALE * 9n) / 10n
		const granularity = 4_096n
		const trace: Op[] = [
			{ k: 'mint', b: 1, q: 5, cash: 958n, ts: 1_008 },
			{ k: 'mint', b: 1, q: 1, cash: 881n, ts: 605_847 },
			{ k: 'fee', b: 1, q: 1, rate: 17_600n, end: 610_856, ts: 605_850 },
			{ k: 'seal', b: 1, ts: 606_955 },
			{ k: 'child', b: 1, cash: 1_839n },
			{ k: 'child', b: 1, cash: 1_839n },
			{ k: 'enable', b: 3, on: true, ts: 606_986 },
			{ k: 'mint', b: 3, q: 5, cash: 1_000_000_000_000_000_477n, ts: 866_216 },
		]
		const model = initialModel(minimum, granularity)
		expect(trace.map(op => apply(model, op, blockStart)).every(outcome => outcome.ok)).toBe(true)
		expect(await run(minimum, granularity, (_model, index) => (index < trace.length ? trace.slice(index, index + 1) : undefined), undefined)).toBeUndefined()
	})

	test('random lifecycles match the reference model exactly', async () => {
		const failures: string[] = []
		const seeds = [...Array.from({ length: SEEDS }, (_, offset) => FIRST_SEED + offset), ...REGRESSION_SEEDS]
		for (const seed of seeds) {
			const failure = await runSeed(seed)
			if (failure !== undefined) {
				failures.push(failure)
				console.log(failure)
				if (failures.length >= 2) break
			}
		}
		expect(failures).toEqual([])
	})
})
