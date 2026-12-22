import { encodeFunctionData, getAddress, isAddress, parseAbi, zeroAddress, type Address, type AbiValue } from '@zoltar/core-shared/evm/ethereum'
import type { SecurityPoolReadClient } from './securityPoolRead.js'
import { decodeBool, decodeFields, decodeUint } from './securityPoolDecoding.js'

const abi = parseAbi([
	'function forkController() view returns (address)',
	'function securityPool() view returns (address)',
	'function zoltar() view returns (address)',
	'function getForkSchedule(uint256 universeId) view returns ((uint8 phase,uint256 forkTime,uint256 choiceDeadline,uint256 pricingDeadline,uint256 activationDeadline))',
	'function getBranchStatus(uint256 universeId) view returns ((uint8 stage,uint256 parent,uint256 outcome,uint256 chosenPledgedAttoRep,uint256 chosenCommitment,uint256 parentCash,address repairAuction,uint48 inheritedTime,uint48 activatedAt,bool reportingOpen))',
	'function getChildUniverseId(uint256 universeId,uint256 outcome) pure returns (uint256)',
	'function getRepToken(uint256 universeId) view returns (address)',
	'function underwriterLedger(uint256 universeId) view returns (address)',
	'function forks(uint256 universeId) view returns (uint256 pledgedAttoRep,uint256 commitment,uint256 cash,uint256 units,uint256 chosenCommitment,bool frozen,bool migrationPrepared)',
	'function choices(uint256 source,address owner) view returns (uint256 outcome,bool recorded)',
	'function freeze(uint256 source)',
	'function choose(uint256 source,uint256 outcome,uint256 expectedRep,uint256 expectedCommitment,uint256 deadline) returns (uint256,uint256)',
	'function prepareBranch(uint256 source,uint256 outcome) returns (uint256)',
	'function startBranch(uint256 source,uint256 outcome) returns (uint256)',
	'function activateBranch(uint256 child)',
])
function address(value: unknown, allowZero = false): Address {
	if (typeof value !== 'string' || !isAddress(value) || (!allowZero && getAddress(value) === zeroAddress)) throw new Error('Choose a nonzero contract address.')
	return getAddress(value)
}
type ForkRequest = { owner: Address; controller: Address; universeId: bigint }
function request(parameters: ForkRequest, functionName: string, args: readonly AbiValue[] = [], value = 0n) {
	return { account: address(parameters.owner), to: address(parameters.controller), value: decodeUint(value, 'Transaction value'), data: encodeFunctionData({ abi, functionName, args: [decodeUint(parameters.universeId, 'Universe', 256), ...args] }) }
}
/** One irrevocable choice moves the owner's committed principal; idle REP and old fees stay in the source. */
export function buildSecurityPoolForkChoiceRequest(parameters: ForkRequest & { outcomeIndex: bigint; position: { rep: bigint; commitment: bigint }; deadline: bigint }) {
	return request(parameters, 'choose', [decodeUint(parameters.outcomeIndex, 'Fork outcome'), decodeUint(parameters.position.rep, 'Pledged REP'), decodeUint(parameters.position.commitment, 'Commitment'), decodeUint(parameters.deadline, 'Deadline')])
}
/** Prepare one branch's capital modules in a separate, bounded deployment transaction. */
export function buildSecurityPoolForkPreparationRequest(parameters: ForkRequest & { outcomeIndex: bigint }) {
	return request(parameters, 'prepareBranch', [decodeUint(parameters.outcomeIndex, 'Fork outcome')])
}
/** Permissionless shared preparation touches one branch, independently of question count. */
export function buildSecurityPoolForkStartRequest(parameters: ForkRequest & { outcomeIndex: bigint }) {
	return request(parameters, 'startBranch', [decodeUint(parameters.outcomeIndex, 'Fork outcome')])
}
export function buildSecurityPoolForkFinalizeRequest(parameters: ForkRequest) {
	return request(parameters, 'activateBranch')
}
// The coordinator owns both enum orders. Unknown values fail closed.
export function decodeForkPhase(value: unknown) {
	const phase = (['inactive', 'operational', 'choosing', 'pricing', 'recapitalizing', 'finalizable'] as const)[Number(decodeUint(value, 'Fork phase', 8))]
	if (phase === undefined) throw new Error('Unknown fork phase.')
	return phase
}
function scheduledPhase(timestamp: bigint, choiceDeadline: bigint, pricingDeadline: bigint, activationDeadline: bigint) {
	if (timestamp < choiceDeadline) return 'choosing'
	if (timestamp < pricingDeadline) return 'pricing'
	return timestamp < activationDeadline ? 'recapitalizing' : 'finalizable'
}
export type SecurityPoolForkSnapshot = Awaited<ReturnType<typeof loadSecurityPoolForkSnapshot>>
/** Bounded reads at one block; no owner, question, bid or ancestor enumeration. */
export async function loadSecurityPoolForkSnapshot(parameters: { client: SecurityPoolReadClient; securityPool: Address; owner: Address; universeId: bigint; outcomeIndex?: bigint }) {
	const { client } = parameters
	const securityPool = address(parameters.securityPool)
	const owner = address(parameters.owner)
	const universeId = decodeUint(parameters.universeId, 'Universe', 256)
	const [block, chainId] = await Promise.all([client.getBlock(), client.getChainId()])
	if (block.number === undefined || block.hash === undefined) throw new Error('Fork snapshot requires a mined block.')
	const blockNumber = block.number
	const blockHash = block.hash
	const read = (target: Address, functionName: string, args: readonly AbiValue[] = []) => client.readContract({ address: target, abi, functionName, args, blockNumber })
	const [controllerValue, zoltarValue] = await Promise.all([read(securityPool, 'forkController'), read(securityPool, 'zoltar')])
	const controller = address(controllerValue)
	const zoltar = address(zoltarValue)
	const [authority, protocol, scheduleValue, forkValue, choiceValue] = await Promise.all([read(controller, 'securityPool'), read(controller, 'zoltar'), read(controller, 'getForkSchedule', [universeId]), read(controller, 'forks', [universeId]), read(controller, 'choices', [universeId, owner])])
	if (address(authority) !== securityPool || address(protocol) !== zoltar) throw new Error('The fork contract belongs to a different security pool.')
	const f = decodeFields(forkValue, ['pledgedAttoRep', 'commitment', 'cash', 'units', 'chosenCommitment', 'frozen', 'migrationPrepared'], 'Invalid security pool fork response.')
	const c = decodeFields(choiceValue, ['outcome', 'recorded'], 'Invalid security pool fork response.')
	const fork = {
		pledgedAttoRep: decodeUint(f[0], 'Fork pledged REP'),
		commitment: decodeUint(f[1], 'Fork commitment'),
		cash: decodeUint(f[2], 'Fork cash'),
		units: decodeUint(f[3], 'Fork units'),
		chosenCommitment: decodeUint(f[4], 'Chosen fork commitment'),
		frozen: decodeBool(f[5], 'Invalid security pool fork state.'),
		migrationPrepared: decodeBool(f[6], 'Invalid security pool fork state.'),
	}
	if (fork.chosenCommitment > fork.commitment) throw new Error('Invalid fork accounting.')
	const choice = { outcomeIndex: decodeUint(c[0], 'Chosen outcome'), recorded: decodeBool(c[1], 'Invalid security pool fork state.') }
	const chosenOutcome = choice.recorded ? choice.outcomeIndex : undefined
	const outcomeIndex = parameters.outcomeIndex === undefined ? chosenOutcome : decodeUint(parameters.outcomeIndex, 'Fork outcome')
	let branch:
		| {
				stage: 'unprepared' | 'prepared' | 'started' | 'active'
				repairAuction: Address
				inheritedTime: bigint
				activatedAt: bigint
				reportingOpen: boolean
				universeId: bigint
				parent: bigint
				outcomeIndex: bigint
				chosenPledgedAttoRep: bigint
				chosenCommitment: bigint
				parentCash: bigint
				prepared: boolean
				started: boolean
				ready: boolean
				repToken: Address
				underwriterLedger: Address
		  }
		| undefined
	if (outcomeIndex !== undefined) {
		const child = decodeUint(await read(zoltar, 'getChildUniverseId', [universeId, outcomeIndex]), 'Child universe', 256)
		const branchValue = await read(controller, 'getBranchStatus', [child])
		const b = decodeFields(branchValue, ['stage', 'parent', 'outcome', 'chosenPledgedAttoRep', 'chosenCommitment', 'parentCash', 'repairAuction', 'inheritedTime', 'activatedAt', 'reportingOpen'], 'Invalid security pool branch response.')
		const stage = (['unprepared', 'prepared', 'started', 'active'] as const)[Number(decodeUint(b[0], 'Branch stage', 8))]
		if (stage === undefined) throw new Error('Unknown branch stage.')
		const prepared = stage !== 'unprepared'
		const parent = decodeUint(b[1], 'Parent universe', 256)
		const branchOutcome = decodeUint(b[2], 'Branch outcome')
		if (prepared && (parent !== universeId || branchOutcome !== outcomeIndex)) throw new Error('Selected branch belongs to a different fork.')
		const [token, capital] = prepared ? await Promise.all([read(zoltar, 'getRepToken', [child]), read(securityPool, 'underwriterLedger', [child])]) : [zeroAddress, zeroAddress]
		branch = {
			universeId: child,
			parent,
			outcomeIndex,
			stage,
			chosenPledgedAttoRep: decodeUint(b[3], 'Chosen backing'),
			chosenCommitment: decodeUint(b[4], 'Chosen commitment'),
			parentCash: decodeUint(b[5], 'Child cash'),
			repairAuction: address(b[6], true),
			inheritedTime: decodeUint(b[7], 'Inherited time', 48),
			activatedAt: decodeUint(b[8], 'Activation time', 48),
			reportingOpen: decodeBool(b[9], 'Invalid reporting status.'),
			prepared,
			started: stage === 'started' || stage === 'active',
			ready: stage === 'active',
			repToken: address(token, true),
			underwriterLedger: address(capital, !prepared),
		}
	}
	const [phaseValue, forkTimeValue, choiceDeadlineValue, pricingDeadlineValue, activationDeadlineValue] = decodeFields(scheduleValue, ['phase', 'forkTime', 'choiceDeadline', 'pricingDeadline', 'activationDeadline'], 'Invalid fork schedule.')
	const phase = decodeForkPhase(phaseValue)
	const forkTime = decodeUint(forkTimeValue, 'Fork time')
	const choiceDeadline = decodeUint(choiceDeadlineValue, 'Choice deadline')
	const pricingDeadline = decodeUint(pricingDeadlineValue, 'Pricing deadline')
	const activationDeadline = decodeUint(activationDeadlineValue, 'Activation deadline')
	// The fork contract reports zero deadlines until this universe has forked and its own branch is ready.
	if (phase === 'inactive' || phase === 'operational') {
		if (choiceDeadline !== 0n || pricingDeadline !== 0n || activationDeadline !== 0n || (phase === 'operational' && forkTime !== 0n)) throw new Error('Invalid native fork deadlines.')
	} else {
		if (forkTime === 0n || choiceDeadline <= forkTime || pricingDeadline <= choiceDeadline || activationDeadline <= pricingDeadline) throw new Error('Invalid native fork deadlines.')
		if (phase !== scheduledPhase(block.timestamp, choiceDeadline, pricingDeadline, activationDeadline)) throw new Error('Inconsistent fork phase.')
	}
	const [finalBlock, finalChain] = await Promise.all([client.getBlock({ blockNumber }), client.getChainId()])
	if (finalChain !== chainId || finalBlock.hash !== blockHash) throw new Error('Fork snapshot changed. Refresh and retry.')
	return { chainId, blockNumber, blockHash, timestamp: block.timestamp, securityPool, owner, controller, zoltar, universeId, phase, forkTime, choiceDeadline, pricingDeadline, activationDeadline, fork, choice, branch }
}
