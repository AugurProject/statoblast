import { bigintToSafeNumber, decodeEventLog, encodeAbiParameters, readContractAtBlock, rpcFailureWithContext, type Address, type Hex, type TransactionLog } from '@zoltar/bot-shared/ethereum'
import { erc20Abi, openOracleAbi, openOracleArbitrageExecutorAbi, sharedPoolPriceFeedAbi } from '#contracts/abi'
import type { Configuration } from '#config/configuration'
import { receiptGasExpendituresWithQuorum, recoveredTransactionIntentMismatch, transactionIntentWithQuorum } from '#execution/execution-orchestration'
import type { ReadClient, RecoveryConfiguration } from '#core/operator-types'
import type { CoordinatorGamePolicy } from '#core/game-policy'
import { requiredBigint, requiredRpcAddress, requiredTuple } from '#core/rpc-validation'
import { batchRead, batchValue, type BatchReader } from '#core/batch-read'
import { calculateNextAmount1 } from '#core/strategy'
import { compareLogs, MAX_LOG_SCAN_RANGE, reportId as loggedReportId } from '#monitoring/oracle-log-state'
import { sameAddress } from '@zoltar/core-shared/evm/address'
import { fetchLogsWithAdaptiveRanges, type LogRange } from '@zoltar/bot-shared/monitoring/block-sync'
import { permanentHistoricalLogError } from '@zoltar/bot-shared/monitoring/log-availability'
import { endpointLabel } from '@zoltar/bot-shared/monitoring/connectivity'
import { availableSettledValues, settledQuorumValue, sharedQuorumBlockNumber } from '@zoltar/bot-shared/monitoring/read-quorum'
import { ConnectivityDegradedError } from '@zoltar/bot-shared/monitoring/resilience'
import type { DurableTransactionIntent } from '#state/position-store'
import { decimalWeth } from '#state/operator-state'
import { decodeOpenOracleStatePreimage, hashOpenOracleStatePreimage, OPEN_ORACLE_REPORT_DISPUTED_TOPIC, type OpenOracleGame, type OpenOracleStatePreimage } from '@zoltar/open-oracle-shared/openOracle/openOracle'

export function dateFromBlockTimestamp(timestamp: bigint) {
	const milliseconds = timestamp * 1_000n
	if (milliseconds < 0n || milliseconds > 8_640_000_000_000_000n) throw new Error('Canonical block timestamp is outside the supported date range')
	return new Date(bigintToSafeNumber(milliseconds, 'Canonical block timestamp'))
}

export async function confirmedGasExpenditures(readClients: readonly ReadClient[], config: Pick<Configuration, 'connectivity' | 'quorumRpcUrls' | 'rpcQuorum'>, label: string, receipts: Parameters<typeof receiptGasExpendituresWithQuorum>[3]) {
	const expenditures = await receiptGasExpendituresWithQuorum(readClients, [config.connectivity.readRpcUrl, ...config.quorumRpcUrls], label, receipts, config.rpcQuorum)
	return expenditures.map(expenditure => ({
		costEth: decimalWeth(expenditure.costAttoEth),
		includedAt: expenditure.includedAt,
		transactionHash: expenditure.transactionHash,
	}))
}

export function durableTransactionIntent(transaction: { input: Hex; to?: Address | null | undefined; value: bigint }): DurableTransactionIntent {
	if (transaction.to === undefined || transaction.to === null) throw new Error('Contract execution transaction is missing its destination')
	return {
		data: transaction.input,
		to: transaction.to,
		value: transaction.value.toString(),
	}
}

export async function recoveredTransactionIntentMismatchWithQuorum(readClients: readonly ReadClient[], config: Pick<Configuration, 'connectivity' | 'quorumRpcUrls' | 'rpcQuorum'>, label: string, transactionHash: Hex, account: Address, nonce: string | undefined, expected: DurableTransactionIntent | undefined) {
	const actual = await transactionIntentWithQuorum(readClients, [config.connectivity.readRpcUrl, ...config.quorumRpcUrls], label, transactionHash, config.rpcQuorum)
	return recoveredTransactionIntentMismatch(expected, actual, account, nonce)
}

