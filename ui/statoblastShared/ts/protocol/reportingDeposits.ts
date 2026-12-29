import { watchlistIncomplete } from '../copy/watchlist.js'
import { decodeEventLog, getAddress, parseAbiItem, toEventSelector, zeroAddress, type Address, type TransactionReceipt } from '@zoltar/core-shared/evm/ethereum'
import { sameAddress } from '@zoltar/ui-core-shared/lib/address.js'
import { getBrowserStorage } from '@zoltar/ui-core-shared/lib/browserStorage.js'
import { getReportingOutcomeKey } from '@zoltar/ui-core-shared/lib/contractEnums.js'
import { localEntityScopeForNetwork, parseStoredValue, serializeStoredValue } from '@zoltar/ui-core-shared/lib/localEntityStore.js'
import { decodeStoredValue } from '@zoltar/ui-core-shared/lib/storedValueReader.js'
import type { ReportingOutcomeKey, WriteClient } from '@zoltar/ui-core-shared/types/contracts.js'
import type { NetworkProfile } from '@zoltar/ui-core-shared/wallet/networkProfile.js'
import { getInfraContractAddresses } from './deploymentHelpers.js'
import { statoblast_questions_QuestionLedger_QuestionLedger as ledgerArtifact, statoblast_factories_SecurityPoolFactory_SecurityPoolFactory as factoryArtifact } from '../contractArtifact.js'

const depositEvent = parseAbiItem('event DepositOnOutcome(address indexed depositor, uint8 indexed outcome, uint256 amountAttoRep, uint256 depositIndex, uint256 cumulativeRepAmountAttoRep, uint256 resultingVaultDisputeStakedAttoRep)')
const depositEventSelector = toEventSelector(depositEvent)
const reportingOutcomes = ['invalid', 'yes', 'no'] as const

export type LocatedDeposit = {
	pool: Address
	questionId: bigint
	universeId: bigint
	outcome: ReportingOutcomeKey
	depositor: Address
	index: bigint
	originalAttoRep?: bigint | undefined
}

export function readLocatedDeposit(value: unknown): LocatedDeposit | undefined {
	const deposit = decodeStoredValue(value, read => ({
		pool: read.address('pool'),
		questionId: read.bigint('questionId'),
		universeId: read.bigint('universeId'),
		outcome: read.oneOf('outcome', reportingOutcomes),
		depositor: read.address('depositor'),
		index: read.bigint('index'),
		originalAttoRep: read.optional('originalAttoRep', read.bigint),
	}))
	if (deposit === undefined || sameAddress(deposit.pool, zeroAddress) || sameAddress(deposit.depositor, zeroAddress)) return undefined
	if (deposit.questionId < 0n || deposit.questionId >= 1n << 256n || deposit.universeId < 0n || deposit.universeId >= 1n << 256n || deposit.index < 0n || deposit.index >= 1n << 256n) return undefined
	if (deposit.originalAttoRep !== undefined && (deposit.originalAttoRep <= 0n || deposit.originalAttoRep >= 1n << 256n)) return undefined
	return deposit
}

export function locatedDepositKey({ pool, questionId, universeId, outcome, depositor, index }: LocatedDeposit) {
	return `${pool.toLowerCase()}:${questionId}:${universeId}:${outcome}:${depositor.toLowerCase()}:${index}`
}

