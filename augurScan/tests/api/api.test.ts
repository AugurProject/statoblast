import { afterAll, expect, test } from 'bun:test'
import { SQL } from 'bun'
import { directObservationTotal, hasCursorSnapshot } from '../../src/api/shared.ts'
import { handleApi } from '../../src/api.ts'
import { decodeOpaqueCursor, encodeOpaqueCursor } from '../../src/cursor-codec.ts'

// Nothing listens here, so a request that reaches the database fails with a 500 instead of a 400.
const database = new SQL('postgres://user:unused@127.0.0.1:1/unused', { connectionTimeout: 1 })

afterAll(async () => await database.close())

const expectBadRequest = async (path: string, error: string) => {
	const response = await handleApi(new Request(`http://localhost/api/v1/${path}`), database)
	expect({ path, status: response?.status, body: await response?.json() }).toEqual({ path, status: 400, body: { error } })
}

test('round-trips Unicode opaque cursors with unpadded base64url encoding', () => {
	const value = [1, 'timeline', { query: '🔮 prévision' }]
	const cursor = encodeOpaqueCursor(value)
	expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/)
	expect(cursor).not.toContain('=')
	expect(decodeOpaqueCursor(cursor)).toEqual(value)
})

test('validates the snapshot segment shared by every pagination cursor', () => {
	const snapshot = ['120', `0x${'ab'.repeat(32)}`, '7', 'abi', 'application', 'projection']
	expect(hasCursorSnapshot([1, 5, ...snapshot, 'row'], 2)).toBe(true)
	expect(hasCursorSnapshot([1, 5, ...snapshot], 1)).toBe(false)
	expect(hasCursorSnapshot(['-1', ...snapshot.slice(1)], 0)).toBe(false)
	expect(hasCursorSnapshot(['120', `0x${'AB'.repeat(32)}`, ...snapshot.slice(2)], 0)).toBe(false)
	expect(hasCursorSnapshot([...snapshot.slice(0, 5), 6], 0)).toBe(false)
})

test('returns request validation failures as 400 responses', async () => {
	await expectBadRequest('logs?limit=invalid', 'limit must be a non-negative integer')
})

test('rejects malformed address filters before querying', async () => {
	for (const address of ['0x1234', `0x${'g'.repeat(40)}`, `0x${'1'.repeat(41)}`]) {
		for (const path of [`logs?address=${address}`, `richlist?chainId=1&address=${address}`, `address-identity?chainId=1&address=${address}`, `address-interactions?chainId=1&address=${address}`]) await expectBadRequest(path, 'address must be a complete 20-byte EVM address')
	}
	await expectBadRequest('richlist?address=0x1111111111111111111111111111111111111111', 'chainId is required when filtering by address')
})

test('validates search and internal evidence identifiers before querying', async () => {
	for (const [path, error] of [
		['search?q=', 'q must contain 1 to 128 characters'],
		['search?chainId=1&q=', 'q must contain 1 to 128 characters'],
		[`search?chainId=1&q=${'x'.repeat(129)}`, 'q must contain 1 to 128 characters'],
		['transactions/1/0x123', 'Invalid transaction identifier'],
		['blocks/1/not-a-block', 'Invalid block identifier'],
		['state/catalog?chainId=1&selectedType=questions&selectedIdentity=abc', 'selectedIdentity must be a question ID'],
		['state/catalog?chainId=1&selectedType=pools&selectedIdentity=0x123', 'selectedIdentity must be a pool address'],
	] as const)
		await expectBadRequest(path, error)
})

test('requires a network for the contract registry', async () => {
	await expectBadRequest('contracts', 'chainId is required')
})

test('requires a network for chain-scoped event history', async () => {
	for (const path of ['logs', 'reorgs', 'actions']) await expectBadRequest(path, 'chainId is required')
})

test('rejects unsupported decoded filters before querying', async () => {
	await expectBadRequest('logs?decoded=maybe', 'decoded must be true or false')
})

test('rejects unsupported canonical-history filters before querying', async () => {
	for (const path of ['logs?canonical=maybe', 'state/timeline?chainId=1&canonical=maybe', 'export?chainId=1&dataset=logs&canonical=maybe']) await expectBadRequest(path, 'canonical must be canonical, orphaned, or all')
})

test('rejects negative and overlong log identifiers before querying', async () => {
	const hash = `0x${'1'.repeat(64)}`
	for (const identifier of [`-1/${hash}/${hash}/0`, `/${hash}/${hash}/0`, `1/${hash}/${hash}/-1`, `1/${hash}/${hash}/`, `1/${hash}/${hash}/0/extra`]) await expectBadRequest(`logs/${identifier}`, 'Invalid log identifier')
})