export function hedgeExecutionFromLogs(logs: readonly { address: Address; data: Hex; topics: readonly Hex[] }[], executor: Address) {
	for (const log of logs) {
		if (log.address.toLowerCase() !== executor.toLowerCase()) continue
		try {
			const decoded = decodeEventLog({ abi: openOracleArbitrageExecutorAbi, data: log.data, topics: log.topics })
			if (decoded.eventName !== 'HedgeAndDisputeExecuted') continue
			return {
				account: decoded.args.account,
				boughtToken2: decoded.args.boughtToken2,
				contribution1: decoded.args.contribution1,
				contribution2: decoded.args.contribution2,
				hedgeAmountToken2: decoded.args.hedgeAmountToken2,
				hedgeAmountAttoWeth: decoded.args.hedgeAmountAttoWeth,
				reportId: decoded.args.reportId,
			}
		} catch (error) {
			void error
		}
	}
	throw new Error('Confirmed executor transaction did not emit HedgeAndDisputeExecuted')
}

export function lifecycleExecutionFromLogs(logs: readonly { address: Address; data: Hex; topics: readonly Hex[] }[], executor: Address) {
	for (const log of logs) {
		if (log.address.toLowerCase() !== executor.toLowerCase()) continue
		try {
			const decoded = decodeEventLog({ abi: openOracleArbitrageExecutorAbi, data: log.data, topics: log.topics })
			if (decoded.eventName !== 'LifecycleExecuted') continue
			return {
				account: decoded.args.account,
				amount1: decoded.args.amount1,
				amount2: decoded.args.amount2,
				reportId: decoded.args.reportId,
				settlerRewardAttoEth: decoded.args.settlerRewardAttoEth,
				token1: decoded.args.token1,
				token2: decoded.args.token2,
			}
		} catch (error) {
			void error
		}
	}
	throw new Error('Confirmed executor transaction did not emit LifecycleExecuted')
}

export function replacementCreditExecutionFromLogs(logs: readonly { address: Address; data: Hex; topics: readonly Hex[] }[], executor: Address, token?: Address) {
	for (const log of logs) {
		if (log.address.toLowerCase() !== executor.toLowerCase()) continue
		try {
			const decoded = decodeEventLog({ abi: openOracleArbitrageExecutorAbi, data: log.data, topics: log.topics })
			if (decoded.eventName !== 'ReplacementCreditWithdrawn' || (token !== undefined && decoded.args.token.toLowerCase() !== token.toLowerCase())) continue
			return {
				account: decoded.args.account,
				amount: decoded.args.amount,
				reportId: decoded.args.reportId,
				token: decoded.args.token,
			}
		} catch (error) {
			void error
		}
	}
	throw new Error('Confirmed executor transaction did not emit ReplacementCreditWithdrawn')
}

async function canonicalBlockSnapshot<T>(client: ReadClient, endpoint: string, blockNumber: bigint, label: string, read: () => Promise<T>) {
	const readBlock = async (phase: 'after' | 'before') => {
		try {
			const block = await client.getBlock({ blockNumber })
			if (block.hash === null || block.hash === undefined) throw new Error(`${label} block ${blockNumber.toString()} is missing its canonical hash ${phase} the read`)
			return { ...block, hash: block.hash }
		} catch (error) {
			throw rpcFailureWithContext(error, endpoint, 'eth_getBlockByNumber')
		}
	}
	const blockBefore = await readBlock('before')
	const value = await read()
	const blockAfter = await readBlock('after')
	if (blockBefore.hash.toLowerCase() !== blockAfter.hash.toLowerCase()) throw new Error(`Canonical block ${blockNumber.toString()} changed during ${label}`)
	return { blockHash: blockAfter.hash, blockTimestamp: blockAfter.timestamp, value }
}

