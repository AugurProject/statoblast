import { expect, test } from 'bun:test'
import { createPublicClient } from '../src/ethereum.ts'
import { createRpcEndpointPool } from '../src/ethereum/rpc-resilience.ts'
import { publicOperatorFailure, publicPollFailure } from '../src/dashboard/public-failures.ts'

/** Each run makes at least one redaction pattern rescan the rest of the text from every position. */
const REPETITIVE_RUNS = ['=', 'a', 'a-', 'file=', "'/", '=a', ' a=b/']

function elapsedMilliseconds(work: () => void) {
	const startedAt = performance.now()
	work()
	return performance.now() - startedAt
}

for (const run of REPETITIVE_RUNS)
	test(`cleans a long error made of ${JSON.stringify(run)} without blocking the process`, () => {
		const error = `rpc rate limited ${run.repeat(40_000 / run.length)}`
		let poll = ''
		let operator = ''
		// The unbounded patterns needed seconds for this length, the bounded ones a few milliseconds.
		expect(
			elapsedMilliseconds(() => {
				poll = publicPollFailure(error)
				operator = publicOperatorFailure(error)
			}),
		).toBeLessThan(250)
		expect(poll).toContain('rpc rate limited')
		expect(operator).toContain('rpc rate limited')
	})

test('cleans a repeated failure only once', () => {
	// Every entry fits the limit, so this is the slowest text a full log can hold.
	const log = Array.from({ length: 500 }, (_, index) => `rpc ${index.toString()} ${'='.repeat(380)}`)
	const clean = () => log.map(error => publicOperatorFailure(error))
	let first: string[] = []
	let repeated: string[] = []
	const firstPass = elapsedMilliseconds(() => (first = clean()))
	const repeatedPass = elapsedMilliseconds(() => (repeated = clean()))
	expect(repeated).toEqual(first)
	expect(repeatedPass).toBeLessThan(firstPass / 5)
})

const SECRET_TEXTS = [
	'https://rpc.example/v3/LEAK1/LEAK2?key=LEAK3',
	'https://LEAK1:LEAK2@rpc.example/LEAK3',
	'api_key=LEAK1',
	'token: LEAK1',
	'secret = LEAK1',
	'authorization: Bearer LEAK1',
	'Authorization: Basic LEAK1',
	'password="LEAK1 LEAK2 LEAK3" rejected',
	"password='LEAK1 LEAK2 LEAK3' rejected",
	'{"password": "LEAK1 LEAK2 \\" LEAK3", "id": 1}',
	'5 " screen password="LEAK1 LEAK2 LEAK3" rejected',
	'open "/home/LEAK1/LEAK2 LEAK3/LEAK4" failed',
	"open 'LEAK1 LEAK2 LEAK3/LEAK4' failed",
	'open "C:\\LEAK1 LEAK2\\LEAK3" failed',
	'open "/home/LEAK1 LEAK2 LEAK3/" failed',
	'open "C:\\Users\\LEAK1 LEAK2 LEAK3\\" failed',
	"open '/srv/LEAK1 LEAK2 (LEAK3)' failed",
	'open "LEAK1 LEAK2/LEAK3." failed',
	'path=LEAK1/LEAK2',
	'/home/LEAK1/LEAK2',
]

for (const secret of SECRET_TEXTS)
	test(`never shows part of a secret, wherever the length limit cuts ${secret}`, () => {
		// Moving the secret one character at a time puts every possible limit inside, before and after it.
		for (let padding = 0; padding <= 480; padding += 1) {
			const error = `rpc ${'x '.repeat(padding / 2)}${padding % 2 === 0 ? '' : ' '}${secret} ${'tail '.repeat(400)}`
			expect(publicPollFailure(error)).not.toMatch(/LEAK|EAK\d/)
			expect(publicOperatorFailure(error)).not.toMatch(/LEAK|EAK\d/)
		}
	})

test('drops a single unbroken word that is longer than the limit', () => {
	expect(publicPollFailure('L'.repeat(5_000), 'read a block')).toBe('The bot tried to read a block, but it failed. Automatic retry remains active.')
})

test('keeps a bounded endpoint error whose cut cannot expose part of a secret', async () => {
	let message = ''
	const endpoint = Bun.serve({
		hostname: '127.0.0.1',
		port: 0,
		fetch: async request => {
			const { id }: { id: number } = await request.json()
			return Response.json({ jsonrpc: '2.0', id, error: { code: -32005, message } })
		},
	})
	try {
		const recordedError = async (text: string) => {
			message = text
			const pool = createRpcEndpointPool([endpoint.url.href])
			await createPublicClient({ transport: pool.transport })
				.getBlockNumber()
				.catch(() => undefined)
			return pool.snapshot()[0]?.error ?? ''
		}
		expect(await recordedError('rpc rate limited')).toEndWith('rpc rate limited')
		const flooded = await recordedError(`rpc rate limited ${'='.repeat(20_000)}`)
		expect(flooded).toContain('rpc rate limited')
		expect(flooded.length).toBeLessThanOrEqual(1_500)
		// The recorded text is short enough to skip the display limit, so recording must already drop the open quotation.
		const quoted = await recordedError(`rpc password="LEAK1 LEAK2 ${'='.repeat(20_000)}"`)
		expect(quoted).not.toContain('LEAK')
		expect(publicPollFailure(quoted)).not.toContain('LEAK')
	} finally {
		endpoint.stop(true)
	}
})
