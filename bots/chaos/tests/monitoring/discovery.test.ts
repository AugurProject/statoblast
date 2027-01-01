import { discoverSecurityPoolCapital } from '../../src/monitoring/discovery-security-pools.ts'
import { canonicalUniswapDeployment } from '@zoltar/bot-shared/config/canonical-deployment'
import example from '../../config/operator.example.json'
import { parseSettings } from '../../src/config/settings.ts'
import { chaosReadClients, createChaosReadPool, performCanonicalScan } from '../../src/runtime/canonical-scan.ts'
import { describe, expect, test } from 'bun:test'
import { getAddress, zeroAddress, privateKeyToAccount } from '@zoltar/bot-shared/ethereum'
import { discoverChildPoolPreparations } from '../../src/monitoring/discovery-child-preparation.ts'
import { discoverPoolPriceFeed } from '../../src/monitoring/discovery-price-feed.ts'
import { discoverEcosystemSnapshot } from '../../src/monitoring/discovery.ts'
import { assertCanonicalPairGraph, assertCanonicalPoolGraph } from '../../src/monitoring/discovery-graph.ts'
import { trustedIndexedReportsForDiscovery } from '../../src/monitoring/discovery-share-inventory.ts'
import type { OracleGameSnapshot } from '../../src/operations/types.ts'
import { address, hash, snapshotFixture } from '../operations/fixture.ts'
import { temporaryStatePath, topologyIdentity, type GraphOverrides, fakeClient, refundBackfillClient } from '../support/discovery-client.ts'

test('keyless discovery scans protocol topology without querying account inventory', async () => {
	const fake = fakeClient(10n)
	const snapshot = await discoverEcosystemSnapshot({ anchorBlockNumber: 10n, client: fake.client, deployments: snapshotFixture().deployments, wallet: undefined })
	expect(snapshot.universes.length).toBeGreaterThan(0)
	expect(fake.balanceAddresses).toEqual([])
	expect(fake.contractReads.some(read => ['balanceOf', 'allowance', 'tokenHolder', 'internalAllowance', 'getMigrationRepBalanceAttoRep'].includes(read.functionName))).toBe(false)
	expect(snapshot.wallet.tokens).toEqual([])
})

test('discovers a fully prepared security pool with no admitted questions', async () => {
	const fake = refundBackfillClient()
	const identity = topologyIdentity()
	const { chainId: _chainId, ...deployments } = identity
	const capital = await discoverSecurityPoolCapital({ client: fake.client, deployments, wallet: address(1), anchorBlockNumber: 10n }, [], 10n)
	expect(capital).toEqual([expect.objectContaining({ securityPool: address(90), collateralToken: deployments.weth })])
})

test('discovers universes without reading unused universe supply', async () => {
	const fake = fakeClient(10n, hash(99), { tokenTheoreticalSupplyAttoRep: 30_000_000n * 10n ** 18n, universeTheoreticalSupplyAttoRep: 20_000_000n * 10n ** 18n })
	const snapshot = await discoverEcosystemSnapshot({ anchorBlockNumber: 10n, client: fake.client, deployments: snapshotFixture().deployments, wallet: undefined })
	expect(snapshot.universes[0]?.forkTime).toBe('0')
	expect(fake.contractReads.some(read => read.functionName === 'getUniverseTheoreticalSupplyAttoRep')).toBe(false)
})

test('monitors inventory for a known execution address without requiring a signer', async () => {
	const fake = fakeClient(10n)
	const wallet = address(1)
	const snapshot = await discoverEcosystemSnapshot({ anchorBlockNumber: 10n, client: fake.client, deployments: snapshotFixture().deployments, wallet })
	expect(fake.balanceAddresses).toEqual([wallet])
	expect(snapshot.wallet.address).toBe(wallet)
	expect(snapshot.wallet.ethBalanceAttoEth).toBe('10')
	expect(snapshot.wallet.tokens.length).toBeGreaterThan(0)
	expect(fake.contractReads.filter(read => read.functionName === 'balanceOf').every(read => read.args?.[0] === wallet)).toBe(true)
})

