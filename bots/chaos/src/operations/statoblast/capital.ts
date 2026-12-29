import { erc20Abi, securityPoolUnderwriterLedgerAbi } from '@zoltar/bot-shared/contracts/abi'
import { getAddress } from '@zoltar/bot-shared/ethereum'
import type { SecurityPoolCapitalSnapshot } from '../security-pool-types.ts'
import type { EcosystemSnapshot, OperationContinuationContext, OperationDefinition, PlanningOptions } from '../types.ts'
import { allowance, amount, choose, eligible, eventEvidence, encodePreflightCall, encodeStep, erc20AllowanceEvidence, erc20WalletDebit, mixSeed, ONE_TOKEN, optionAmount, planBase, tokenInventory } from '../planning.ts'
import { repSpend } from '../input-funding.ts'
import { inputInteger, inputMatches } from '../input-values.ts'
import { requiredVaultMetadataAmount, requiredVaultMetadataString } from './planning.ts'

function ownerCapital(snapshot: EcosystemSnapshot, options: PlanningOptions) {
	const target = options.genesisInitializationTarget
	const pool = target?.pool === undefined ? undefined : snapshot.pools.find(pool => pool.address.toLowerCase() === target.pool?.toLowerCase())
	return snapshot.securityPoolCapital.filter(
		capital =>
			capital.owner.toLowerCase() === snapshot.wallet.address.toLowerCase() &&
			inputMatches(options, 'securityPool', capital.securityPool) &&
			inputMatches(options, 'universeId', capital.universeId) &&
			(target === undefined || (capital.universeId === target.universeId && (target.pool === undefined || pool?.securityPool.toLowerCase() === capital.securityPool.toLowerCase()))),
	)
}

export function openCapital(snapshot: EcosystemSnapshot, options: PlanningOptions) {
	return ownerCapital(snapshot, options).filter(capital => !capital.frozen && !capital.importing && !capital.forkChoiceExported && amount(capital.forkTime) === 0n)
}

function approval(snapshot: EcosystemSnapshot, token: `0x${string}`, ledger: `0x${string}`, spend: bigint, revoke = false) {
	return encodeStep({
		abi: erc20Abi,
		args: [ledger, spend],
		evidence: [erc20AllowanceEvidence(token, snapshot.wallet.address, ledger, spend)],
		functionName: 'approve',
		id: revoke ? 'revoke-capital-rep' : 'approve-capital-rep',
		label: revoke ? 'Revoke security pool capital approval' : 'Approve security pool capital REP',
		to: token,
	})
}

function depositStep(snapshot: EcosystemSnapshot, token: `0x${string}`, ledger: `0x${string}`, spend: bigint) {
	return encodeStep({
		abi: securityPoolUnderwriterLedgerAbi,
		args: [spend],
		functionName: 'deposit',
		id: 'deposit-capital',
		label: 'Deposit REP into security pool capital',
		to: ledger,
		walletAssetDebits: [erc20WalletDebit(token, spend, 'rep')],
		preflightCalls: [encodePreflightCall({ abi: securityPoolUnderwriterLedgerAbi, args: [spend], caller: snapshot.wallet.address, expectedResult: '0x', functionName: 'deposit', label: 'Revalidate REP deposit into the security pool', to: ledger })],
	})
}

function depositCandidates(snapshot: EcosystemSnapshot, options: PlanningOptions) {
	return openCapital(snapshot, options)
		.filter(capital => !capital.ownerLiquidating)
		.map(capital => {
			// Automatic deposits should fund at least one commitment. Explicit top-ups may be smaller.
			const ceil = (value: bigint, divisor: bigint) => (value + divisor - 1n) / divisor
			const base = ceil(amount(capital.minimumCommitmentRawCollateral) * amount(capital.conservativePrice), ONE_TOKEN)
			const secured = ceil(base * amount(capital.securityMultiplierBps), 10_000n)
			const required = ceil(secured * (amount(capital.targetHealthFactorBps) || 10_000n), 10_000n)
			const minimum = options.operationInputs?.['amount'] !== undefined || required === 0n ? 1n : required
			return { capital, spend: repSpend(snapshot, capital, options, depositCapital.id, minimum) }
		})
		.filter(candidate => candidate.spend > 0n)
}

