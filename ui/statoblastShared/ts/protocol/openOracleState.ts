import { reportMissingStoredState, reportStateMismatch } from '../copy/protocolErrors.js'
import { hasOpenOracleFlag, hashOpenOracleStatePreimage, OPEN_ORACLE_FLAG_STORE_ALL, OPEN_ORACLE_FLAG_TIME_TYPE, OPEN_ORACLE_FLAG_TRACK_DISPUTES, type OpenOracleStatePreimage } from '@zoltar/open-oracle-shared/openOracle/openOracle'
import { zeroHash, type Address } from '@zoltar/core-shared/evm/ethereum'
import type { ReadClient } from '@zoltar/ui-core-shared/types/contracts.js'
import { statoblast_openOracle_OpenOracle_OpenOracle } from '../contractArtifact.js'
import * as openOracleCopy from '../copy/openOracle.js'

const abi = statoblast_openOracle_OpenOracle_OpenOracle.abi

export async function loadOpenOracleStoredState(client: Pick<ReadClient, 'readContract'>, address: Address, reportId: bigint) {
	const [stored, helper, stateHash] = await Promise.all([client.readContract({ abi, address, functionName: 'storedGame', args: [reportId] }), client.readContract({ abi, address, functionName: 'storedHelper', args: [reportId] }), client.readContract({ abi, address, functionName: 'oracleGame', args: [reportId] })])
	if (stateHash === zeroHash) throw new Error(openOracleCopy.formatReportMissing(reportId.toString()))
	const [currentAmount1, currentAmount2, currentReporter, reportTimestamp, settlementTimestamp, token1, lastReportOppoTime, settlementTime, escalationHalt, protocolFeeRecipient, settlerRewardAttoEth, token2, numReports, disputeDelay, feePercentage, multiplier, callbackContract, callbackGasLimit, protocolFee, flags] =
		stored
	const [creator, blockTimestamp, blockNumber] = helper
	const latest = {
		game: {
			currentAmount1,
			currentAmount2,
			currentReporter,
			reportTimestamp: BigInt(reportTimestamp),
			settlementTimestamp: BigInt(settlementTimestamp),
			token1,
			lastReportOppoTime: BigInt(lastReportOppoTime),
			settlementTime: BigInt(settlementTime),
			escalationHalt,
			protocolFeeRecipient,
			settlerRewardAttoEth,
			token2,
			numReports: BigInt(numReports),
			disputeDelay: BigInt(disputeDelay),
			feePercentage: BigInt(feePercentage),
			multiplier: BigInt(multiplier),
			callbackContract,
			callbackGasLimit: BigInt(callbackGasLimit),
			protocolFee: BigInt(protocolFee),
			flags: BigInt(flags),
		},
		helper: { creator, blockTimestamp: BigInt(blockTimestamp), blockNumber: BigInt(blockNumber), reportId },
	} satisfies OpenOracleStatePreimage
	if (!hasOpenOracleFlag(latest.game, OPEN_ORACLE_FLAG_STORE_ALL)) {
		const error = new Error(reportMissingStoredState(reportId))
		error.name = 'OpenOracleStateUnavailableError'
		throw error
	}
	if (hashOpenOracleStatePreimage(latest).toLowerCase() !== stateHash.toLowerCase()) throw new Error(reportStateMismatch(reportId))
	const settled = latest.game.settlementTimestamp !== 0n
	if (!hasOpenOracleFlag(latest.game, OPEN_ORACLE_FLAG_TRACK_DISPUTES)) {
		// Without tracking, OpenOracle keeps neither the first report nor a count. A dispute restarts the report's clock, so only
		// one in the report's own block stays invisible here.
		const createdAt = hasOpenOracleFlag(latest.game, OPEN_ORACLE_FLAG_TIME_TYPE) ? latest.helper.blockTimestamp : latest.helper.blockNumber
		return { latest, stateHash, disputed: latest.game.reportTimestamp !== createdAt, initialAmount1: undefined, initialReporter: undefined, reportCount: undefined, settled }
	}
	const [initialAmount1] = await client.readContract({ abi, address, functionName: 'disputeHistory', args: [reportId, 0n] })
	const disputed = latest.game.numReports > 1n
	return { latest, stateHash, disputed, initialAmount1, initialReporter: disputed ? undefined : currentReporter, reportCount: latest.game.numReports, settled }
}

export function isOpenOracleStateUnavailable(error: unknown): error is Error {
	return error instanceof Error && error.name === 'OpenOracleStateUnavailableError'
}