test('rejects overlong state and contract identifiers before querying', async () => {
	const address = `0x${'1'.repeat(40)}`
	for (const [path, error] of [
		[`state/pools/1/${address}/extra`, 'Invalid state identifier'],
		['state/universes/1/0/extra', 'Invalid state identifier'],
		['state/questions/1/0/extra', 'Invalid state identifier'],
		[`contracts/1/${address}/extra`, 'Invalid contract identifier'],
	] as const)
		await expectBadRequest(path, error)
	// Vault state and vault risk are no longer resources: no current contract event describes a vault's accounting.
	const vaultHistory = await handleApi(new Request(`http://localhost/api/v1/state/vaults/1/${address}/${address}`), database)
	expect(vaultHistory?.status).toBe(404)
	await expectBadRequest(`state/risk/vaults/1/${address}/${address}`, 'Invalid risk entity identifier')
})

test('rejects non-decimal contract chain identifiers before querying', async () => {
	const address = `0x${'1'.repeat(40)}`
	for (const chain of ['1e2', '0x10']) await expectBadRequest(`contracts/${chain}/${address}`, 'Invalid contract identifier')
})

test('rejects non-decimal integer query parameters before querying', async () => {
	for (const [path, error] of [
		['reorgs?chainId=1&limit=-1', 'limit must be a non-negative integer'],
		['logs?chainId=1e2', 'chainId must be a non-negative integer'],
		['operations?chainId=1e2', 'chainId must be a non-negative integer'],
		['state/reports?chainId=0x10', 'chainId must be a non-negative integer'],
		['logs?limit=0x10', 'limit must be a non-negative integer'],
		['state/catalog?chainId=0x10', 'chainId must be a non-negative integer'],
		['state/catalog?limit=-1', 'limit must be a non-negative integer'],
		['state/catalog?offset=-1', 'offset must be a non-negative integer'],
		[`state/catalog?q=${'x'.repeat(129)}`, 'q must not exceed 128 characters'],
		['state/universes/1/0?limit=unbounded', 'limit must be a non-negative integer'],
		['state/universes/1/0?fromBlock=-1', 'fromBlock must be a non-negative PostgreSQL bigint'],
		['state/universes/1/0?toBlock=9223372036854775808', 'toBlock must be a non-negative PostgreSQL bigint'],
		['state/universes/1/0?fromBlock=2&toBlock=1', 'fromBlock must not exceed toBlock'],
		['export?chainId=1&dataset=unknown', 'dataset must be logs, timeline, or reorgs'],
		['export?chainId=1&fromBlock=2&toBlock=1', 'fromBlock must not exceed toBlock'],
		['export?chainId=1&offset=9223372036854775808', 'offset pagination is unavailable for exports; follow x-augurscan-next-cursor'],
		['reorgs?chainId=1&offset=100001', 'offset requires a snapshot-bound cursor'],
		['actions?chainId=1e2', 'chainId must be a non-negative integer'],
		['address-transactions?chainId=1e2&address=0x1111111111111111111111111111111111111111', 'chainId must be a non-negative integer'],
		['address-interactions?chainId=1e2&address=0x1111111111111111111111111111111111111111', 'chainId must be a non-negative integer'],
		['richlist?offset=-1', 'offset must be a non-negative integer'],
		['richlist?offset=100001', 'offset must not exceed 100000'],
		['richlist?chainId=0x10', 'chainId must be a non-negative integer'],
		['state/universes/1/0?offset=1000001', 'offset requires a snapshot-bound cursor'],
	] as const)
		await expectBadRequest(path, error)
})

test('rejects raw offsets for every snapshot-bound offset cursor before querying', async () => {
	const address = `0x${'1'.repeat(40)}`
	for (const path of ['logs?chainId=1&offset=1', 'reorgs?chainId=1&offset=1', 'actions?chainId=1&offset=1', 'state/trading?chainId=1&offset=1', 'state/integrity?chainId=1&offset=1', 'state/direct-observations?chainId=1&offset=1', `state/risk/pools/1/${address}?offset=1`, `state/pools/1/${address}?offset=1`])
		await expectBadRequest(path, 'offset requires a snapshot-bound cursor')
})

test('keeps direct observation totals inside the safe snapshot pagination range', () => {
	expect(directObservationTotal(String(Number.MAX_SAFE_INTEGER))).toBe(Number.MAX_SAFE_INTEGER)
	expect(() => directObservationTotal(String(BigInt(Number.MAX_SAFE_INTEGER) + 1n))).toThrow('direct observation result set exceeds the safe pagination range; narrow kind, address, or canonical filters')
})