function cleanup(snapshot: EcosystemSnapshot, context: OperationContinuationContext, token: `0x${string}`, ledger: `0x${string}`, spend: bigint) {
	const previous = context.previousPlan.steps.find(step => step.id === 'approve-capital-rep')
	const expected = approval(snapshot, token, ledger, spend)
	if (previous === undefined || previous.to.toLowerCase() !== expected.to.toLowerCase() || previous.data !== expected.data || !context.confirmedStepIds.includes(previous.id)) return undefined
	return planBase({
		continuationDisposition: 'cleanup-only',
		definitionId: depositCapital.id,
		ecosystem: 'statoblast',
		label: 'Clean up security pool capital approval',
		metadata: context.previousPlan.metadata,
		postconditions: ['Workflow-created capital allowance is zero'],
		risk: 'medium',
		snapshot,
		steps: [approval(snapshot, token, ledger, 0n, true)],
	})
}

export const depositCapital: OperationDefinition = {
	id: 'statoblast.capital.deposit',
	label: 'Deposit REP into the security pool',
	method: 'deposit',
	contract: 'SecurityPoolUnderwriterLedger',
	classification: 'selectable',
	ecosystem: 'statoblast',
	risk: 'medium',
	description: 'Deposits REP into the wallet’s security pool position, backing all its questions without changing the chosen health target.',
	discoveryInputs: ['security pool capital', 'wallet REP balances and underwriter ledger allowances'],
	evaluate: (snapshot, options) => eligible(depositCandidates(snapshot, options).length > 0 ? undefined : 'No active security pool with spendable wallet REP'),
	buildPlan(snapshot, options) {
		const candidate = choose(depositCandidates(snapshot, options), mixSeed(options.seed, depositCapital.id))
		if (candidate === undefined) return undefined
		const { capital, spend } = candidate
		const needsApproval = allowance(tokenInventory(snapshot, capital.repToken), capital.underwriterLedger) < spend
		return planBase({
			definitionId: depositCapital.id,
			ecosystem: 'statoblast',
			label: depositCapital.label,
			metadata: { securityPool: capital.securityPool, universeId: capital.universeId, underwriterLedger: capital.underwriterLedger, repToken: capital.repToken, amountAttoRep: spend.toString() },
			maximumCleanupTransactionCount: needsApproval ? 1 : undefined,
			postconditions: ['The owner’s REP principal in the security pool increases'],
			risk: 'medium',
			snapshot,
			steps: [...(needsApproval ? [approval(snapshot, capital.repToken, capital.underwriterLedger, spend)] : []), depositStep(snapshot, capital.repToken, capital.underwriterLedger, spend)],
		})
	},
	buildContinuationPlan(snapshot, options, context) {
		const metadata = context.previousPlan.metadata
		const token = getAddress(requiredVaultMetadataString(metadata, 'repToken'))
		const ledger = getAddress(requiredVaultMetadataString(metadata, 'underwriterLedger'))
		const securityPool = getAddress(requiredVaultMetadataString(metadata, 'securityPool'))
		const universeId = requiredVaultMetadataString(metadata, 'universeId')
		const spend = requiredVaultMetadataAmount(metadata, 'amountAttoRep')
		const revoke = () => cleanup(snapshot, context, token, ledger, spend)
		if (context.continuationDisposition === 'cleanup-only') return revoke()
		const capital = openCapital(snapshot, options).find(candidate => candidate.securityPool.toLowerCase() === securityPool.toLowerCase() && candidate.universeId === universeId && candidate.underwriterLedger.toLowerCase() === ledger.toLowerCase() && candidate.repToken.toLowerCase() === token.toLowerCase())
		const previousApproval = context.previousPlan.steps.find(step => step.id === 'approve-capital-rep')
		const expectedApproval = approval(snapshot, token, ledger, spend)
		const expectedAction = spend > 0n ? depositStep(snapshot, token, ledger, spend) : undefined
		const previousAction = context.previousPlan.steps.find(step => step.id === 'deposit-capital')
		const inventory = tokenInventory(snapshot, token)
		const approved = allowance(inventory, ledger) >= spend
		if (
			capital === undefined ||
			capital.ownerLiquidating ||
			inventory === undefined ||
			spend === 0n ||
			spend > optionAmount(options, 'maxRepSpendAttoRep', ONE_TOKEN) ||
			amount(inventory.balance) < spend + optionAmount(options, 'minimumRepReserveAttoRep', ONE_TOKEN) ||
			JSON.stringify(previousAction) !== JSON.stringify(expectedAction) ||
			(previousApproval !== undefined && (previousApproval.to.toLowerCase() !== expectedApproval.to.toLowerCase() || previousApproval.data !== expectedApproval.data)) ||
			(previousApproval === undefined && !approved) ||
			(previousApproval !== undefined && context.confirmedStepIds.includes(previousApproval.id) && !approved)
		)
			return revoke()
		if (expectedAction === undefined) return revoke()
		return planBase({
			definitionId: depositCapital.id,
			ecosystem: 'statoblast',
			label: depositCapital.label,
			metadata,
			maximumCleanupTransactionCount: previousApproval === undefined ? undefined : 1,
			postconditions: ['The owner’s REP principal in the security pool increases'],
			risk: 'medium',
			snapshot,
			steps: [...(approved ? [] : [expectedApproval]), expectedAction],
		})
	},
}

