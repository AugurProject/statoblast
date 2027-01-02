import { concatHex, type Hex } from '@zoltar/bot-shared/ethereum'
import { getOpenOracleGameTuple, type OpenOracleStatePreimage } from '@zoltar/open-oracle-shared/openOracle/openOracle'

const gameFieldBytes = [16, 16, 20, 6, 6, 20, 6, 6, 16, 20, 12, 20, 3, 3, 3, 2, 20, 4, 3, 1]

/** The packed bytes OpenOracle emits with `ReportSubmitted` and `ReportDisputed`. */
export function packedStatePreimage({ game, helper }: OpenOracleStatePreimage): Hex {
	const field = (value: bigint | string, width: number): Hex => {
		const digits = BigInt(value).toString(16)
		return `0x${digits.padStart(width * 2, '0')}`
	}
	return concatHex([...getOpenOracleGameTuple(game).map((value, index) => field(value, gameFieldBytes[index] ?? 0)), field(helper.creator, 20), field(helper.blockTimestamp, 6), field(helper.blockNumber, 6)])
}