test('accepts snapshot-bound export cursors and rejects legacy offsets', async () => {
	const snapshotHash = `0x${'1'.repeat(64)}`
	const blockHash = `0x${'2'.repeat(64)}`
	const transactionHash = `0x${'3'.repeat(64)}`
	const cursor = btoa(JSON.stringify([1, 'logs', 1, 'canonical', '0', '1000', '100', snapshotHash, '9', '500', 'abi-hash', 'application-hash', 'projection-hash', ['42', '3', '7', blockHash, transactionHash]]))
	await expectBadRequest('export?chainId=1&offset=1', 'offset pagination is unavailable for exports; follow x-augurscan-next-cursor')
	await expectBadRequest(`export?chainId=1&cursor=${encodeURIComponent(btoa(JSON.stringify([1, 'logs'])))}`, 'export cursor is invalid')
	const url = new URL('http://localhost/api/v1/export?chainId=1&dataset=logs&fromBlock=0&toBlock=1000')
	url.searchParams.set('cursor', cursor)
	const cursorResponse = await handleApi(new Request(url), database)
	expect(cursorResponse?.status).toBe(500)
})

test('rejects export cursor indexes outside PostgreSQL integer bounds before querying', async () => {
	const snapshotHash = `0x${'1'.repeat(64)}`
	const blockHash = `0x${'2'.repeat(64)}`
	const transactionHash = `0x${'3'.repeat(64)}`
	const cursorFor = (dataset: 'logs' | 'timeline', lastKey: readonly string[]) => btoa(JSON.stringify([1, dataset, 1, 'canonical', '0', '1000', '100', snapshotHash, '9', '500', 'abi-hash', 'application-hash', 'projection-hash', lastKey]))
	const cursors = [cursorFor('logs', ['42', '2147483648', '7', blockHash, transactionHash]), cursorFor('logs', ['42', '3', '2147483648', blockHash, transactionHash]), cursorFor('timeline', ['42', blockHash, transactionHash, '2147483648', 'report', '7'])]
	for (const [index, cursor] of cursors.entries()) {
		const dataset = index === 2 ? 'timeline' : 'logs'
		await expectBadRequest(`export?chainId=1&dataset=${dataset}&fromBlock=0&toBlock=1000&cursor=${encodeURIComponent(cursor)}`, 'export cursor is invalid')
	}
})

test('validates operations catalogs and timeline identities before querying', async () => {
	for (const path of ['operations', 'state/reports', 'state/escalations', 'state/auctions', 'state/risk', 'state/forks', 'state/trading', 'state/direct-observations', 'state/timeline', 'state/address-security-pool']) await expectBadRequest(path, 'chainId is required')
	for (const [path, error] of [
		['state/timeline?chainId=1&q=!!!', 'q must contain 3 consecutive letters or digits, or include an entity, event, or address filter'],
		['state/timeline?chainId=1&q=a!b!c', 'q must contain 3 consecutive letters or digits, or include an entity, event, or address filter'],
		['state/timeline?chainId=1&q=%25_%25', 'q must contain 3 consecutive letters or digits, or include an entity, event, or address filter'],
		['state/timeline?chainId=1&entityType=INVALID', 'entityType must be a lowercase semantic entity type'],
		['state/timeline?chainId=1&event=not-an-event', 'event must be a complete semantic event name'],
		['state/timeline?chainId=1&fromBlock=2&toBlock=1', 'fromBlock must not exceed toBlock'],
		[`state/timeline?chainId=1&q=${'a'.repeat(129)}`, 'q must not exceed 128 characters'],
	] as const)
		await expectBadRequest(path, error)
	for (const path of ['state/timeline/not-a-chain/report/id', 'state/timeline/1/INVALID/id', 'state/timeline/1/report']) await expectBadRequest(path, 'Invalid timeline identifier')
	for (const [path, error] of [
		['state/reports/1/0x1234/7', 'Invalid report identifier'],
		['state/reports/1/0x1111111111111111111111111111111111111111/not-decimal', 'Invalid report identifier'],
		['state/escalations/1/0x1234', 'Invalid escalation identifier'],
		['state/auctions/1/0x1234', 'Invalid auction identifier'],
		['state/trading/1/0x1234', 'Invalid AMM identifier'],
		['state/risk/pools/1/0x1234', 'Invalid risk entity identifier'],
		['state/risk/vaults/1/0x1111111111111111111111111111111111111111/0x1234', 'Invalid risk entity identifier'],
		['state/forks/1/', 'Invalid fork identifier'],
	] as const)
		await expectBadRequest(path, error)
})