type CapitalAction = 'withdraw' | 'claim' | 'reduce-to-zero' | 'try-execute-reduction' | 'collect-leftover-rep'
export function capitalAction(kind: CapitalAction): OperationDefinition {
	const id = `statoblast.capital.${kind}`
	const method = { withdraw: 'withdrawPrincipal', claim: 'claimEarnings', 'reduce-to-zero': 'setCommitment', 'try-execute-reduction': 'tryExecuteReduction', 'collect-leftover-rep': 'collectLeftoverRep' }[kind]
	const label = { withdraw: 'Withdraw free REP from the security pool', claim: 'Claim security pool earnings', 'reduce-to-zero': 'Reduce security pool commitment to zero', 'try-execute-reduction': 'Try to execute commitment reduction', 'collect-leftover-rep': 'Collect leftover REP of a fork branch' }[kind]
	const event = { withdraw: undefined, claim: undefined, 'reduce-to-zero': undefined, 'try-execute-reduction': 'ReductionExecuted(uint256,uint256)', 'collect-leftover-rep': 'LeftoverRepCollected(address,uint96,uint256)' }[kind]
	function candidates(snapshot: EcosystemSnapshot, options: PlanningOptions) {
		return (kind === 'withdraw' || kind === 'claim' ? ownerCapital(snapshot, options) : openCapital(snapshot, options)).filter(capital => {
			if (kind === 'withdraw') return amount(capital.withdrawableAttoRep) > 0n
			if (kind === 'claim') return amount(capital.feesRawCollateral) > 0n
			if (kind === 'reduce-to-zero') return amount(capital.commitmentRawCollateral) > 0n && !capital.reductionPending
			if (kind === 'collect-leftover-rep') return amount(capital.uncollectedAttoRep) > 0n
			return capital.reductionReady && capital.priceValid && amount(capital.priceValidUntil) > amount(snapshot.anchor.timestamp)
		})
	}
	function build(snapshot: EcosystemSnapshot, capital: SecurityPoolCapitalSnapshot) {
		let args: (bigint | string)[] = []
		if (kind === 'withdraw') args = [amount(capital.withdrawableAttoRep), snapshot.wallet.address]
		if (kind === 'claim') args = [snapshot.wallet.address]
		if (kind === 'reduce-to-zero') args = [0n]
		if (kind === 'try-execute-reduction') args = [amount(capital.positionId)]
		if (kind === 'collect-leftover-rep') args = [capital.owner]
		return planBase({
			definitionId: id,
			ecosystem: 'statoblast',
			label,
			metadata: { securityPool: capital.securityPool, universeId: capital.universeId, underwriterLedger: capital.underwriterLedger },
			postconditions: [label],
			risk: 'medium',
			snapshot,
			steps: [encodeStep({ abi: securityPoolUnderwriterLedgerAbi, args, functionName: method, id: kind, label, to: capital.underwriterLedger, ...(event === undefined ? {} : { evidence: [eventEvidence(capital.underwriterLedger, event)] }) })],
		})
	}
	return {
		id,
		label,
		method,
		contract: 'SecurityPoolUnderwriterLedger',
		classification: 'selectable',
		ecosystem: 'statoblast',
		risk: 'medium',
		description: `${label} through the owner’s shared underwriter ledger.`,
		discoveryInputs: ['security pool owner capital, uncollected leftover REP and reduction preview'],
		evaluate: (snapshot, options) => eligible(candidates(snapshot, options).length > 0 ? undefined : 'No eligible security pool capital'),
		buildPlan(snapshot, options) {
			const capital = choose(candidates(snapshot, options), mixSeed(options.seed, id))
			return capital === undefined ? undefined : build(snapshot, capital)
		},
	}
}

