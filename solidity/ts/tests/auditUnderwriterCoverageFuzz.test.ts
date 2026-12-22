import { beforeAll, describe, expect, test } from 'bun:test'
import { encodeFunctionData, type Address } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_securityPool_capital_SecurityPoolCapitalFeeStreams_SecurityPoolCapitalFeeStreams as streamsArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as ledgerArtifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact,
	test_statoblast_UnderwriterLedgerHarness_UnderwriterLedgerHarness as harnessArtifact,
	ReputationToken_ReputationToken as tokenArtifact,
} from '../types/contractArtifact'
import { useIsolatedAnvilNode } from '../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../testSupport/simulator/utils/clients'
import { addressString } from '../testSupport/simulator/utils/bigint'
import { TEST_ADDRESSES } from '../testSupport/simulator/utils/constants'
import { setupTestAccounts } from '../testSupport/simulator/utils/utilities'
import { auditFuzzSeeds, positiveFuzzInteger, seededBelow } from './auditFuzzBudget'
import { deployUnderwriterLedgerHarness, fundCapitalOwners } from './statoblast/securityPoolCapitalTestComponents'

// Seeded stateful fuzz of coverage, fees, exits and withdrawals through the real ledger, index and fee streams.
//
// The model keeps one flat record per owner and has no tree, batches or lazy fee tags. It scans every owner to find
// coverage and splits each fee with one rational formula. The chain rounds coverage once per group of positions, so
// the test first checks the chain's coverage against the scan and then uses it for all-or-nothing decisions.
// Long run: AUDIT_FUZZ_SEEDS=<n> AUDIT_FUZZ_SEED_START=1 AUDIT_FUZZ_STEPS=120

const WAD = 10n ** 18n
const BPS = 10_000n
const SCALE = 1n << 128n
const DAY = 86_400n
const PURCHASE_PERIOD = DAY
const RESOLUTION_PERIOD = 3n * DAY
const FEE_PRICE_GRACE = 31n * DAY
const SALE_PRICE_GRACE = DAY
// The harness binds these.
const MULTIPLIER = 10_500n
const MINIMUM = 10n ** 15n
const FUNDING = 10n ** 24n

const min = (a: bigint, b: bigint) => (a < b ? a : b)
const max = (a: bigint, b: bigint) => (a > b ? a : b)
const saturatingSub = (a: bigint, b: bigint) => (a > b ? a - b : 0n)
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b
const requiredRep = (commitment: bigint, price: bigint, health: bigint) => ceilDiv(ceilDiv(ceilDiv(commitment * price, WAD) * MULTIPLIER, BPS) * health, BPS)

type OwnerModel = { free: bigint; rep: bigint; commitment: bigint; target: bigint; order: bigint; health: bigint; feesScaled: bigint; claimedRawCollateral: bigint }
type Model = {
	owners: OwnerModel[]
	price: bigint
	validUntil: bigint
	feesEarnedUntil: bigint
	demand: bigint
	forkTime: bigint
	holdingAt: bigint
	vestedAt: bigint
	streams: { start: bigint; duration: bigint; amount: bigint }[]
	lastOrder: bigint
	credits: bigint
	fundedRawCollateral: bigint
	burnedScaled: bigint
	flushed: bigint
}
/** Coverage as the chain reports it, already checked against the scan of every owner. */
type ChainCoverage = { covered: bigint; saleCoverage: bigint; pendingAfter: boolean[] }

type Operation =
	| { kind: 'deposit'; owner: number; amount: bigint }
	| { kind: 'withdraw'; owner: number; amount: bigint }
	| { kind: 'setCommitment'; owner: number; commitment: bigint }
	| { kind: 'setHealthTarget'; owner: number; health: bigint }
	| { kind: 'execute'; owner: number }
	| { kind: 'claim'; owner: number }
	| { kind: 'purchase'; demand: bigint }
	| { kind: 'settle'; demand: bigint; fees: bigint }
	| { kind: 'fundPurchase'; amount: bigint }
	| { kind: 'fundResolution'; amount: bigint }
	| { kind: 'price'; price: bigint; duration: bigint }
	| { kind: 'flush' }
	| { kind: 'fork' }