export async function pendingNonceWithQuorum(clients: readonly ReadClient[], config: Pick<Configuration, 'connectivity' | 'quorumRpcUrls' | 'rpcQuorum'>, account: Address) {
	const endpoints = [config.connectivity.readRpcUrl, ...config.quorumRpcUrls]
	return settledQuorumValue(
		'pending account nonce used for signing',
		clients.map(async (client, index) => ({
			endpoint: endpointLabel(endpoints[index] ?? ''),
			value: await client.getTransactionCount({ address: account, blockTag: 'pending' }),
		})),
		config.rpcQuorum,
	)
}

export async function confirmedNonceWithQuorum(clients: readonly ReadClient[], config: Pick<Configuration, 'connectivity' | 'quorumRpcUrls' | 'rpcQuorum'>, account: Address, blockNumber: bigint) {
	const endpoints = [config.connectivity.readRpcUrl, ...config.quorumRpcUrls]
	return settledQuorumValue(
		`confirmed account nonce at block ${blockNumber.toString()}`,
		clients.map(async (client, index) => ({
			endpoint: endpointLabel(endpoints[index] ?? ''),
			value: await client.getTransactionCount({ address: account, blockNumber }),
		})),
		config.rpcQuorum,
	)
}

/**
 * The newest head the required number of readers has reached. A reader that is behind is lag, not a conflict. Callers
 * compare the result with their quote block and then require agreement on that block's hash, which rejects a fork.
 */
export async function currentBlockNumberWithQuorum(clients: readonly Pick<ReadClient, 'getBlockNumber'>[], config: Pick<Configuration, 'connectivity' | 'quorumRpcUrls' | 'rpcQuorum'>, label: string) {
	const endpoints = [config.connectivity.readRpcUrl, ...config.quorumRpcUrls]
	const settled = await Promise.allSettled(clients.map(async (client, index) => ({ endpoint: endpointLabel(endpoints[index] ?? ''), head: await client.getBlockNumber() })))
	const available = availableSettledValues(settled, { requirement: config.rpcQuorum, endpointOf: observation => observation.endpoint })
	if (new Set(available.map(observation => observation.endpoint)).size < config.rpcQuorum) throw new ConnectivityDegradedError(`${label} requires more available independent RPC endpoints`)
	return sharedQuorumBlockNumber(
		available.map(observation => observation.head),
		config.rpcQuorum,
	)
}

function decodeStoredReport(rawGame: unknown, rawHelper: unknown, id: bigint): OpenOracleStatePreimage {
	const game = requiredTuple(rawGame, 20, 'Stored OpenOracle game')
	const helper = requiredTuple(rawHelper, 3, 'Stored OpenOracle helper')
	return {
		game: {
			currentAmount1: requiredBigint(game[0], 'Stored OpenOracle currentAmount1'),
			currentAmount2: requiredBigint(game[1], 'Stored OpenOracle currentAmount2'),
			currentReporter: requiredRpcAddress(game[2], 'Stored OpenOracle currentReporter'),
			reportTimestamp: requiredBigint(game[3], 'Stored OpenOracle reportTimestamp'),
			settlementTimestamp: requiredBigint(game[4], 'Stored OpenOracle settlementTimestamp'),
			token1: requiredRpcAddress(game[5], 'Stored OpenOracle token1'),
			lastReportOppoTime: requiredBigint(game[6], 'Stored OpenOracle lastReportOppoTime'),
			settlementTime: requiredBigint(game[7], 'Stored OpenOracle settlementTime'),
			escalationHalt: requiredBigint(game[8], 'Stored OpenOracle escalationHalt'),
			protocolFeeRecipient: requiredRpcAddress(game[9], 'Stored OpenOracle protocolFeeRecipient'),
			settlerRewardAttoEth: requiredBigint(game[10], 'Stored OpenOracle settlerRewardAttoEth'),
			token2: requiredRpcAddress(game[11], 'Stored OpenOracle token2'),
			numReports: requiredBigint(game[12], 'Stored OpenOracle numReports'),
			disputeDelay: requiredBigint(game[13], 'Stored OpenOracle disputeDelay'),
			feePercentage: requiredBigint(game[14], 'Stored OpenOracle feePercentage'),
			multiplier: requiredBigint(game[15], 'Stored OpenOracle multiplier'),
			callbackContract: requiredRpcAddress(game[16], 'Stored OpenOracle callbackContract'),
			callbackGasLimit: requiredBigint(game[17], 'Stored OpenOracle callbackGasLimit'),
			protocolFee: requiredBigint(game[18], 'Stored OpenOracle protocolFee'),
			flags: requiredBigint(game[19], 'Stored OpenOracle flags'),
		},
		helper: {
			blockNumber: requiredBigint(helper[2], 'Stored OpenOracle helper blockNumber'),
			blockTimestamp: requiredBigint(helper[1], 'Stored OpenOracle helper blockTimestamp'),
			creator: requiredRpcAddress(helper[0], 'Stored OpenOracle helper creator'),
			reportId: id,
		},
	}
}