/** Invert the contract's three ceil divisions with floors, preserving its rounding. */
function affordableCommitment(capital: SecurityPoolCapitalSnapshot, health: bigint, principal = amount(capital.principalAttoRep)) {
	const price = amount(capital.conservativePrice)
	const multiplier = amount(capital.securityMultiplierBps)
	if (price === 0n || multiplier === 0n) return 0n
	return (((((principal * 10_000n) / health) * 10_000n) / multiplier) * 10n ** 18n) / price
}

export function capitalPolicy(kind: 'commitment' | 'health'): OperationDefinition {
	const id = `statoblast.capital.set-${kind}`
	const method = kind === 'commitment' ? 'setCommitment' : 'setHealthTarget'
	const label = kind === 'commitment' ? 'Set security pool commitment' : 'Set owner health target'
	function candidates(snapshot: EcosystemSnapshot, options: PlanningOptions) {
		return openCapital(snapshot, options).flatMap(capital => {
			const fresh = capital.priceValid && amount(capital.priceValidUntil) > amount(snapshot.anchor.timestamp)
			const health = amount(capital.targetHealthFactorBps) || 10_000n
			if (kind === 'health') {
				const target = inputInteger(options, 'healthFactorBps', health, 10_000n)
				if (target === health || (amount(capital.commitmentRawCollateral) > 0n && target > health && (!fresh || affordableCommitment(capital, target, amount(capital.pledgedAttoRep)) < amount(capital.commitmentRawCollateral)))) return []
				return [{ capital, value: target }]
			}
			if (capital.reductionPending) return []
			const maximum = affordableCommitment(capital, health)
			const minimum = amount(capital.minimumCommitmentRawCollateral)
			const target = inputInteger(options, 'commitmentRawCollateral', minimum)
			const current = amount(capital.commitmentRawCollateral)
			if (target < current && current - target < minimum) return []
			if (target === amount(capital.commitmentRawCollateral) || target === 0n || target < minimum || (target > amount(capital.commitmentRawCollateral) && (!fresh || target > maximum))) return []
			return [{ capital, value: target }]
		})
	}
	return {
		id,
		label,
		method,
		contract: 'SecurityPoolUnderwriterLedger',
		classification: 'selectable',
		ecosystem: 'statoblast',
		risk: 'medium',
		description: kind === 'health' ? 'Sets the wallet’s own health target above the protocol floor.' : 'Sets the wallet’s security pool commitment within its chosen collateral target.',
		discoveryInputs: ['owner principal and health', 'fresh conservative price', 'reduction state'],
		evaluate: (snapshot, options) => eligible(candidates(snapshot, options).length > 0 ? undefined : 'No affordable security pool policy change'),
		buildPlan(snapshot, options) {
			const candidate = choose(candidates(snapshot, options), mixSeed(options.seed, id))
			if (candidate === undefined) return undefined
			return planBase({
				definitionId: id,
				ecosystem: 'statoblast',
				label,
				metadata: { securityPool: candidate.capital.securityPool, universeId: candidate.capital.universeId, underwriterLedger: candidate.capital.underwriterLedger, value: candidate.value.toString() },
				postconditions: [label],
				risk: 'medium',
				snapshot,
				steps: [encodeStep({ abi: securityPoolUnderwriterLedgerAbi, args: [candidate.value], functionName: method, id: kind, label, to: candidate.capital.underwriterLedger })],
			})
		},
	}
}