class ModelRevert extends Error {}
const requireModel = (condition: boolean, reason: string) => {
	if (!condition) throw new ModelRevert(reason)
}
const REVERTS = [
	'Capital universe inactive',
	'Invalid capital deposit',
	'Capital price stale',
	'Commitment below minimum',
	'Chosen health target unmet',
	'Reduction pending',
	'Reduction below economic minimum',
	'Health below protocol floor',
	'Insufficient owner principal',
	'Owner collateral too low',
	'Sale price too old',
	'Covered commitment insufficient',
	'Cannot increase demand during release',
	'Fork price already frozen',
	'Invalid capital withdrawal',
] as const

const print = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => (typeof item === 'bigint' ? `${item}n` : item))
const isOpen = (model: Model) => model.forkTime === 0n
const isPending = (owner: OwnerModel) => owner.order !== 0n
/** Two floors, like the contract's threshold: REP that rounds away in the first division backs nothing. */
const backed = (owner: OwnerModel, price: bigint) => (((owner.rep * BPS) / MULTIPLIER) * WAD) / price
/** Before any price everything counts, so a first price can only lower coverage. */
const coveredBy = (owner: OwnerModel, price: bigint) => (price === 0n ? owner.commitment : min(owner.commitment, backed(owner, price)))
const coverage = (model: Model) => model.owners.reduce((sum, owner) => sum + coveredBy(owner, model.price), 0n)

/** Each stream vests linearly. The contract floors once per schedule at every release. */
const vested = (model: Model, duration: bigint, at: bigint) => model.streams.filter(stream => stream.duration === duration).reduce((sum, stream) => sum + stream.amount * min(duration, saturatingSub(at, stream.start)), 0n) / duration

const credit = (model: Model, eligibleScaled: bigint, lateScaled: bigint, covered: bigint) => {
	if (eligibleScaled + lateScaled === 0n) return
	model.credits += 1n
	// F * k * (1 + (1 - k) / 2) with k = covered / demand below one.
	const partlyPaid = covered >= model.demand ? eligibleScaled : (eligibleScaled * covered * (3n * model.demand - covered)) / (2n * model.demand * model.demand)
	const paidScaled = covered === 0n ? 0n : partlyPaid
	model.burnedScaled += eligibleScaled + lateScaled - paidScaled
	if (paidScaled !== 0n) for (const owner of model.owners) owner.feesScaled += (paidScaled * coveredBy(owner, model.price)) / covered
}

const checkpoint = (model: Model, now: bigint, holdingFees = 0n) => {
	// Fees at a price of zero use the whole commitment, which is what the scan returns.
	const covered = coverage(model)
	const stillCurrent = model.forkTime !== 0n && model.forkTime <= model.feesEarnedUntil
	const through = stillCurrent ? now : max(model.vestedAt, min(now, model.feesEarnedUntil))
	// Streams release exactly up to the end of the price grace.
	const releasedBy = (at: bigint) => vested(model, PURCHASE_PERIOD, at) + vested(model, RESOLUTION_PERIOD, at)
	credit(model, (releasedBy(through) - releasedBy(model.vestedAt)) * SCALE, (releasedBy(now) - releasedBy(through)) * SCALE, covered)
	model.vestedAt = now
	if (holdingFees === 0n) return
	const end = model.forkTime === 0n ? now : min(model.forkTime, now)
	const eligible = stillCurrent || end <= model.feesEarnedUntil ? holdingFees * SCALE : (holdingFees * SCALE * saturatingSub(model.feesEarnedUntil, model.holdingAt)) / max(1n, end - model.holdingAt)
	credit(model, eligible, holdingFees * SCALE - eligible, covered)
}