async function storedReport(client: ReadClient, openOracle: Address, id: bigint, blockNumber?: bigint | undefined): Promise<OpenOracleStatePreimage> {
	const [rawGame, rawHelper] = await Promise.all([
		blockNumber === undefined ? client.readContract({ address: openOracle, abi: openOracleAbi, functionName: 'storedGame', args: [id] }) : readContractAtBlock(client, { address: openOracle, abi: openOracleAbi, functionName: 'storedGame', args: [id] }, blockNumber),
		blockNumber === undefined ? client.readContract({ address: openOracle, abi: openOracleAbi, functionName: 'storedHelper', args: [id] }) : readContractAtBlock(client, { address: openOracle, abi: openOracleAbi, functionName: 'storedHelper', args: [id] }, blockNumber),
	])
	return decodeStoredReport(rawGame, rawHelper, id)
}

type CoordinatorReportConfiguration = Pick<Configuration, 'connectivity' | 'coordinatorAddresses' | 'openOracle' | 'quorumRpcUrls' | 'rpcQuorum'> & { network: Pick<Configuration['network'], 'multicall3'> }

/** Reads every coordinator's pending report id in one batch, then every pending report's stored state in a second. */
export async function pendingCoordinatorReports(client: BatchReader, config: Pick<CoordinatorReportConfiguration, 'coordinatorAddresses' | 'network' | 'openOracle'>, blockNumber: bigint, policies: readonly CoordinatorGamePolicy[] = []) {
	const pendingIds = await batchRead(
		client,
		config.network.multicall3,
		config.coordinatorAddresses.map(coordinator => ({ address: coordinator, abi: sharedPoolPriceFeedAbi, functionName: 'pendingReportId' })),
		blockNumber,
	)
	const pending = config.coordinatorAddresses.flatMap((coordinator, index) => {
		const reportId = requiredBigint(batchValue(pendingIds[index], `Coordinator ${coordinator} pending report id`), `Coordinator ${coordinator} pending report id`)
		const policy = policies.find(candidate => candidate.coordinator.toLowerCase() === coordinator.toLowerCase())
		const callback = policy?.reportCallback ?? coordinator
		const reportSponsors = policy?.reportSponsors
		if (reportSponsors !== undefined) {
			if (reportId !== 0n && reportSponsors[reportId.toString()] === undefined) throw new Error('Shared feed pending report is outside its authenticated candidate set')
			return Object.keys(reportSponsors).map(id => ({ callback, coordinator, reportId: BigInt(id) }))
		}
		return reportId === 0n ? [] : [{ callback, coordinator, reportId }]
	})
	const stored = await batchRead(
		client,
		config.network.multicall3,
		pending.flatMap(({ reportId }) => [
			{ address: config.openOracle, abi: openOracleAbi, functionName: 'storedGame', args: [reportId] },
			{ address: config.openOracle, abi: openOracleAbi, functionName: 'storedHelper', args: [reportId] },
		]),
		blockNumber,
	)
	return pending.map(({ callback, coordinator, reportId }, index) => {
		const report = decodeStoredReport(batchValue(stored[index * 2], `Stored OpenOracle game ${reportId.toString()}`), batchValue(stored[index * 2 + 1], `Stored OpenOracle helper ${reportId.toString()}`), reportId)
		if (report.helper.creator.toLowerCase() !== coordinator.toLowerCase()) throw new Error(`Coordinator ${coordinator} pending report ${reportId.toString()} was created by ${report.helper.creator}`)
		if (report.game.callbackContract.toLowerCase() !== callback.toLowerCase()) throw new Error(`Coordinator ${coordinator} pending report ${reportId.toString()} has an unauthenticated callback`)
		return report
	})
}