test('discovers live shared exposure despite oversized fresh accepted capacity', async () => {
	const fake = refundBackfillClient(false, { sharedExposure: 10n })
	const snapshot = await discoverEcosystemSnapshot({ anchorBlockNumber: 10n, client: fake.client, deployments: snapshotFixture().deployments, wallet: undefined })
	expect(snapshot.pools[0]).toMatchObject({ priceFeed: address(21), oracleExposureRawCollateral: 10n.toString(), settlementRawCollateral: 0n.toString(), oracleRequestFunding: { settlementBountyMultiplierBps: '30000' } })
})

test('authenticates the pending report at the discovery block', async () => {
	const fake = refundBackfillClient(false, { sharedExposure: 0n })
	const funding = { escalationHaltMultiplierBps: '10000', initialReportPriorityFeeAttoEthPerGas: 1n.toString(), settlementCallbackGasLimit: '1' }
	const snapshot = await discoverPoolPriceFeed(fake.client, address(21), 10n, funding, 1n, 7n)
	expect(snapshot.reportCallback).toBe(address(79))
	await expect(discoverPoolPriceFeed(fake.client, address(21), 10n, funding, 1n, 9n)).rejects.toThrow('pending report is not a registered candidate')
})

for (const shared of [false, true])
	for (const ready of [false, true])
		test(`discovers canonical child preparation at the pinned block (${shared}, ${ready})`, async () => {
			const fake = fakeClient(10n, hash(10), { childPreparation: { shared, ready } })
			const preparation = await discoverChildPoolPreparations(fake.client, address(4), address(2), address(50), 0n, shared ? address(90) : zeroAddress, 7n, ['1'], 10n)
			expect(preparation['1']).toEqual({
				securityPool: shared ? address(90) : zeroAddress,
				branchReady: !shared || ready,
				sourcePool: address(50),
				sourceGame: zeroAddress,
				childUniverseId: '88',
				childPool: ready ? address(93) : zeroAddress,
				game: zeroAddress,
				historyReady: ready,
			})
			expect(fake.contractReads.some(read => read.functionName === 'sharedPriceFeeds')).toBe(false)
		})

test('keyless pool discovery keeps auctions and vault topology without execution-account reads', async () => {
	const fake = refundBackfillClient()
	const snapshot = await discoverEcosystemSnapshot({ anchorBlockNumber: 10n, client: fake.client, deployments: snapshotFixture().deployments, wallet: undefined })
	expect(snapshot.pools).toHaveLength(1)
	expect(snapshot.auctions).toHaveLength(1)
	expect(snapshot.wallet.tokens).toEqual([])
	expect(snapshot.wallet.shares).toEqual([])
	expect(snapshot.wallet.lpTokens).toEqual([])
	for (const name of ['getEscalationMigrationEntitlementStatus', 'pendingEthRefundsAttoEth', 'isApprovedForAll', 'allowance', 'tokenHolder', 'internalAllowance']) expect(fake.contractReads).not.toContain(name)
})

