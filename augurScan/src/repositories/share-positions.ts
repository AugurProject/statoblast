import type { SQL } from 'bun'

// Migration mints emit TransferSingle. Counting Migrate as another credit would
// double count the child balance; the source remains held but becomes locked.
export const sharePositions = async (sql: SQL, chainId: number, snapshotBlock: string, filter: { address?: string; market?: string }) => {
	const rows = await sql`
		WITH transfers AS (
			SELECT log.emitter_address AS token, lower(log.arguments->>'from') AS sender, lower(log.arguments->>'to') AS receiver,
				item.id::numeric AS id, item.amount::numeric AS amount
			FROM logs log
			JOIN blocks block ON block.chain_id = log.chain_id AND block.hash = log.block_hash AND block.canonical
			JOIN contracts contract ON contract.chain_id = log.chain_id AND contract.address = log.emitter_address AND contract.canonical AND contract.kind = 'shareToken'
			CROSS JOIN LATERAL (
				SELECT log.arguments->>'id' AS id, log.arguments->>'value' AS amount WHERE log.event_name = 'TransferSingle'
				UNION ALL
				SELECT ids.value #>> '{}', amounts.value #>> '{}'
				FROM jsonb_array_elements(CASE WHEN log.event_name = 'TransferBatch' THEN log.arguments->'ids' ELSE '[]'::jsonb END) WITH ORDINALITY ids(value, n)
				JOIN jsonb_array_elements(CASE WHEN log.event_name = 'TransferBatch' THEN log.arguments->'values' ELSE '[]'::jsonb END) WITH ORDINALITY amounts(value, n) USING (n)
			) item
			WHERE log.chain_id = ${chainId} AND log.canonical AND log.block_number <= ${snapshotBlock}
				AND log.event_name IN ('TransferSingle', 'TransferBatch')
				AND (${filter.address ?? null}::text IS NULL OR lower(log.arguments->>'from') = ${filter.address ?? null} OR lower(log.arguments->>'to') = ${filter.address ?? null})
				AND (${filter.market ?? null}::text IS NULL OR EXISTS (SELECT 1 FROM amm_markets selected
					WHERE selected.chain_id = ${chainId} AND selected.canonical AND selected.block_number <= ${snapshotBlock}
						AND selected.pair_address = ${filter.market ?? null} AND selected.share_token_address = log.emitter_address))
		), deltas AS (
			SELECT token, receiver AS address, id, amount FROM transfers
			UNION ALL SELECT token, sender AS address, id, -amount FROM transfers
		), balances AS (
			SELECT token, address, universe_id, outcome, sum(amount) AS balance
			FROM deltas JOIN share_token_ids ON token_id = id WHERE address <> '0x0000000000000000000000000000000000000000'
				AND (${filter.address ?? null}::text IS NULL OR address = ${filter.address ?? null})
			GROUP BY token, address, universe_id, outcome HAVING sum(amount) <> 0
		), positions AS (
			SELECT token, address, universe_id,
				COALESCE(sum(balance) FILTER (WHERE outcome = 0), 0) AS invalid,
				COALESCE(sum(balance) FILTER (WHERE outcome = 1), 0) AS yes,
				COALESCE(sum(balance) FILTER (WHERE outcome = 2), 0) AS no
			FROM balances GROUP BY token, address, universe_id
		)
		SELECT token, address, universe_id::text, invalid::text AS invalid_atto_shares, yes::text AS yes_atto_shares, no::text AS no_atto_shares,
			least(invalid, yes, no)::text AS complete_sets_atto_shares,
			-- Outcome shares use the collateral token's precision; a pool on this share token and universe samples it.
			(SELECT state.read_result->'collateral' FROM pools pool
				JOIN entity_state_snapshots state ON state.chain_id = pool.chain_id AND state.entity_type = 'pool' AND state.entity_identity = pool.pool_address
				WHERE pool.chain_id = ${chainId} AND pool.canonical AND pool.block_number <= ${snapshotBlock}
					AND pool.share_token_address = positions.token AND pool.universe_id = positions.universe_id
					AND state.canonical AND state.read_status = 'success' AND state.block_number <= ${snapshotBlock} AND state.read_result->'collateral' IS NOT NULL
				ORDER BY state.block_number DESC, state.observed_at DESC LIMIT 1) AS collateral,
			EXISTS (SELECT 1 FROM logs migration WHERE migration.chain_id = ${chainId} AND migration.canonical
				AND migration.block_number <= ${snapshotBlock} AND migration.emitter_address = positions.token
				AND migration.event_name = 'Migrate' AND lower(migration.arguments->>'migrator') = positions.address
				AND (migration.arguments->>'fromId')::numeric IN (SELECT token_id FROM share_token_ids WHERE universe_id = positions.universe_id)) AS migration_locked
		FROM positions WHERE ${filter.market ?? null}::text IS NULL OR EXISTS (
			SELECT 1 FROM amm_markets market WHERE market.chain_id = ${chainId} AND market.canonical AND market.block_number <= ${snapshotBlock}
				AND market.pair_address = ${filter.market ?? null} AND market.share_token_address = positions.token AND market.universe_id = positions.universe_id
		)
		ORDER BY token, universe_id, address LIMIT 251
	`
	return {
		items: rows.slice(0, 250),
		truncated: rows.length > 250,
		basis: 'Canonical indexed ERC-1155 transfers; incomplete deployment history can yield partial balances. Migrated source shares are locked; complete-set inventory is not a redemption quote.',
	}
}