export async function pendingCoordinatorReportsWithQuorum(clients: readonly ReadClient[], config: CoordinatorReportConfiguration, blockNumber: bigint, policies: readonly CoordinatorGamePolicy[] = []) {
	const endpoints = [config.connectivity.readRpcUrl, ...config.quorumRpcUrls]
	return settledQuorumValue(
		`pending coordinator reports at block ${blockNumber.toString()}`,
		clients.map(async (client, index) => {
			const endpoint = endpointLabel(endpoints[index] ?? '')
			const snapshot = await canonicalBlockSnapshot(client, endpoint, blockNumber, 'pending coordinator report snapshot', () => pendingCoordinatorReports(client, config, blockNumber, policies))
			return { endpoint, value: { blockHash: snapshot.blockHash, reports: snapshot.value } }
		}),
		config.rpcQuorum,
	).then(result => result.reports)
}

type OwnDispute = { account: Address; amount1: bigint; amount2: bigint; blockNumber: bigint; transactionHash: Hex }

/** Decodes one `ReportDisputed` log and rejects it unless it describes a round of the stored report. */
function disputeFromLog(log: TransactionLog, openOracle: Address, stored: OpenOracleStatePreimage, range: LogRange) {
	const reportId = stored.helper.reportId
	const label = `OpenOracle report ${reportId.toString()} dispute event`
	const { blockHash, blockNumber, logIndex, transactionHash } = log
	if (log.removed === true || blockHash === undefined || blockNumber === undefined || logIndex === undefined || transactionHash === undefined) throw new Error(`${label} is not canonical`)
	if (!sameAddress(log.address, openOracle) || log.topics[0]?.toLowerCase() !== OPEN_ORACLE_REPORT_DISPUTED_TOPIC.toLowerCase() || loggedReportId(log) !== reportId || blockNumber < range.fromBlock || blockNumber > range.toBlock) throw new Error(`${label} is outside the requested filter`)
	const dispute = decodeOpenOracleStatePreimage(log.data, reportId)
	const { currentAmount1, currentAmount2, currentReporter, lastReportOppoTime, numReports, reportTimestamp, settlementTimestamp } = dispute.game
	// Every other field is fixed when the report is created, so the whole state must match once these are taken over.
	const expected = { game: { ...stored.game, currentAmount1, currentAmount2, currentReporter, lastReportOppoTime, numReports, reportTimestamp, settlementTimestamp }, helper: stored.helper }
	if (settlementTimestamp !== 0n || currentAmount2 === 0n || hashOpenOracleStatePreimage(dispute) !== hashOpenOracleStatePreimage(expected)) throw new Error(`${label} does not match the stored report`)
	return { blockHash, blockNumber, game: dispute.game, logIndex, transactionHash }
}

/**
 * Reads the dispute that directly followed `own` from one provider's logs, oldest first, so the search normally ends within
 * the settlement time of the own dispute. Returns `undefined` when the provider does not have both events.
 */