test('canonical scans publish inventory only for a successfully scanned execution address', async () => {
	const privateKey = `0x${'11'.repeat(32)}` as const
	for (const account of [
		{ wallet: undefined, privateKey: undefined },
		{ wallet: address(1), privateKey: undefined },
		{ wallet: privateKeyToAccount(privateKey).address, privateKey },
	]) {
		const wallet = account.wallet
		const fake = fakeClient(10n, hash(10))
		const settings = parseSettings({
			...example,
			privateKey: account.privateKey ?? null,
			connectivity: { publicRpcUrls: ['http://127.0.0.1:1'], quorumRpcUrls: [], readRpcUrl: 'http://127.0.0.1:1', rpcQuorum: 1 },
			network: { chainId: 31337, name: 'local', explorerUrl: 'http://127.0.0.1', kind: 'custom', maximumBlockIntervalSeconds: 12 },
			networkConfigured: true,
			runtime: { ...example.runtime, protocolStartBlock: '0', stateFile: await temporaryStatePath() },
		})
		settings.deployment = { ...snapshotFixture().deployments, multicall3: address(90) }
		const pool = createChaosReadPool(settings)
		const read = chaosReadClients(settings, pool)[0]
		if (read === undefined) throw new Error('Canonical scan fixture needs one client')
		Object.assign(read.client, {
			getBalance: fake.client.getBalance,
			getBlock: fake.client.getBlock,
			getBlockNumber: async () => 10n,
			getChainId: fake.client.getChainId,
			getCode: fake.client.getCode,
			getLogs: async () => [],
			readContract: fake.client.readContract,
		})
		const scan = await performCanonicalScan(settings, pool, wallet, 0, undefined, undefined, { clock: () => 1_000_000 })
		expect(scan.snapshot.universes.length).toBeGreaterThan(0)
		expect(scan.indexComplete).toBe(true)
		expect(scan.index?.cursor.blockNumber).toBe('10')
		expect(scan.inventoryAddress).toBe(wallet)
		expect(fake.balanceAddresses).toEqual(wallet === undefined ? [] : [wallet])
		if (wallet === undefined) {
			expect(scan.executionReady).toBe(false)
			expect(scan.evaluations.every(evaluation => !evaluation.eligibility.eligible)).toBe(true)
		}
	}
})

test('discovers and authenticates fixed-fee REP/WETH pools for every canonical universe', async () => {
	const uniswapFactory = address(40)
	const genesisRep = address(10)
	const childRep = address(11)
	const genesisPool = address(41)
	const childPool = address(42)
	const fake = fakeClient(10n, hash(10), {
		childOutcomesByUniverse: { '0': [1n] },
		uniswapFactory,
		uniswapPoolsByRep: {
			[genesisRep.toLowerCase()]: { initialized: true, liquidity: 7n, pool: genesisPool },
			[childRep.toLowerCase()]: { initialized: false, liquidity: 0n, pool: childPool },
		},
	})
	const snapshot = await discoverEcosystemSnapshot({
		anchorBlockNumber: 10n,
		client: fake.client,
		deployments: { openOracle: address(6), questionData: address(3), securityPoolFactory: address(4), questionForker: address(5), tradingFactory: address(8), tradingRouter: address(9), uniswapV3Factory: uniswapFactory, weth: address(7), zoltar: address(2) },
		limits: { maxPools: 10, maxQuestions: 10, maxUniverses: 10 },
		wallet: address(1),
	})
	expect(snapshot.universeUniswap?.pools[0]?.positions).toHaveLength(5)
	expect(snapshot.universeUniswap?.pools[0]?.sqrtPriceX96).toBe((1n << 96n).toString())
	expect(snapshot.universeUniswap?.routerAuthenticated).toBe(false)
	expect(snapshot.universeUniswap).toMatchObject({
		factory: true,
		pools: [
			{ initialized: true, liquidity: '7', pool: genesisPool, repToken: genesisRep, universeId: '0' },
			{ initialized: false, liquidity: '0', pool: childPool, repToken: childRep, universeId: '1' },
		],
	})
})

test('discovers unpoked fees at exact ranges and gates mismatched router bindings', async () => {
	for (const weth of [address(7), address(99)]) {
		const factory = address(40)
		const fake = fakeClient(10n, hash(10), { uniswapFactory: factory, uniswapRouter: canonicalUniswapDeployment(31337).router, uniswapRouterWeth: weth, uniswapPositionLiquidity: 100n, uniswapPoolsByRep: { [address(10).toLowerCase()]: { initialized: true, liquidity: 100n, pool: address(41) } } })
		const snapshot = await discoverEcosystemSnapshot({
			anchorBlockNumber: 10n,
			client: fake.client,
			deployments: { openOracle: address(6), questionData: address(3), securityPoolFactory: address(4), questionForker: address(5), tradingFactory: address(8), tradingRouter: address(9), uniswapV3Factory: factory, weth: address(7), zoltar: address(2) },
			limits: { maxPools: 10, maxQuestions: 10, maxUniverses: 10 },
			wallet: address(1),
		})
		expect(snapshot.universeUniswap?.routerAuthenticated).toBe(weth === address(7))
		expect(snapshot.universeUniswap?.pools[0]?.positions?.find(position => position.tickLower === -2000)).toMatchObject({ liquidity: '100', collectable0: '103', collectable1: '104' })
		expect(fake.pinnedReads.every(block => block === 10n)).toBe(true)
	}
})