/** The chain floors coverage once per group of positions instead of once per owner. One attoREP can back many units at a low price. */
const rounding = (price: bigint) => 8n + (price === 0n ? 0n : (8n * WAD) / price)

/** Queueing a request regroups positions, so coverage can move by a rounding unit. Within that distance follow the chain. */
const tryExecute = (model: Model, owner: OwnerModel, now: bigint, chain: ChainCoverage) => {
	const margin = rounding(model.price)
	if (!isPending(owner) || now >= model.validUntil || chain.covered + margin < model.demand) return false
	const leaving = saturatingSub(coveredBy(owner, model.price), owner.target)
	const ahead = model.owners.reduce((sum, other) => sum + (isPending(other) && other.order < owner.order ? other.commitment - other.target : 0n), 0n)
	const needed = model.demand + (leaving === 0n ? 0n : ahead + leaving)
	if (chain.covered + margin < needed) return false
	if (chain.covered < needed + margin && chain.pendingAfter[model.owners.indexOf(owner)] === true) return false
	owner.commitment = owner.target
	owner.order = 0n
	owner.target = 0n
	if (owner.commitment === 0n) {
		owner.free += owner.rep
		owner.rep = 0n
	}
	return true
}

const applyModel = (model: Model, operation: Operation, now: bigint, chain: ChainCoverage) => {
	const ownerOf = (index: number) => {
		const owner = model.owners[index]
		if (owner === undefined) throw new Error('Model owner missing')
		return owner
	}
	const requireOpen = () => requireModel(isOpen(model), 'Capital universe inactive')
	const requireFresh = () => requireModel(now < model.validUntil, 'Capital price stale')
	switch (operation.kind) {
		case 'deposit': {
			const owner = ownerOf(operation.owner)
			requireOpen()
			requireModel(operation.amount > 0n, 'Invalid capital deposit')
			checkpoint(model, now)
			if (owner.commitment === 0n) owner.free += operation.amount
			else owner.rep += operation.amount
			return false
		}
		case 'withdraw': {
			const owner = ownerOf(operation.owner)
			checkpoint(model, now)
			const executed = isOpen(model) && tryExecute(model, owner, now, chain)
			requireModel(operation.amount > 0n, 'Invalid capital withdrawal')
			const free = min(operation.amount, owner.free)
			const pledged = operation.amount - free
			owner.free -= free
			if (pledged === 0n) return executed
			requireModel(owner.commitment !== 0n, 'Insufficient owner principal')
			requireOpen()
			requireFresh()
			requireModel(pledged <= owner.rep && owner.rep - pledged >= requiredRep(owner.commitment, model.price, owner.health), 'Owner collateral too low')
			owner.rep -= pledged
			return executed
		}
		case 'setCommitment': {
			const owner = ownerOf(operation.owner)
			requireOpen()
			checkpoint(model, now)
			requireModel(!isPending(owner) || operation.commitment === owner.target, 'Reduction pending')
			if (operation.commitment >= owner.commitment) {
				requireFresh()
				requireModel(operation.commitment >= MINIMUM, 'Commitment below minimum')
				requireModel(owner.free + owner.rep >= requiredRep(operation.commitment, model.price, owner.health), 'Chosen health target unmet')
				owner.rep += owner.free
				owner.free = 0n
				owner.commitment = operation.commitment
				return false
			}
			if (!isPending(owner)) {
				requireModel(operation.commitment === 0n || (operation.commitment >= MINIMUM && owner.commitment - operation.commitment >= MINIMUM), 'Reduction below economic minimum')
				owner.target = operation.commitment
				model.lastOrder += 1n
				owner.order = model.lastOrder
			}
			return tryExecute(model, owner, now, chain)
		}
		case 'setHealthTarget': {
			const owner = ownerOf(operation.owner)
			requireOpen()
			checkpoint(model, now)
			requireModel(operation.health >= BPS, 'Health below protocol floor')
			if (owner.commitment !== 0n && operation.health > owner.health) {
				requireFresh()
				requireModel(owner.rep >= requiredRep(owner.commitment, model.price, operation.health), 'Chosen health target unmet')
			}
			owner.health = operation.health
			return false
		}
		case 'execute':
			requireOpen()
			checkpoint(model, now)
			return tryExecute(model, ownerOf(operation.owner), now, chain)
		case 'claim':
			checkpoint(model, now)
			return false
		case 'purchase':
			checkpoint(model, now)
			requireOpen()
			if (operation.demand > model.demand) {
				requireModel(model.price !== 0n && now < model.validUntil + SALE_PRICE_GRACE, 'Sale price too old')
				requireModel(operation.demand <= max(chain.saleCoverage, model.demand), 'Covered commitment insufficient')
			}
			model.demand = operation.demand
			return false
		case 'settle':
			requireModel(operation.demand <= model.demand, 'Cannot increase demand during release')
			checkpoint(model, now, operation.fees)
			model.holdingAt = now
			model.demand = operation.demand
			model.fundedRawCollateral += operation.fees
			return false
		case 'fundPurchase':
		case 'fundResolution':
			checkpoint(model, now)
			model.streams.push({ start: now, duration: operation.kind === 'fundPurchase' ? PURCHASE_PERIOD : RESOLUTION_PERIOD, amount: operation.amount })
			model.fundedRawCollateral += operation.amount
			return false
		case 'price':
			requireModel(isOpen(model), 'Fork price already frozen')
			checkpoint(model, now)
			model.price = operation.price
			model.validUntil = now + operation.duration
			model.feesEarnedUntil = model.validUntil + FEE_PRICE_GRACE
			return false
		case 'flush':
			return false
		case 'fork':
			// Interval income up to the freeze is credited after the fork time is known.
			model.forkTime = now
			checkpoint(model, now)
			return false
		default: {
			const unreachable: never = operation
			throw new Error(`Unknown operation ${String(unreachable)}`)
		}
	}
}