async function replacementDispute(client: ReadClient, openOracle: Address, stored: OpenOracleStatePreimage, own: OwnDispute, blockNumber: bigint) {
	const reportId = stored.helper.reportId
	const topics = [OPEN_ORACLE_REPORT_DISPUTED_TOPIC, encodeAbiParameters([{ type: 'uint256' }], [reportId])]
	let ownGame: OpenOracleGame | undefined
	for (let fromBlock = own.blockNumber; fromBlock <= blockNumber; fromBlock += MAX_LOG_SCAN_RANGE) {
		const lastBlock = fromBlock + MAX_LOG_SCAN_RANGE - 1n
		const range = { fromBlock, toBlock: lastBlock < blockNumber ? lastBlock : blockNumber }
		let logs: TransactionLog[]
		try {
			logs = await fetchLogsWithAdaptiveRanges({ nextBlock: range.fromBlock }, range.toBlock, MAX_LOG_SCAN_RANGE, requested => client.getLogs({ address: openOracle, ...requested, topics }))
		} catch (error) {
			if (permanentHistoricalLogError(error)) return undefined
			throw error
		}
		const disputes = logs.sort(compareLogs).map(log => disputeFromLog(log, openOracle, stored, range))
		for (const dispute of disputes) {
			const { blockHash, game, logIndex } = dispute
			if (ownGame === undefined) {
				if (dispute.transactionHash.toLowerCase() !== own.transactionHash.toLowerCase()) continue
				if (dispute.blockNumber !== own.blockNumber || !sameAddress(game.currentReporter, own.account) || game.currentAmount1 !== own.amount1 || game.currentAmount2 !== own.amount2) throw new Error(`Report ${reportId.toString()} entry dispute event does not match the position journal`)
				ownGame = game
				continue
			}
			const latest = stored.game.currentAmount1 === game.currentAmount1
			if (game.currentAmount1 !== calculateNextAmount1(ownGame) || game.currentAmount1 > stored.game.currentAmount1 || (latest && (game.currentAmount2 !== stored.game.currentAmount2 || !sameAddress(game.currentReporter, stored.game.currentReporter)))) {
				throw new Error(`Report ${reportId.toString()} replacement dispute event does not directly follow the position's dispute`)
			}
			return { amount1: game.currentAmount1, amount2: game.currentAmount2, blockHash, blockNumber: dispute.blockNumber, logIndex }
		}
		if (ownGame === undefined) return undefined
	}
	return undefined
}

/**
 * Agrees on the amounts of the dispute that replaced `own` at the stored report's canonical block. The stored report proves
 * the replacement exists, so a provider without its event has incomplete logs and counts as unavailable.
 */
export async function replacementDisputeWithQuorum(clients: readonly ReadClient[], config: Pick<Configuration, 'connectivity' | 'openOracle' | 'quorumRpcUrls' | 'rpcQuorum'>, stored: OpenOracleStatePreimage, own: OwnDispute, blockNumber: bigint) {
	const endpoints = [config.connectivity.readRpcUrl, ...config.quorumRpcUrls]
	const reportId = stored.helper.reportId.toString()
	const reads = clients.map(async (client, index) => {
		const endpoint = endpointLabel(endpoints[index] ?? '')
		const snapshot = await canonicalBlockSnapshot(client, endpoint, blockNumber, 'replacement dispute snapshot', () => replacementDispute(client, config.openOracle, stored, own, blockNumber))
		const dispute = snapshot.value
		if (dispute === undefined) return undefined
		if (dispute.blockNumber === blockNumber && dispute.blockHash.toLowerCase() !== snapshot.blockHash.toLowerCase()) throw new Error(`Report ${reportId} replacement dispute event is in a different canonical block`)
		return { endpoint, value: { blockHash: snapshot.blockHash, dispute: { ...dispute, blockHash: dispute.blockHash.toLowerCase() } } }
	})
	const settled = await Promise.allSettled(reads)
	const found = settled.flatMap(result => (result.status === 'fulfilled' && result.value !== undefined ? [result.value] : []))
	if (new Set(found.map(({ endpoint }) => endpoint)).size < config.rpcQuorum && settled.some(result => result.status === 'fulfilled' && result.value === undefined)) {
		throw new Error(`Report ${reportId} replacement dispute event is not yet available from enough read RPC endpoints`)
	}
	const observations = settled.flatMap(result => {
		if (result.status === 'rejected') return [Promise.reject(result.reason)]
		return result.value === undefined ? [] : [Promise.resolve(result.value)]
	})
	return settledQuorumValue(`replacement dispute for report ${reportId} at block ${blockNumber.toString()}`, observations, config.rpcQuorum)
}