test('discovers Sepolia pools using the network default when no factory override is supplied', async () => {
	const uniswapFactory = getAddress('0x0227628f3F023bb0B980b67D528571c95c6DaC1c')
	const rep = address(10)
	const pool = address(41)
	const fake = fakeClient(10n, hash(10), { chainId: 11155111, uniswapFactory, uniswapPoolsByRep: { [rep.toLowerCase()]: { initialized: true, liquidity: 7n, pool } } })
	const snapshot = await discoverEcosystemSnapshot({
		anchorBlockNumber: 10n,
		client: fake.client,
		deployments: { openOracle: address(6), questionData: address(3), securityPoolFactory: address(4), questionForker: address(5), tradingFactory: address(8), tradingRouter: address(9), weth: address(7), zoltar: address(2) },
		discoverGenesisDeployment: true,
		limits: { maxPools: 10, maxQuestions: 10, maxUniverses: 10 },
		wallet: address(1),
	})
	expect(snapshot.genesisUniswap).toMatchObject({ factory: true, pool, initialized: true, liquidity: '7' })
})

test('bounds concurrent per-universe Uniswap pool-state fan-out below the RPC queue limit', async () => {
	const uniswapFactory = address(40)
	const childOutcomes = Array.from({ length: 10 }, (_, index) => BigInt(index + 1))
	const uniswapPoolsByRep = Object.fromEntries(Array.from({ length: 11 }, (_, index) => [address(10 + index).toLowerCase(), { initialized: true, liquidity: 1n, pool: address(100 + index) }]))
	const fake = fakeClient(10n, hash(10), { childOutcomesByUniverse: { '0': childOutcomes }, delayUniswapPoolReads: true, uniswapFactory, uniswapPoolsByRep })
	const snapshot = await discoverEcosystemSnapshot({
		anchorBlockNumber: 10n,
		client: fake.client,
		deployments: { openOracle: address(6), questionData: address(3), securityPoolFactory: address(4), questionForker: address(5), tradingFactory: address(8), tradingRouter: address(9), uniswapV3Factory: uniswapFactory, weth: address(7), zoltar: address(2) },
		limits: { maxPools: 10, maxQuestions: 10, maxUniverses: 11 },
		wallet: address(1),
	})
	expect(snapshot.universeUniswap?.pools).toHaveLength(11)
})

