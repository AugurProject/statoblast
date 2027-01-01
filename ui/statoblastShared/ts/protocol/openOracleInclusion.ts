import { decodeFunctionData, encodeFunctionData, type Block, type Hex } from '@zoltar/core-shared/evm/ethereum'
import { formatTimestamp } from '@zoltar/ui-core-shared/lib/formatters.js'
import { hasTimestampAndNumber } from '@zoltar/ui-zoltar-shared/protocol/helpers.js'
import { statoblast_openOracle_OpenOracle_OpenOracle } from '../contractArtifact.js'
import { changedSinceReview } from '../copy/app.js'
import { includeBy, lastValidBlock, missingReviewBlock } from '../copy/openOracle.js'

// Match the trading default and the corresponding number of 12-second Ethereum slots.
const VALIDITY_SECONDS = 20n * 60n
const VALIDITY_BLOCKS = VALIDITY_SECONDS / 12n

type ReviewBlock = Pick<Block, 'number' | 'timestamp'>
type DisputeWindow = { timeType: boolean; settlement: bigint }

function inclusionTiming(block: ReviewBlock, window?: DisputeWindow) {
	if (!hasTimestampAndNumber(block) || block.timestamp <= 0n) throw new Error(missingReviewBlock)
	let blockTimestampBound = VALIDITY_SECONDS
	let blockNumberBound = VALIDITY_BLOCKS
	// TimingBoundaries is inclusive, but disputes must land strictly before settlement.
	if (window !== undefined) {
		const remaining = window.settlement - (window.timeType ? block.timestamp : block.number) - 1n
		if (remaining <= 0n) throw new Error(changedSinceReview)
		if (window.timeType && remaining < blockTimestampBound) blockTimestampBound = remaining
		if (!window.timeType && remaining < blockNumberBound) blockNumberBound = remaining
	}
	return { blockNumber: block.number, blockNumberBound, blockTimestamp: block.timestamp, blockTimestampBound }
}

export function createOpenOracleInclusionReview(functionName: 'report' | 'dispute', args: readonly unknown[], readBlock: () => Promise<ReviewBlock>, window?: DisputeWindow) {
	const abi = statoblast_openOracle_OpenOracle_OpenOracle.abi
	let reviewed: ReturnType<typeof inclusionTiming> | undefined
	const prepare = (block: ReviewBlock) => {
		reviewed = inclusionTiming(block, window)
		return { abi, functionName, args: [...args, reviewed] }
	}
	const timing = () => {
		if (reviewed === undefined) throw new Error(missingReviewBlock)
		return reviewed
	}
	return {
		prepare,
		plan: {
			requireReview: true,
			readReviewRows: () => {
				const { blockNumber, blockNumberBound, blockTimestamp, blockTimestampBound } = timing()
				return [
					{ label: includeBy, value: formatTimestamp(blockTimestamp + blockTimestampBound) },
					{ label: lastValidBlock, value: (blockNumber + blockNumberBound).toString() },
				]
			},
			refreshReviewData: async () => encodeFunctionData(prepare(await readBlock())),
			readReviewArgs: (data: Hex) => decodeFunctionData({ abi, data }).args,
			validateBeforeSubmit: async () => {
				const block = await readBlock()
				const { blockNumber, blockNumberBound, blockTimestamp, blockTimestampBound } = timing()
				// The reviewed limits include the last valid block. Once mined, it is too late to submit.
				if (!hasTimestampAndNumber(block) || block.timestamp <= 0n || block.timestamp >= blockTimestamp + blockTimestampBound || block.number >= blockNumber + blockNumberBound) throw new Error(changedSinceReview)
			},
		},
	}
}