const generate = (model: Model, below: (limit: bigint) => bigint, saleCoverage: bigint, step: number, steps: number): Operation => {
	const owner = Number(below(BigInt(model.owners.length)))
	const state = model.owners[owner]
	if (state === undefined) throw new Error('Generated owner missing')
	const pick = below(100n)
	const amount = (limit: bigint) => 1n + below(max(1n, limit))
	const fee = () => amount(10n ** (3n + below(16n)))
	if (!isOpen(model)) {
		if (pick < 40n) return { kind: 'claim', owner }
		if (pick < 60n) return { kind: 'withdraw', owner, amount: amount(state.free + 1n) }
		if (pick < 80n) return { kind: 'settle', demand: model.demand, fees: fee() }
		if (pick < 90n) return { kind: 'fundResolution', amount: fee() }
		return { kind: 'flush' }
	}
	if (step === 0 || pick < 16n) {
		// Mostly falls and recoveries around one REP per unit, sometimes by an order of magnitude.
		const magnitude = below(10n) === 0n ? 10n ** below(4n) : 1n
		return { kind: 'price', price: ((WAD / 4n + below(2n * WAD)) * magnitude) / (below(8n) === 0n ? 1_000n : 1n) + 1n, duration: 3_600n + below(2n * DAY) }
	}
	if (step > (steps * 5) / 6 && pick > 96n) return { kind: 'fork' }
	if (pick < 26n) return { kind: 'deposit', owner, amount: amount(10n ** (18n + below(3n))) }
	if (pick < 45n) {
		const maximum = model.price === 0n ? WAD : ((state.free + state.rep) * WAD * BPS * BPS) / (model.price * MULTIPLIER * state.health)
		return { kind: 'setCommitment', owner, commitment: below(4n) === 0n ? maximum + below(3n) : below(maximum + 2n) }
	}
	if (pick < 55n) return { kind: 'setCommitment', owner, commitment: isPending(state) && below(3n) !== 0n ? state.target : (state.commitment * below(4n)) / 4n }
	if (pick < 62n) return { kind: 'execute', owner }
	if (pick < 70n) {
		const surplus = state.commitment === 0n || model.price === 0n ? state.free : state.free + saturatingSub(state.rep, requiredRep(state.commitment, model.price, state.health))
		return { kind: 'withdraw', owner, amount: below(3n) === 0n ? surplus + below(2n) : amount(state.free + state.rep) }
	}
	if (pick < 73n) return { kind: 'setHealthTarget', owner, health: 9_999n + below(4n) * below(4_000n) }
	if (pick < 77n) return { kind: 'claim', owner }
	if (pick < 87n) return { kind: 'purchase', demand: below(4n) === 0n ? max(saleCoverage, model.demand) + below(2n) : model.demand + below(saturatingSub(saleCoverage, model.demand) / 2n + 1n) }
	if (pick < 93n) return { kind: 'settle', demand: below(2n) === 0n ? model.demand : (model.demand * below(5n)) / 4n, fees: fee() }
	if (pick < 95n) return { kind: 'fundPurchase', amount: fee() }
	if (pick < 97n) return { kind: 'fundResolution', amount: fee() }
	return { kind: 'flush' }
}