describe('anchored ecosystem discovery', () => {
	test('never queries or schedules an indexed report backed by an untrusted token', async () => {
		const hostileToken = address(99)
		const fake = fakeClient(10n, hash(1), {}, hostileToken)
		const report: OracleGameSnapshot = {
			currentAmount1: '10',
			currentAmount2: '20',
			currentReporter: address(1),
			disputeDelay: '1',
			escalationHalt: '100',
			flags: 7,
			game: {
				callbackContract: address(0),
				callbackGasLimit: 0,
				feePercentage: 0,
				lastReportOppoTime: '1',
				numReports: 1,
				protocolFee: 0,
				protocolFeeRecipient: address(0),
				settlerReward: '0',
			},
			helper: { blockNumber: '10', blockTimestamp: '1000', creator: address(1) },
			multiplier: 140,
			openOracle: address(6),
			reportId: '42',
			reportTimestamp: '1',
			settlementTime: '2',
			settlementTimestamp: '0',
			stateHash: hash(42),
			token1: address(7),
			token2: hostileToken,
		}
		const snapshot = await discoverEcosystemSnapshot({
			anchorBlockNumber: 10n,
			client: fake.client,
			deployments: { openOracle: address(6), questionData: address(3), securityPoolFactory: address(4), questionForker: address(5), tradingFactory: address(8), tradingRouter: address(9), weth: address(7), zoltar: address(2) },
			indexedReports: [report],
			wallet: address(1),
		})
		expect(snapshot.reports).toEqual([])
		expect(snapshot.wallet.tokens.map(token => token.address)).toEqual([address(7), address(10)])
		expect(trustedIndexedReportsForDiscovery({ deployments: snapshot.deployments, pools: snapshot.pools, reports: [report], universes: snapshot.universes, wallet: snapshot.wallet.address })).toEqual([])
	})

	test('pins the block fetch, every contract read, and wallet balance to the supplied anchor', async () => {
		const anchor = 1234n
		const expectedHash = hash(99)
		const fake = fakeClient(anchor, expectedHash)
		const snapshot = await discoverEcosystemSnapshot({
			anchorBlockNumber: anchor,
			client: fake.client,
			deployments: {
				openOracle: address(6),
				questionData: address(3),
				securityPoolFactory: address(4),
				questionForker: address(5),
				tradingFactory: address(8),
				tradingRouter: address(9),
				weth: address(7),
				zoltar: address(2),
			},
			expectedAnchorHash: expectedHash,
			expectedAnchorBaseFeePerGas: 1n,
			wallet: address(1),
		})
		expect(fake.requested()).toBe(anchor)
		expect(fake.pinnedReads.length).toBeGreaterThan(10)
		expect(fake.pinnedReads.every(block => block === anchor)).toBe(true)
		expect(snapshot.anchor).toEqual({ baseFeePerGas: '1', blockHash: expectedHash, blockNumber: anchor.toString(), timestamp: '1000' })
		expect(snapshot.wallet.tokens.every(token => token.openOracleInternalAllowanceToSelf === 0n.toString())).toBe(true)
		expect(fake.contractReads.some(read => read.functionName === 'zoltarQuestionData')).toBe(false)
		expect(fake.contractReads.filter(read => read.functionName === 'internalAllowance')).toHaveLength(snapshot.wallet.tokens.length)
	})

	test('rejects a provider whose exact block does not match the quorum hash', async () => {
		const fake = fakeClient(10n, hash(1))
		await expect(
			discoverEcosystemSnapshot({
				anchorBlockNumber: 10n,
				client: fake.client,
				deployments: { openOracle: address(6), questionData: address(3), securityPoolFactory: address(4), questionForker: address(5), tradingFactory: address(8), tradingRouter: address(9), weth: address(7), zoltar: address(2) },
				expectedAnchorHash: hash(2),
				wallet: address(1),
			}),
		).rejects.toThrow('does not match quorum anchor')
	})

	test('requires the provider block to match the quorum EIP-1559 base fee', async () => {
		const deployments = { openOracle: address(6), questionData: address(3), securityPoolFactory: address(4), questionForker: address(5), tradingFactory: address(8), tradingRouter: address(9), weth: address(7), zoltar: address(2) }
		await expect(discoverEcosystemSnapshot({ anchorBlockNumber: 10n, client: fakeClient(10n, hash(1), { baseFeePerGas: null }).client, deployments, wallet: address(1) })).rejects.toThrow('no EIP-1559 base fee')
		await expect(
			discoverEcosystemSnapshot({
				anchorBlockNumber: 10n,
				client: fakeClient(10n, hash(1), { baseFeePerGas: 2n }).client,
				deployments,
				expectedAnchorBaseFeePerGas: 1n,
				wallet: address(1),
			}),
		).rejects.toThrow('does not match quorum anchor')
	})

	test('rejects mismatched configured deployment-graph roots before inventory discovery', async () => {
		const cases: Array<{ graph: GraphOverrides; expected: string }> = [
			{ expected: 'QuestionForker Zoltar edge', graph: { forkerZoltar: address(99) } },
			{ expected: 'Trading factory security-pool-factory edge', graph: { tradingSecurityPoolFactory: address(99) } },
			{ expected: 'Trading router factory edge', graph: { routerFactory: address(99) } },
		]
		for (const candidate of cases) {
			const fake = fakeClient(10n, hash(1), candidate.graph)
			await expect(
				discoverEcosystemSnapshot({
					anchorBlockNumber: 10n,
					client: fake.client,
					deployments: { openOracle: address(6), questionData: address(3), securityPoolFactory: address(4), questionForker: address(5), tradingFactory: address(8), tradingRouter: address(9), weth: address(7), zoltar: address(2) },
					wallet: address(1),
				}),
			).rejects.toThrow(candidate.expected)
		}
	})

	test('rejects forged pool and pair edges before their assets can be approved', () => {
		const pool = address(20)
		const poolIdentity = {
			configuredFactory: address(4),
			configuredForker: address(5),
			configuredQuestionData: address(3),
			configuredZoltar: address(2),
			deploymentCoordinator: address(21),
			deploymentQuestionId: '7',
			deploymentShareToken: address(22),
			deploymentCollateralRepairAuction: address(23),
			deploymentUniverseId: '6',
			pool,
			poolCoordinator: address(21),
			poolFactory: address(4),
			poolForker: address(5),
			poolQuestionData: address(3),
			poolQuestionId: '7',
			poolRepToken: address(24),
			poolShareToken: address(22),
			poolCollateralRepairAuction: address(23),
			poolUniverseId: '6',
			poolZoltar: address(2),
			universeRepToken: address(24),
		}
		expect(() => assertCanonicalPoolGraph({ ...poolIdentity, poolCoordinator: address(99) })).toThrow('coordinator edge')
		const pairIdentity = {
			configuredFactory: address(8),
			pair: address(25),
			pairFactory: address(8),
			pairPool: pool,
			pairQuestionId: '7',
			pairShareToken: address(22),
			pairUniverseId: '6',
			pool,
			poolQuestionId: '7',
			poolShareToken: address(22),
			poolUniverseId: '6',
		}
		expect(() => assertCanonicalPairGraph({ ...pairIdentity, pairShareToken: address(99) })).toThrow('share-token edge')
	})
})