export async function storedReportWithQuorum(clients: readonly ReadClient[], config: Configuration, id: bigint, blockNumber: bigint) {
	const endpoints = [config.connectivity.readRpcUrl, ...config.quorumRpcUrls]
	return settledQuorumValue(
		`stored report ${id.toString()} at block ${blockNumber.toString()}`,
		clients.map(async (client, index) => {
			const endpoint = endpointLabel(endpoints[index] ?? '')
			const snapshot = await canonicalBlockSnapshot(client, endpoint, blockNumber, `stored report ${id.toString()} snapshot`, () => storedReport(client, config.openOracle, id, blockNumber))
			return {
				endpoint,
				value: {
					blockHash: snapshot.blockHash,
					blockTimestamp: snapshot.blockTimestamp,
					report: snapshot.value,
				},
			}
		}),
		config.rpcQuorum,
	)
}

/** Reads the account's OpenOracle holdings and executor allowances for the position's collateral (`token1`) and report token. */
export async function lifecycleBalancesWithQuorum(clients: readonly ReadClient[], config: RecoveryConfiguration, account: Address, token1: Address, token: Address, blockNumber: bigint) {
	const executor = config.executor
	if (executor === undefined) throw new Error('Lifecycle balance reads require the authenticated executor')
	const endpoints = [config.connectivity.readRpcUrl, ...config.quorumRpcUrls]
	return settledQuorumValue(
		`position lifecycle balances at block ${blockNumber.toString()}`,
		clients.map(async (client, index) => {
			const endpoint = endpointLabel(endpoints[index] ?? '')
			const snapshot = await canonicalBlockSnapshot(client, endpoint, blockNumber, 'position lifecycle balance snapshot', () =>
				Promise.all([
					readContractAtBlock(client, { address: config.openOracle, abi: openOracleAbi, functionName: 'tokenHolder', args: [account, token1] }, blockNumber),
					readContractAtBlock(client, { address: config.openOracle, abi: openOracleAbi, functionName: 'tokenHolder', args: [account, token] }, blockNumber),
					readContractAtBlock(client, { address: config.openOracle, abi: openOracleAbi, functionName: 'internalAllowance', args: [account, executor, token1] }, blockNumber),
					readContractAtBlock(client, { address: config.openOracle, abi: openOracleAbi, functionName: 'internalAllowance', args: [account, executor, token] }, blockNumber),
					readContractAtBlock(client, { address: token, abi: erc20Abi, functionName: 'decimals' }, blockNumber),
				]),
			)
			const [rawHolderToken1, rawHolderToken, rawAllowanceToken1, rawAllowanceToken, rawTokenDecimals] = snapshot.value
			return {
				endpoint,
				value: {
					blockHash: snapshot.blockHash,
					blockTimestamp: snapshot.blockTimestamp,
					internalAllowanceToken: requiredBigint(rawAllowanceToken, 'OpenOracle token internal allowance'),
					internalAllowanceToken1: requiredBigint(rawAllowanceToken1, 'OpenOracle collateral internal allowance'),
					holderToken: requiredBigint(rawHolderToken, 'OpenOracle token holder balance'),
					holderToken1: requiredBigint(rawHolderToken1, 'OpenOracle collateral holder balance'),
					tokenDecimals: requiredBigint(rawTokenDecimals, 'Position token decimals'),
				},
			}
		}),
		config.rpcQuorum,
	)
}