describe('Audit: underwriter coverage against a naive model', () => {
	const node = useIsolatedAnvilNode()
	let admin: WriteClient
	let harness: Address
	let ledger: Address
	let index: Address
	let token: Address
	let streams: Address
	let weth: Address
	const owners = TEST_ADDRESSES.slice(0, 4).map(value => addressString(value))
	const recipient = addressString(0xfeed_0001n)
	const latest = async () => (await admin.getBlock()).timestamp

	beforeAll(async () => {
		const ethereum = node.getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		admin = createWriteClient(ethereum, TEST_ADDRESSES[0])
		const deployment = await deployUnderwriterLedgerHarness(admin)
		;({ harness, ledger, index, token } = deployment)
		await fundCapitalOwners(
			admin,
			deployment,
			TEST_ADDRESSES.slice(0, 4).map(address => createWriteClient(ethereum, address)),
			FUNDING,
		)
		streams = await admin.readContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'feeStreams' })
		weth = await admin.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'collateralToken' })
		// Both fee clocks start at this block.
		await writeContractAndWait(admin, () => admin.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'settleHoldingFees', args: [0n] }))
		await node.setBaselineSnapshot()
	})

	const send = async (from: Address, to: Address, data: `0x${string}`, timestamp: bigint, value = 0n) => {
		const ethereum = node.getAnvilWindowEthereum()
		await ethereum.request({ method: 'evm_setNextBlockTimestamp', params: [`0x${timestamp.toString(16)}`] })
		const transaction = { from, to, data, value: `0x${value.toString(16)}`, gas: '0x1000000', gasPrice: '0x0' }
		const hash = await ethereum.requestRaw({ method: 'eth_sendTransaction', params: [transaction] })
		for (let attempt = 0; attempt < 20_000; attempt++) {
			const receipt = await ethereum.request({ method: 'eth_getTransactionReceipt', params: [hash] })
			if (typeof receipt === 'object' && receipt !== null && 'status' in receipt) {
				if (receipt.status === '0x1') return undefined
				try {
					await ethereum.request({ method: 'eth_call', params: [transaction, 'latest'] })
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error)
					return REVERTS.find(reason => message.includes(reason)) ?? `UNKNOWN: ${message.slice(0, 200)}`
				}
				return 'UNKNOWN: replay succeeded'
			}
			await new Promise(resolve => setTimeout(resolve, 0))
		}
		throw new Error('Transaction receipt missing')
	}

	const positionIdOf = async (owner: Address) => (await admin.readContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'ownerAccount', args: [owner] })).positionId

	const execute = async (operation: Operation, timestamp: bigint) => {
		const from = 'owner' in operation ? owners[operation.owner] : admin.account.address
		if (from === undefined) throw new Error('Owner address missing')
		const onLedger = (data: `0x${string}`) => send(from, ledger, data, timestamp)
		const onHarness = (data: `0x${string}`, value = 0n) => send(from, harness, data, timestamp, value)
		switch (operation.kind) {
			case 'deposit':
				return onLedger(encodeFunctionData({ abi: ledgerArtifact.abi, functionName: 'deposit', args: [operation.amount] }))
			case 'withdraw':
				return onLedger(encodeFunctionData({ abi: ledgerArtifact.abi, functionName: 'withdrawPrincipal', args: [operation.amount, recipient] }))
			case 'setCommitment':
				return onLedger(encodeFunctionData({ abi: ledgerArtifact.abi, functionName: 'setCommitment', args: [operation.commitment] }))
			case 'setHealthTarget':
				return onLedger(encodeFunctionData({ abi: ledgerArtifact.abi, functionName: 'setHealthTarget', args: [operation.health] }))
			case 'execute':
				return onLedger(encodeFunctionData({ abi: ledgerArtifact.abi, functionName: 'tryExecuteReduction', args: [await positionIdOf(from)] }))
			case 'claim':
				return onLedger(encodeFunctionData({ abi: ledgerArtifact.abi, functionName: 'claimEarnings', args: [recipient] }))
			case 'purchase':
				return onHarness(encodeFunctionData({ abi: harnessArtifact.abi, functionName: 'setDemandForPurchase', args: [operation.demand] }))
			case 'settle':
				return onHarness(encodeFunctionData({ abi: harnessArtifact.abi, functionName: 'settleHoldingFees', args: [operation.demand] }), operation.fees)
			case 'fundPurchase':
				return onHarness(encodeFunctionData({ abi: harnessArtifact.abi, functionName: 'fundFees' }), operation.amount)
			case 'fundResolution':
				return onHarness(encodeFunctionData({ abi: harnessArtifact.abi, functionName: 'fundResolutionFees' }), operation.amount)
			case 'price':
				return onHarness(encodeFunctionData({ abi: harnessArtifact.abi, functionName: 'setPrice', args: [operation.price, Number(timestamp + operation.duration)] }))
			case 'flush':
				return onLedger(encodeFunctionData({ abi: ledgerArtifact.abi, functionName: 'flushBurn' }))
			case 'fork':
				return onHarness(encodeFunctionData({ abi: harnessArtifact.abi, functionName: 'setFork', args: [timestamp] }))
			default: {
				const unreachable: never = operation
				throw new Error(`Unknown operation ${String(unreachable)}`)
			}
		}
	}

	const read = async (price: bigint) => {
		const accounts = await Promise.all(
			owners.map(async owner => {
				const account = await admin.readContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'ownerAccount', args: [owner] })
				const position = await admin.readContract({ abi: indexArtifact.abi, address: index, functionName: 'accountOf', args: [account.positionId] })
				return { free: account.freeAttoRep + position.releasedRep, rep: position.rep, commitment: position.commitment, target: position.targetCommitment, pending: position.commitment !== 0n && position.batch !== 0n, fees: account.feesRawCollateral + position.feesRawCollateral }
			}),
		)
		const [covered, saleCoverage, pendingBurn, purchaseOutstanding, resolutionOutstanding, repBalance, demand, paid] = await Promise.all([
			admin.readContract({ abi: indexArtifact.abi, address: index, functionName: 'coveredCommitment', args: [price] }),
			admin.readContract({ abi: indexArtifact.abi, address: index, functionName: 'coveredCommitmentForNewDemand', args: [price] }),
			admin.readContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'pendingBurnCash' }),
			admin.readContract({ abi: streamsArtifact.abi, address: streams, functionName: 'outstandingRawCollateral', args: [0] }),
			admin.readContract({ abi: streamsArtifact.abi, address: streams, functionName: 'outstandingRawCollateral', args: [1] }),
			admin.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [ledger] }),
			admin.readContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'demandRawCollateral' }),
			admin.readContract({ abi: tokenArtifact.abi, address: weth, functionName: 'balanceOf', args: [recipient] }),
		])
		return { accounts, covered, saleCoverage, pendingBurn, outstanding: purchaseOutstanding + resolutionOutstanding, repBalance, demand, paid }
	}

	/** Bounds of the sale capacity: queued partly backed positions are netted per batch, so between per owner and all together. */
	const saleBounds = (model: Model) => {
		const active = model.owners.filter(owner => !isPending(owner)).reduce((sum, owner) => sum + coveredBy(owner, model.price), 0n)
		const queued = model.owners.filter(isPending)
		const full = queued.filter(owner => coveredBy(owner, model.price) === owner.commitment).reduce((sum, owner) => sum + owner.target, 0n)
		const partly = queued.filter(owner => coveredBy(owner, model.price) < owner.commitment)
		const leaving = (owner: OwnerModel) => owner.commitment - owner.target
		return {
			low:
				active +
				full +
				saturatingSub(
					partly.reduce((sum, owner) => sum + coveredBy(owner, model.price), 0n),
					partly.reduce((sum, owner) => sum + leaving(owner), 0n),
				),
			high: active + full + partly.reduce((sum, owner) => sum + saturatingSub(coveredBy(owner, model.price), leaving(owner)), 0n),
		}
	}

	const run = async (seed: number, steps: number) => {
		const below = seededBelow(seed)
		let now = await latest()
		const paidBefore = (await read(0n)).paid
		let model: Model = {
			owners: owners.map(() => ({ free: 0n, rep: 0n, commitment: 0n, target: 0n, order: 0n, health: BPS, feesScaled: 0n, claimedRawCollateral: 0n })),
			price: 0n,
			validUntil: 0n,
			feesEarnedUntil: 0n,
			demand: 0n,
			forkTime: 0n,
			holdingAt: now,
			vestedAt: now,
			streams: [],
			lastOrder: 0n,
			credits: 0n,
			fundedRawCollateral: 0n,
			burnedScaled: 0n,
			flushed: 0n,
		}
		let state = await read(0n)
		const trace: string[] = []
		const outcomes = { executed: 0, partial: 0, accepted: 0, rejected: 0 }
		for (let step = 0; step < steps; step++) {
			const operation = generate(model, below, state.saleCoverage, step, steps)
			const gap = below(20n) === 0n ? below(50n * DAY) : below(4n) * below(2n * 3_600n)
			now = now + 1n + gap
			trace.push(`${step} +${gap} ${print(operation)}`)
			const context = () => `seed ${seed}\n${trace.slice(-25).join('\n')}`
			const actual = await execute(operation, now)
			const before = state
			state = await read(operation.kind === 'price' && actual === undefined ? operation.price : model.price)
			const next = structuredClone(model)
			let expected: string | undefined
			let executed = false
			try {
				executed = applyModel(next, operation, now, { covered: before.covered, saleCoverage: before.saleCoverage, pendingAfter: state.accounts.map(account => account.pending) })
			} catch (error) {
				if (!(error instanceof ModelRevert)) throw error
				expected = error.message
			}
			expect(`${actual}\n${context()}`).toBe(`${expected}\n${context()}`)
			if (expected === undefined) {
				model = next
				outcomes.accepted++
			} else outcomes.rejected++
			if (expected === undefined && operation.kind === 'claim') {
				const owner = model.owners[operation.owner]
				const paid = state.paid - before.paid
				if (owner === undefined) throw new Error('Claiming owner missing')
				owner.claimedRawCollateral += paid
				expect(`${state.accounts[operation.owner]?.fees}\n${context()}`).toBe(`0\n${context()}`)
			}
			if (expected === undefined && operation.kind === 'flush') model.flushed += before.pendingBurn

			// Positions, queue targets and free REP match exactly.
			const accounts = state.accounts.map(({ fees: _fees, ...account }) => account)
			const modelAccounts = model.owners.map(owner => ({ free: owner.free, rep: owner.rep, commitment: owner.commitment, target: owner.target, pending: isPending(owner) }))
			expect(`${print({ demand: state.demand, accounts })}\n${context()}`).toBe(`${print({ demand: model.demand, accounts: modelAccounts })}\n${context()}`)
			// Coverage equals the scan, apart from one rounding per position.
			const scanned = coverage(model)
			const sales = saleBounds(model)
			if (state.covered < scanned || state.covered > scanned + rounding(model.price)) throw new Error(`Coverage ${state.covered} is not ${scanned}\n${context()}`)
			if (state.saleCoverage + rounding(model.price) < sales.low || state.saleCoverage > sales.high + rounding(model.price)) throw new Error(`Sale coverage ${state.saleCoverage} is outside ${sales.low}..${sales.high}\n${context()}`)
			if (model.owners.some(owner => coveredBy(owner, model.price) < owner.commitment)) outcomes.partial++
			// No commitment leaves while claims need it.
			if (executed) {
				outcomes.executed++
				if (state.covered + rounding(model.price) < model.demand) throw new Error(`Reduction left coverage below demand\n${context()}`)
			}
			// Every fee is owned, burned or still vesting, to the last unit.
			const owned = state.accounts.reduce((sum, account) => sum + account.fees, 0n)
			expect(`${owned + state.pendingBurn + state.outstanding + (state.paid - paidBefore) + model.flushed}\n${context()}`).toBe(`${model.fundedRawCollateral}\n${context()}`)
			expect(`${state.repBalance}\n${context()}`).toBe(`${model.owners.reduce((sum, owner) => sum + owner.free + owner.rep, 0n)}\n${context()}`)
			// Income per owner. Coverage rounding moves at most a few parts in 1e15 of a fee, since commitments start at 1e15.
			const tolerance = 40n * (model.credits + 1n) + model.fundedRawCollateral / 10n ** 12n
			for (const [slot, owner] of model.owners.entries()) {
				const account = state.accounts[slot]
				if (account === undefined) throw new Error('Chain account missing')
				const difference = account.fees + owner.claimedRawCollateral - owner.feesScaled / SCALE
				if (max(difference, -difference) > tolerance) throw new Error(`Owner ${slot} earned ${account.fees + owner.claimedRawCollateral}, model ${owner.feesScaled / SCALE}\n${context()}`)
			}
			const burned = state.pendingBurn + model.flushed - model.burnedScaled / SCALE
			if (max(burned, -burned) > 4n * tolerance) throw new Error(`Burned ${state.pendingBurn + model.flushed}, model ${model.burnedScaled / SCALE}\n${context()}`)
		}
		return outcomes
	}

	const totals = { executed: 0, partial: 0, accepted: 0, rejected: 0 }
	const steps = positiveFuzzInteger('AUDIT_FUZZ_STEPS', 150)
	for (const seed of auditFuzzSeeds([1, 2, 3, 5, 8, 13, 21, 34]))
		test(`random histories keep coverage, fee, queue and custody accounting equal to a scan of every owner (seed ${seed})`, async () => {
			const outcomes = await run(seed, steps)
			totals.executed += outcomes.executed
			totals.partial += outcomes.partial
			totals.accepted += outcomes.accepted
			totals.rejected += outcomes.rejected
		})

	test('the generator keeps reaching executed reductions and partly covered positions', () => {
		expect(totals.executed).toBeGreaterThan(20)
		expect(totals.partial).toBeGreaterThan(100)
		expect(totals.accepted).toBeGreaterThan(totals.rejected)
	})
})