// A deposit's id packs its game address, outcome and index: address * 2^96 + outcome * 2^88 + index.
// Claims and settlements name deposits by this id, so the decimal form joins consumption to its deposit.
export const escalationPositions = async (sql: SQL, chainId: number, snapshotBlock: string, address: string, limit = 251, offset = 0) =>
	await sql`
		SELECT count(*) OVER ()::integer AS total, deposit.game_address, deposit.event_data->>'outcome' AS outcome,
			deposit.event_data->>'depositIndex' AS deposit_index, trunc(id.deposit_id)::text AS deposit_id, deposit.event_data->>'amountAttoRep' AS principal_atto_rep,
			CASE consumed.event_name WHEN 'ClaimDeposit' THEN '0' WHEN 'LosingDepositSettled' THEN '1' END AS consumption_reason, consumed.block_number::text AS consumed_block,
			snapshot.read_result->>'finalQuestionResolution' AS final_resolution,
			snapshot.block_number::text AS resolution_block,
			CASE WHEN settlement.event_data->>'outcome' IS DISTINCT FROM deposit.event_data->>'outcome' THEN settlement.block_number::text END AS retired_block
		FROM escalation_game_events deposit
		CROSS JOIN LATERAL (SELECT (SELECT sum(('x' || substr(lower(deposit.game_address), 3 + 8 * part, 8))::bit(32)::bigint::numeric * 2::numeric ^ (32 * (4 - part))) FROM generate_series(0, 4) part) * 2::numeric ^ 96
			+ (deposit.event_data->>'outcome')::numeric * 2::numeric ^ 88 + (deposit.event_data->>'depositIndex')::numeric AS deposit_id) id
		-- A game consumes its own deposit through a winning claim or, in a fork continuation, a losing settlement.
		LEFT JOIN LATERAL (SELECT event_name, block_number FROM escalation_game_events event
			WHERE event.chain_id = deposit.chain_id AND event.canonical AND event.game_address = deposit.game_address
				AND event.block_number <= ${snapshotBlock} AND event.event_name IN ('ClaimDeposit', 'LosingDepositSettled')
				AND (event.event_data->>'depositId')::numeric = id.deposit_id
			ORDER BY event.block_number DESC, event.log_index DESC LIMIT 1) consumed ON true
		-- Ordinary settlement retires every losing outcome at once, without a per-deposit consumption event.
		LEFT JOIN LATERAL (SELECT event_data, block_number FROM escalation_game_events event
			WHERE event.chain_id = deposit.chain_id AND event.canonical AND event.game_address = deposit.game_address
				AND event.block_number <= ${snapshotBlock} AND event.event_name = 'OrdinarySettlementInitialized'
			ORDER BY event.block_number, event.log_index LIMIT 1) settlement ON true
		LEFT JOIN LATERAL (SELECT state.* FROM entity_state_snapshots state
			WHERE state.chain_id = deposit.chain_id AND state.canonical AND state.entity_type = 'escalation'
				AND state.entity_identity = deposit.game_address AND state.block_number <= ${snapshotBlock}
			ORDER BY state.block_number DESC, state.observed_at DESC LIMIT 1) snapshot ON true
		WHERE deposit.chain_id = ${chainId} AND deposit.canonical AND deposit.block_number <= ${snapshotBlock}
			AND deposit.event_name = 'DepositOnOutcome' AND lower(deposit.event_data->>'depositor') = ${address}
		ORDER BY deposit.game_address, deposit.block_number DESC, deposit.log_index DESC LIMIT ${limit} OFFSET ${offset}
	`

export const escalationPayouts = async (sql: SQL, chainId: number, snapshotBlock: string, address: string) => {
	const rows = await sql`
  WITH latest AS (
   SELECT DISTINCT ON (entity_identity) entity_identity, block_number, block_hash, read_result
   FROM entity_state_snapshots WHERE chain_id = ${chainId} AND canonical AND entity_type = 'escalation' AND block_number <= ${snapshotBlock}
   ORDER BY entity_identity, block_number DESC, observed_at DESC
  ), positions AS (
   SELECT latest.entity_identity AS game_address, latest.block_number::text AS snapshot_block, latest.block_hash AS snapshot_block_hash, position
   FROM latest CROSS JOIN LATERAL jsonb_array_elements(COALESCE(read_result->'claimEvidence'->'positions', '[]'::jsonb)) position
   WHERE lower(position->>'depositor') = ${address} AND read_result->'claimEvidence'->>'status' = 'available'
   ORDER BY latest.entity_identity, position->>'outcome', position->>'deposit_index' LIMIT 251
  )
  SELECT COALESCE((SELECT jsonb_agg(to_jsonb(positions)) FROM positions), '[]'::jsonb) AS items,
   count(*) FILTER (WHERE read_result->'claimEvidence'->>'status' IS DISTINCT FROM 'available')::text AS unavailable_games,
   count(*) FILTER (WHERE read_result->'claimEvidence'->>'truncated' = 'true')::text AS truncated_games,
   count(*)::text AS sampled_games FROM latest
 `
	const row = rows[0]
	const items: Record<string, unknown>[] = row?.['items'] ?? []
	return { items: items.slice(0, 250), truncated: items.length > 250, unavailable_games: String(row?.['unavailable_games'] ?? '0'), truncated_games: String(row?.['truncated_games'] ?? '0'), sampled_games: String(row?.['sampled_games'] ?? '0') }
}
