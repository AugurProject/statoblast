import { getShareId } from '@zoltar/statoblast-shared/statoblast/shareToken'
import type { SQL } from 'bun'

// Share IDs only depend on a universe and outcome. This dictionary survives reorgs.
// Historical queries still take all balances and market membership from canonical rows.
export async function registerShareIds(transaction: SQL, universe: string) {
	const id = BigInt(universe)
	await transaction`
		INSERT INTO share_token_ids (universe_id, outcome, token_id) VALUES
			(${universe}, 0, ${getShareId(id, 0).toString()}),
			(${universe}, 1, ${getShareId(id, 1).toString()}),
			(${universe}, 2, ${getShareId(id, 2).toString()})
		ON CONFLICT (universe_id, outcome) DO NOTHING
	`
}