test('validates trading activity cursors before querying', async () => {
	const market = `0x${'1'.repeat(40)}`
	const otherMarket = `0x${'2'.repeat(40)}`
	const snapshot = ['9', `0x${'3'.repeat(64)}`, '0', 'abi', 'application', 'projection'] as const
	const cursorFor = (domain: string, identity: string) => btoa(JSON.stringify([1, domain, identity, ...snapshot, '9', `0x${'4'.repeat(64)}`, 2]))
	await expectBadRequest(`state/trading/1/${market}?activityCursor=not-a-cursor`, 'cursor is invalid')
	for (const cursor of [cursorFor('trading-activity', otherMarket), cursorFor('trading', market)]) await expectBadRequest(`state/trading/1/${market}?activityCursor=${encodeURIComponent(cursor)}`, 'cursor does not match the requested entity')
})

test('requires a complete network and address for account transactions', async () => {
	for (const [path, error] of [
		['address-transactions?address=0x1111111111111111111111111111111111111111', 'chainId is required'],
		['address-transactions?chainId=1', 'address is required'],
		['address-transactions?chainId=1&address=0x1234', 'address must be a complete 20-byte EVM address'],
		['address-identity?address=0x1111111111111111111111111111111111111111', 'chainId is required'],
		['address-identity?chainId=1', 'address is required'],
		['address-interactions?address=0x1111111111111111111111111111111111111111', 'chainId is required'],
		['address-interactions?chainId=1', 'address is required'],
	] as const)
		await expectBadRequest(path, error)
	for (const cursor of ['not-base64', btoa(JSON.stringify([1, 2, 3])), btoa(JSON.stringify(['3', 2, '4', 1]))]) await expectBadRequest(`address-transactions?chainId=1&address=0x1111111111111111111111111111111111111111&cursor=${encodeURIComponent(cursor)}`, 'cursor is invalid')
	const cursor = btoa(JSON.stringify([1, 'sent', 1, '0x1111111111111111111111111111111111111111', '3', `0x${'a'.repeat(64)}`, '0', 'abi', 'application', 'projection', 2, '2', 1]))
	for (const request of [`chainId=2&address=0x1111111111111111111111111111111111111111&cursor=${encodeURIComponent(cursor)}`, `chainId=1&address=0x2222222222222222222222222222222222222222&cursor=${encodeURIComponent(cursor)}`])
		await expectBadRequest(`address-transactions?${request}`, 'cursor does not match the requested account')
})

test('rejects unsupported rich-list ordering before querying', async () => {
	await expectBadRequest('richlist?sort=private-key', 'sort must be eth, weth, rep, or transactions')
})

test('rejects empty state chain identifiers before querying', async () => {
	const address = `0x${'1'.repeat(40)}`
	await expectBadRequest(`state/pools//${address}`, 'Invalid state identifier')
})

test('rejects malformed cursor timestamps and numeric positions before querying', async () => {
	const blockHash = `0x${'1'.repeat(64)}`
	for (const cursor of [
		['not-a-timestamp', 1, 2, 3, 4, blockHash],
		['0000-01-01T00:00:00.000Z', 1, 2, 3, 4, blockHash],
		['2026-02-30T00:00:00.000Z', 1, 2, 3, 4, blockHash],
		['2026-01-01T00:00:00.000Z', 1.5, 2, 3, 4, blockHash],
		['2026-01-01T00:00:00.000Z', 1, -2, 3, 4, blockHash],
		['2026-01-01T00:00:00.000Z', 1, Number.MAX_SAFE_INTEGER + 1, 3, 4, blockHash],
		['2026-01-01T00:00:00.000Z', 1, 2, 2_147_483_648, 4, blockHash],
		['2026-01-01T00:00:00.000Z', 1, 2, 3, 2_147_483_648, blockHash],
		['2026-01-01T00:00:00.000Z', 1, 2, 3, 4, 'not-a-hash'],
	]) {
		const encoded = encodeURIComponent(btoa(JSON.stringify(cursor)))
		await expectBadRequest(`logs?chainId=1&cursor=${encoded}`, 'cursor is invalid')
	}
})

test('returns opaque 500 responses for database failures', async () => {
	const sensitivePassword = 'never-return-this-database-password'
	const protectedDatabase = new SQL(`postgres://user:${sensitivePassword}@127.0.0.1:1/unused`, { connectionTimeout: 1 })
	const response = await handleApi(new Request('http://localhost/api/v1/networks'), protectedDatabase)
	const body = JSON.stringify(await response?.json())
	expect(response?.status).toBe(500)
	expect(body).toBe('{"error":"Internal server error"}')
	expect(body).not.toContain(sensitivePassword)
	await protectedDatabase.close()
})

test('returns 400 for malformed percent encoding in entity paths', async () => {
	for (const path of ['state/forks/1/%', 'state/timeline/1/universe/%E0%A4%A']) await expectBadRequest(path, 'Invalid URI encoding')
})