export function reportingDepositStore(profile: NetworkProfile) {
	const { network, persistence } = localEntityScopeForNetwork(profile, 'statoblast', 'question')
	const storage = getBrowserStorage(persistence === 'session' ? 'sessionStorage' : 'localStorage')
	const key = `zoltar-ui:statoblast:located-deposits:v1:${network}`
	const read = () => {
		try {
			if (storage === undefined) return []
			const merged = new Map<string, LocatedDeposit>()
			const include = (value: unknown) => {
				const deposit = readLocatedDeposit(value)
				if (deposit === undefined) return
				const id = locatedDepositKey(deposit)
				if (merged.get(id)?.originalAttoRep === undefined) merged.set(id, deposit)
			}
			// Existing browser installations may still have the original network-wide list.
			const load = (name: string) => {
				try {
					const raw = storage.getItem(name)
					if (raw !== null) {
						const parsed = parseStoredValue(raw)
						if (name === key && Array.isArray(parsed)) parsed.forEach(include)
						else include(parsed)
					}
				} catch (error) {
					if (!(error instanceof SyntaxError)) throw error
				}
			}
			load(key)
			for (let index = 0; index < storage.length; index++) {
				const name = storage.key(index)
				if (name?.startsWith(key + ':')) load(name)
			}
			return [...merged.values()]
		} catch (error) {
			if (error instanceof SyntaxError || error instanceof DOMException) return []
			throw error
		}
	}
	return {
		read,
		add: (deposits: readonly LocatedDeposit[]) => {
			// Different indexes never replace one another. Keep partial observations
			// separate so a late import cannot erase a known original principal.
			for (const deposit of deposits) {
				const suffix = deposit.originalAttoRep === undefined ? 'partial' : 'full'
				if (storage === undefined) throw new Error(watchlistIncomplete)
				storage.setItem(key + ':' + locatedDepositKey(deposit) + ':' + suffix, serializeStoredValue(deposit))
			}
		},
	}
}

function decodeReportingDepositReceipt(receipt: Pick<TransactionReceipt, 'logs'>, game: Address, wallet: Address) {
	return receipt.logs.flatMap(log => {
		if (!sameAddress(log.address, game) || log.topics[0] !== depositEventSelector) return []
		try {
			const { args } = decodeEventLog({ abi: [depositEvent], data: log.data, topics: log.topics })
			if (Array.isArray(args) || !('outcome' in args) || (typeof args['outcome'] !== 'number' && typeof args['outcome'] !== 'bigint')) return []
			const outcome = getReportingOutcomeKey(args['outcome'])
			if (outcome === 'none' || !('depositor' in args) || typeof args['depositor'] !== 'string' || !sameAddress(args['depositor'], wallet)) return []
			if (!('amountAttoRep' in args) || typeof args['amountAttoRep'] !== 'bigint' || args['amountAttoRep'] <= 0n || !('depositIndex' in args) || typeof args['depositIndex'] !== 'bigint') return []
			return [{ outcome, index: args['depositIndex'], originalAttoRep: args['amountAttoRep'] }]
		} catch (error) {
			if (error instanceof Error && (error.name === 'DecodeLogDataMismatch' || error.name === 'DecodeLogTopicsMismatch')) return []
			throw error
		}
	})
}

/** Derive the trusted game and deposit identity from chain state at the user's confirmed report. */
export async function captureReportingDeposits(client: Pick<WriteClient, 'account' | 'readContract'>, profile: NetworkProfile, ledger: Address, universeId: bigint, receipt: Pick<TransactionReceipt, 'blockNumber' | 'logs'>) {
	if (typeof window === 'undefined' || !receipt.logs?.some(log => log.topics[0] === depositEventSelector)) return false
	const blockNumber = receipt.blockNumber
	const ledgerRead = { abi: ledgerArtifact.abi, address: ledger, blockNumber }
	const [game, questionId, pool] = await Promise.all([
		client.readContract({ ...ledgerRead, functionName: 'escalationGame' }),
		client.readContract({ ...ledgerRead, functionName: 'questionId' }),
		client.readContract({ abi: factoryArtifact.abi, address: getInfraContractAddresses(profile).securityPoolFactory, functionName: 'securityPoolOf', args: [ledger], blockNumber }),
	])
	if (sameAddress(game, zeroAddress) || sameAddress(pool, zeroAddress)) return false
	const depositor = getAddress(client.account.address)
	const deposits = decodeReportingDepositReceipt(receipt, game, depositor)
	if (deposits.length === 0) return false
	const store = reportingDepositStore(profile)
	const expected = deposits.map(deposit => ({ ...deposit, pool, questionId, universeId, depositor }))
	store.add(expected)
	const saved = new Set(store.read().map(locatedDepositKey))
	return expected.every(deposit => saved.has(locatedDepositKey(deposit)))
}