test('reports missing configured contract code before calling protocol getters', async () => {
	const fake = fakeClient(10n, hash(10), { missingContract: address(5) })
	await expect(
		discoverEcosystemSnapshot({
			anchorBlockNumber: 10n,
			client: fake.client,
			deployments: { openOracle: address(6), questionData: address(3), securityPoolFactory: address(4), questionForker: address(5), tradingFactory: address(8), tradingRouter: address(9), weth: address(7), zoltar: address(2) },
			wallet: address(1),
		}),
	).rejects.toThrow('questionForker')
	expect(fake.contractReads).toHaveLength(0)
})

for (const [name, missingContracts, expected] of [
	['factory and router', [address(8), address(9)], { factory: false, router: false }],
	['router', [address(9)], { factory: true, router: false }],
] as const) {
	test(`continues non-trading discovery without the trading ${name}`, async () => {
		const fake = fakeClient(10n, hash(10), { missingContracts })
		const snapshot = await discoverEcosystemSnapshot({ anchorBlockNumber: 10n, client: fake.client, deployments: topologyIdentity(), wallet: address(1) })
		expect(snapshot.tradingDeployment).toEqual(expected)
		expect(snapshot.universes.length).toBeGreaterThan(0)
		expect(snapshot.wallet.ethBalanceAttoEth).toBe('10')
		expect(fake.contractReads.length).toBeGreaterThan(0)
		if (!expected.factory) expect(snapshot.pairs).toEqual([])
	})
}

test('rejects a deployed trading router without its factory', async () => {
	const fake = fakeClient(10n, hash(10), { missingContract: address(8) })
	await expect(discoverEcosystemSnapshot({ anchorBlockNumber: 10n, client: fake.client, deployments: topologyIdentity(), wallet: address(1) })).rejects.toThrow('Configured trading router exists without its factory')
})
