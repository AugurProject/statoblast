import { expect, spyOn, test } from 'bun:test'
import { type IndexedBlock, type IndexerLease, ScannerDatabase, type StoredTransaction } from '../../src/database.ts'
import { type Address, encodeAbiParameters, encodeEventTopics, getAddress, type Log, parseAbi, toHex } from '../../src/ethereum.ts'
import { startIndexers, uniswapV4PoolIds } from '../../src/indexer.ts'
import { addressActivityFrom, indexerLogSources, isProtocolActivitySource, isProtocolEvidenceEmitter, scanDiscoveredLogCoverage } from '../../src/indexer-runtime.ts'
import type { ContractMetadata, StoredLog } from '../../src/types.ts'
import { isSupportedUniswapV4Market, uniswapV4PoolId } from '../../src/uniswap.ts'
import { parseRpcRequestBody } from '../support/rpc-request-body.ts'

const address = '0x1000000000000000000000000000000000000001' as const

test('derives V4 filters for USDC and native ETH quotes', () => {
	const usdc = '0x3000000000000000000000000000000000000003'
	const contracts = new Map<string, ContractMetadata>([
		[address, { address, kind: 'reputationToken', label: 'REP', provenance: 'manifest' }],
		[
			'0x2000000000000000000000000000000000000002',
			{
				address: '0x2000000000000000000000000000000000000002',
				kind: 'weth',
				label: 'WETH',
				provenance: 'manifest',
			},
		],
		[usdc, { address: usdc, kind: 'usdc', label: 'USDC', provenance: 'manifest' }],
	])
	const ids = uniswapV4PoolIds(contracts)
	expect(ids).toHaveLength(10)
	expect(new Set(ids).size).toBe(10)
	expect(ids).toContain(uniswapV4PoolId(address, 3_000, 60, usdc))
	expect(ids.every(id => /^0x[0-9a-f]{64}$/.test(id))).toBeTrue()
})

test('accepts only canonical supported V4 native ETH and REP market identities', () => {
	const standard = {
		marketId: uniswapV4PoolId(address, 3_000, 60),
		token0Address: '0x0000000000000000000000000000000000000000',
		token1Address: address,
		feeHundredthsBip: '3000',
		tickSpacing: '60',
		hooksAddress: '0x0000000000000000000000000000000000000000',
	}
	expect(isSupportedUniswapV4Market(standard)).toBeTrue()
	const usdc = '0x3000000000000000000000000000000000000003'
	const [currency0, currency1] = BigInt(address) < BigInt(usdc) ? [address, usdc] : [usdc, address]
	expect(
		isSupportedUniswapV4Market({
			...standard,
			marketId: uniswapV4PoolId(address, 3_000, 60, usdc),
			token0Address: currency0,
			token1Address: currency1,
		}),
	).toBeTrue()
	expect(
		isSupportedUniswapV4Market({
			...standard,
			marketId: uniswapV4PoolId(address, 250, 5),
			feeHundredthsBip: '250',
			tickSpacing: '5',
		}),
	).toBeFalse()
	expect(isSupportedUniswapV4Market({ ...standard, marketId: uniswapV4PoolId(address, 10_001, 200, usdc), token0Address: currency0, token1Address: currency1, feeHundredthsBip: '10001', tickSpacing: '200' })).toBeTrue()
	expect(isSupportedUniswapV4Market({ ...standard, marketId: `0x${'ab'.repeat(32)}` })).toBeFalse()
	expect(isSupportedUniswapV4Market({ ...standard, hooksAddress: '0x2000000000000000000000000000000000000002' })).toBeFalse()
})

test('attributes senders and referenced vaults to every question ledger touched by a transaction', () => {
	const sender = '0x2000000000000000000000000000000000000002'
	const pool = '0x3000000000000000000000000000000000000003'
	const vault = '0x4000000000000000000000000000000000000004'
	const addressShapedTitle = '0x5000000000000000000000000000000000000005'
	const hash = `0x${'11'.repeat(32)}` as const
	const blockHash = `0x${'22'.repeat(32)}` as const
	const transaction: StoredTransaction = {
		hash,
		transactionIndex: 0,
		from: sender,
		to: pool,
		value: 0n,
		input: '0x',
		status: 'success',
		gasUsed: 1n,
		receipt: {},
		decoded: {
			status: 'decoded',
			name: 'depositRepToVault',
			arguments: { nested: { vault }, title: addressShapedTitle },
			referencedAddresses: [vault],
			summary: 'deposit',
		},
	}
	const log: StoredLog = {
		transactionHash: hash,
		blockHash,
		blockNumber: 1n,
		transactionIndex: 0,
		logIndex: 0,
		address: pool,
		topics: [],
		data: '0x',
		decoded: { status: 'decoded', name: 'VaultEscrowUpdated', arguments: { vault }, referencedAddresses: [vault], summary: 'checkpoint' },
	}
	const contracts = new Map<string, ContractMetadata>([[pool.toLowerCase(), { address: pool, label: 'Pool', kind: 'questionLedger', provenance: 'test' }]])
	expect(addressActivityFrom([transaction], [log], contracts)).toEqual([
		{ transactionHash: hash, address: sender, poolAddress: pool, role: 'sender' },
		{ transactionHash: hash, address: vault, poolAddress: pool, role: 'referenced' },
	])
})

test('scans REP history without adding high-volume quote-token histories', () => {
	const repAddress = '0x3000000000000000000000000000000000000003'
	const wethAddress = '0x4000000000000000000000000000000000000004'
	const oracleAddress = '0x5000000000000000000000000000000000000005'
	const contracts = [
		{ address: repAddress, label: 'REP', kind: 'reputationToken', provenance: 'manifest' },
		{ address: wethAddress, label: 'WETH', kind: 'weth', provenance: 'manifest' },
		{ address: oracleAddress, label: 'Oracle', kind: 'openOracle', provenance: 'manifest' },
	] satisfies readonly ContractMetadata[]
	expect(indexerLogSources(contracts).map(contract => contract.address)).toEqual([repAddress, oracleAddress])
})

test('covers REP events from the discovery block through the active scan segment', async () => {
	const repAddress = '0x3000000000000000000000000000000000000003'
	const wethAddress = '0x4000000000000000000000000000000000000004'
	const factoryAddress = '0x6000000000000000000000000000000000000006'
	const contracts = new Map<string, ContractMetadata>([
		[repAddress, { address: repAddress, label: 'Child REP', kind: 'reputationToken', provenance: 'REP.DeployChild' }],
		[wethAddress, { address: wethAddress, label: 'WETH', kind: 'weth', provenance: 'manifest' }],
		[factoryAddress, { address: factoryAddress, label: 'V3 factory', kind: 'uniswapV3Factory', provenance: 'manifest' }],
	])
	const logAt = (blockNumber: bigint, digit: string): Log => ({
		address: repAddress,
		blockHash: `0x${digit.repeat(64)}`,
		blockNumber,
		data: '0x',
		logIndex: 0n,
		removed: false,
		topics: [],
		transactionHash: `0x${digit.repeat(64)}`,
		transactionIndex: 0n,
	})
	const currentLog = logAt(10n, '1')
	const laterLog = logAt(12n, '2')
	const currentQueries: Array<readonly Address[]> = []
	const remainingQueries: Array<{ readonly addresses: readonly Address[]; readonly fromBlock: bigint; readonly toBlock: bigint }> = []
	const coverage = await scanDiscoveredLogCoverage(
		10n,
		12n,
		[repAddress, wethAddress],
		contracts,
		async addresses => {
			currentQueries.push(addresses)
			return [currentLog]
		},
		async (fromBlock, toBlock, addresses) => {
			remainingQueries.push({ addresses, fromBlock, toBlock })
			return [laterLog]
		},
	)

	expect(currentQueries).toEqual([[repAddress, factoryAddress]])
	expect(remainingQueries).toEqual([{ addresses: [repAddress, factoryAddress], fromBlock: 11n, toBlock: 12n }])
	expect(coverage).toEqual({ currentBlockLogs: [currentLog], remainingLogs: [laterLog] })
})

test.each([false, true])('stores discovered REP activity and orders pool receipts (pool=%p)', async includePool => {
	const zoltarAddress = getAddress('0x7000000000000000000000000000000000000007')
	const repAddress = getAddress('0x8000000000000000000000000000000000000008')
	const wethAddress = getAddress('0x9000000000000000000000000000000000000009')
	const holder = getAddress('0xa00000000000000000000000000000000000000a')
	const sender = getAddress('0xb00000000000000000000000000000000000000b')
	const hash = (digit: string) => `0x${digit.repeat(64)}` as const
	const blockHashes = new Map([
		[10n, hash('a')],
		[11n, hash('b')],
		[12n, hash('c')],
	])
	const deployAbi = parseAbi(['event DeployChild(address deployer,uint256 indexed universeId,uint256 indexed outcomeIndex,uint256 indexed childUniverseId,address childReputationToken,uint256 childUniverseTheoreticalSupplyAttoRep)'])
	const transferAbi = parseAbi(['event Transfer(address indexed from,address indexed to,uint256 value)'])
	const topicsFrom = (topics: readonly (string | readonly string[] | null)[]): readonly string[] =>
		topics.map(topic => {
			if (typeof topic !== 'string') throw new Error('Expected one topic per indexed event argument')
			return topic
		})
	const rawLog = (contractAddress: Address, blockNumber: bigint, transactionDigit: string, transactionIndex: number, topics: readonly string[], data: string) => ({
		address: contractAddress,
		blockHash: blockHashes.get(blockNumber),
		blockNumber: toHex(blockNumber),
		data,
		logIndex: toHex(transactionIndex),
		removed: false,
		topics,
		transactionHash: hash(transactionDigit),
		transactionIndex: toHex(transactionIndex),
	})
	const deployLog = rawLog(zoltarAddress, 10n, '1', 0, topicsFrom(encodeEventTopics({ abi: deployAbi, eventName: 'DeployChild', args: { universeId: 1n, outcomeIndex: 2n, childUniverseId: 3n } })), encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint256' }], [sender, repAddress, 1_000n]))
	const sameBlockRepLog = rawLog(repAddress, 10n, '2', 1, topicsFrom(encodeEventTopics({ abi: transferAbi, eventName: 'Transfer', args: { from: sender, to: holder } })), encodeAbiParameters([{ type: 'uint256' }], [100n]))
	const laterRepLog = rawLog(repAddress, 12n, '3', 0, topicsFrom(encodeEventTopics({ abi: transferAbi, eventName: 'Transfer', args: { from: sender, to: holder } })), encodeAbiParameters([{ type: 'uint256' }], [50n]))
	const factoryAddress = getAddress('0xc00000000000000000000000000000000000000c')
	const poolAddress = getAddress('0xd00000000000000000000000000000000000000d')
	const poolAbi = parseAbi(['event PoolCreated(address indexed token0,address indexed token1,uint24 indexed fee,int24 tickSpacing,address pool)'])
	const initializeAbi = parseAbi(['event Initialize(uint160 sqrtPriceX96,int24 tick)'])
	const poolCreated = rawLog(factoryAddress, 10n, '4', 1, topicsFrom(encodeEventTopics({ abi: poolAbi, eventName: 'PoolCreated', args: { token0: repAddress, token1: wethAddress, fee: 3000n } })), encodeAbiParameters([{ type: 'int24' }, { type: 'address' }], [60n, poolAddress]))
	const initialization = rawLog(poolAddress, 10n, '5', 3, topicsFrom(encodeEventTopics({ abi: initializeAbi, eventName: 'Initialize' })), encodeAbiParameters([{ type: 'uint160' }, { type: 'int24' }], [2n ** 96n, 0n]))
	const trackedLate = { ...deployLog, transactionHash: hash('5'), transactionIndex: '0x3', logIndex: '0x4' }
	const allLogs = includePool ? [deployLog, poolCreated, { ...sameBlockRepLog, transactionIndex: '0x2', logIndex: '0x2' }, initialization, trackedLate, laterRepLog] : [deployLog, sameBlockRepLog, laterRepLog]
	const eventless = ['6', '7', '8'].map((digit, index) => ({ ...rawLog(digit === '8' ? holder : zoltarAddress, 11n, digit, index, [], '0x'), from: sender, to: digit === '8' ? holder : zoltarAddress, hash: hash(digit), input: '0x', nonce: '0x0', gas: '0x5208', type: '0x2', value: '0x1' }))
	const rpcLogQueries: Array<{ readonly addresses: readonly string[]; readonly fromBlock: bigint; readonly toBlock: bigint }> = []
	const stateQueries: bigint[] = []
	const metadataQueryBlocks: bigint[] = []
	const codeQueryBlocks: bigint[] = []
	const headerQueryBlocks: bigint[] = []
	const fullBlockQueryBlocks: bigint[] = []
	let transactionQueryCount = 0
	const rpcServer = Bun.serve({
		port: 0,
		fetch: async rpcRequest => {
			const request = parseRpcRequestBody(await rpcRequest.json())
			if (request.method === 'eth_getTransactionByHash') transactionQueryCount++
			if (request.method === 'eth_getBalance') {
				const blockNumber = BigInt(String(request.params?.[1]))
				stateQueries.push(blockNumber)
				if (blockNumber < 11n)
					return Response.json({
						error: { code: -32603, message: `state at block #${blockNumber} is pruned` },
						id: request.id,
						jsonrpc: '2.0',
					})
			}
			const result = (() => {
				if (request.method === 'eth_chainId') return '0x7a69'
				if (request.method === 'eth_blockNumber') return '0xc'
				if (request.method === 'eth_getBalance') return '0x0'
				if (request.method === 'eth_call') {
					metadataQueryBlocks.push(BigInt(String(request.params?.[1])))
					return '0x'
				}
				if (request.method === 'eth_getCode') {
					const blockNumber = BigInt(String(request.params?.[1]))
					codeQueryBlocks.push(blockNumber)
					setTimeout(() => controller.abort(), 10)
					return blockNumber >= 12n ? '0x01' : '0x'
				}
				if (request.method === 'debug_traceBlockByHash')
					return request.params?.[0] === hash('b')
						? eventless.map(tx => ({ txHash: tx.hash, result: { type: 'CALL', from: sender, to: tx.to, value: '0x1', ...(tx.hash === hash('6') ? { error: 'execution reverted' } : {}), ...(tx.hash === hash('8') ? { calls: [{ type: 'CALL', from: holder, to: zoltarAddress, value: '0x1' }] } : {}) } }))
						: []
				if (request.method === 'eth_getBlockByNumber') {
					const blockNumber = BigInt(String(request.params?.[0]))
					headerQueryBlocks.push(blockNumber)
					if (request.params?.[1] === true) fullBlockQueryBlocks.push(blockNumber)
					const blockHash = blockHashes.get(blockNumber)
					if (blockHash === undefined) throw new Error(`Unexpected block ${blockNumber}`)
					const transactions =
						blockNumber === 11n
							? eventless
							: [
									...new Map(
										allLogs
											.filter(log => BigInt(log.blockNumber) === blockNumber)
											.map(log => [log.transactionHash, { blockHash: log.blockHash, blockNumber: log.blockNumber, from: sender, gas: '0x5208', hash: log.transactionHash, input: '0x', nonce: '0x0', to: log.address, transactionIndex: log.transactionIndex, type: '0x2', value: '0x0' }]),
									).values(),
								]
					return {
						hash: blockHash,
						number: toHex(blockNumber),
						parentHash: blockNumber === 10n ? hash('9') : blockHashes.get(blockNumber - 1n),
						timestamp: toHex(1_700_000_000n + blockNumber),
						transactions: request.params?.[1] === true ? transactions : transactions.map(transaction => transaction.hash),
					}
				}
				if (request.method === 'eth_getLogs') {
					const filter = request.params?.[0]
					if (typeof filter !== 'object' || filter === null || !('address' in filter) || !('fromBlock' in filter) || !('toBlock' in filter)) throw new Error('Unexpected log filter')
					const rawAddresses = filter.address
					const addresses = (Array.isArray(rawAddresses) ? rawAddresses : [rawAddresses]).map(String)
					const fromBlock = BigInt(String(filter.fromBlock))
					const toBlock = BigInt(String(filter.toBlock))
					rpcLogQueries.push({ addresses, fromBlock, toBlock })
					const topics = 'topics' in filter && Array.isArray(filter.topics) ? filter.topics : []
					return allLogs.filter(
						log =>
							addresses.some(candidate => candidate.toLowerCase() === log.address.toLowerCase()) && BigInt(log.blockNumber) >= fromBlock && BigInt(log.blockNumber) <= toBlock && topics.every((topic, index) => topic === null || (Array.isArray(topic) ? topic.includes(log.topics[index]) : topic === log.topics[index])),
					)
				}
				const transactionHash = String(request.params?.[0])
				const sourceLog = allLogs.find(log => log.transactionHash === transactionHash) ?? eventless.find(tx => tx.hash === transactionHash)
				if (sourceLog === undefined) throw new Error(`Unexpected ${request.method} for ${transactionHash}`)
				if (request.method === 'eth_getTransactionByHash')
					return {
						blockHash: sourceLog.blockHash,
						blockNumber: sourceLog.blockNumber,
						from: sender,
						gas: '0x5208',
						hash: sourceLog.transactionHash,
						input: '0x',
						nonce: '0x0',
						to: sourceLog.address,
						transactionIndex: sourceLog.transactionIndex,
						type: '0x2',
						value: '0x0',
					}
				if (request.method === 'eth_getTransactionReceipt')
					return {
						blockHash: sourceLog.blockHash,
						blockNumber: sourceLog.blockNumber,
						contractAddress: null,
						cumulativeGasUsed: '0x5208',
						from: sender,
						gasUsed: '0x5208',
						logs: allLogs.filter(log => log.transactionHash === sourceLog.transactionHash),
						status: transactionHash === hash('6') ? '0x0' : '0x1',
						to: sourceLog.address,
						transactionHash: sourceLog.transactionHash,
						transactionIndex: sourceLog.transactionIndex,
						type: '0x2',
					}
				throw new Error(`Unexpected RPC method ${request.method}`)
			})()
			return Response.json({ id: request.id, jsonrpc: '2.0', result })
		},
	})
	const controller = new AbortController()
	const database = new ScannerDatabase('postgres://unused')
	const storedBlocks: IndexedBlock[] = []
	const contracts = new Map<string, ContractMetadata>([
		[zoltarAddress.toLowerCase(), { address: zoltarAddress, deploymentBlock: 10n, deploymentBlockExact: true, kind: 'zoltar', label: 'Zoltar', provenance: 'manifest' }],
		[wethAddress.toLowerCase(), { address: wethAddress, deploymentBlock: 10n, deploymentBlockExact: true, kind: 'weth', label: 'WETH', provenance: 'manifest' }],
	])
	if (includePool) contracts.set(factoryAddress.toLowerCase(), { address: factoryAddress, deploymentBlock: 10n, deploymentBlockExact: true, kind: 'uniswapV3Factory', label: 'V3 factory', provenance: 'manifest' })
	const lease: IndexerLease = {
		backendPid: 1,
		connection: database.sql as IndexerLease['connection'],
		assertHeld: async () => {},
		release: async () => {},
	}
	spyOn(database, 'tryAcquireIndexerLock').mockResolvedValue(lease)
	spyOn(database, 'recordIndexerOwnership').mockResolvedValue()
	spyOn(database, 'checkpoint').mockResolvedValue(undefined)
	spyOn(database, 'networkStartBlock').mockResolvedValue(10n)
	spyOn(database, 'storedBlockTip').mockResolvedValue(undefined)
	spyOn(database, 'contracts').mockResolvedValue(contracts)
	spyOn(database, 'logScanCursors').mockResolvedValue(new Map())
	spyOn(database, 'retainedEntitySampleBlocks').mockResolvedValue([])
	spyOn(database, 'seedNetwork').mockResolvedValue(false)
	spyOn(database, 'tokenMetadata').mockResolvedValue(new Map([[wethAddress.toLowerCase(), { address: wethAddress, decimals: 18, name: 'Wrapped Ether', readBlock: 10n, symbol: 'WETH' }]]))
	spyOn(database, 'storeBlocks').mockImplementation(async (_chainId, blocks, _lease, _provenance, validateBeforeCommit) => {
		await validateBeforeCommit?.()
		storedBlocks.push(...blocks)
	})
	spyOn(database, 'contractDeploymentCandidates').mockResolvedValue([{ address: repAddress, kind: 'reputationToken', label: 'Reputation', provenance: 'Zoltar.DeployChild' }])
	const recordContractDeployment = spyOn(database, 'recordContractDeployment').mockResolvedValue()
	spyOn(database, 'recordFailure').mockResolvedValue()
	spyOn(database, 'richListBalanceTargets').mockResolvedValue({ addresses: [], assets: [] })
	spyOn(database, 'stateSnapshotTargets').mockResolvedValue([])
	const info = spyOn(console, 'info').mockImplementation(() => {})
	const error = spyOn(console, 'error').mockImplementation(() => {})
	const warn = spyOn(console, 'warn').mockImplementation(() => {})
	const timeout = setTimeout(() => controller.abort(), 2_000)
	try {
		const network = {
			chainId: 31_337,
			confirmationDepth: 100n,
			contracts: [[zoltarAddress, 'Zoltar', 'zoltar', 10n], [wethAddress, 'WETH', 'weth', 10n], ...(includePool ? [[factoryAddress, 'V3 factory', 'uniswapV3Factory', 10n] as const] : [])] as const,
			explorerBaseUrl: 'https://example.invalid',
			id: 'rep-lifecycle',
			name: 'REP lifecycle',
			nativeSymbol: 'ETH',
			rpcUrls: [`http://127.0.0.1:${rpcServer.port}`],
			startBlock: 10n,
		}
		await Promise.all(startIndexers([network], database, controller.signal))
		expect(error.mock.calls).toEqual([])
		expect(storedBlocks.map(block => block.number)).toEqual([10n, 12n])
		expect(headerQueryBlocks).not.toContain(11n)
		expect(fullBlockQueryBlocks).toEqual([])
		expect(transactionQueryCount).toBe(includePool ? 5 : 3)
		expect(storedBlocks.flatMap(block => block.transactions).every(tx => tx.status === 'success')).toBe(true)
		expect(storedBlocks.flatMap(block => block.transactions).every(tx => typeof tx.receipt === 'object' && tx.receipt !== null && Reflect.get(tx.receipt, 'callTraceStatus') === 'not-requested')).toBe(true)
		expect(storedBlocks.flatMap(block => block.transactions).map(tx => tx.hash)).not.toContain(hash('8'))
		if (includePool)
			expect(storedBlocks[0]?.logs.map(log => [log.logIndex, log.decoded.name])).toEqual([
				[0, 'DeployChild'],
				[1, 'PoolCreated'],
				[2, 'Transfer'],
				[3, 'Initialize'],
				[4, 'DeployChild'],
			])
		const storedRepLogs = storedBlocks.flatMap(block => block.logs).filter(log => log.address === repAddress)
		expect(storedRepLogs.map(log => log.blockNumber)).toEqual([10n, 12n])
		expect(storedBlocks.flatMap(block => block.addressActivity).some(activity => activity.address === holder)).toBe(true)
		expect(rpcLogQueries.some(query => query.fromBlock === 10n && query.toBlock === 10n && query.addresses.includes(repAddress))).toBe(true)
		expect(rpcLogQueries.some(query => query.fromBlock === 11n && query.toBlock === 12n && query.addresses.includes(repAddress))).toBe(true)
		expect(rpcLogQueries.every(query => !query.addresses.includes(wethAddress))).toBe(true)
		expect(stateQueries).toEqual([10n, 12n, 11n])
		expect(metadataQueryBlocks).toEqual([12n])
		expect(codeQueryBlocks).toEqual([12n, 11n])
		expect(codeQueryBlocks.every(blockNumber => blockNumber >= 11n)).toBe(true)
		expect(recordContractDeployment.mock.calls[0]?.[3]).toMatchObject({ block: 12n, exact: true })
		expect(warn.mock.calls.some(call => String(call[0]).includes('state-dependent reads will begin at the earliest retrievable state block while log indexing independently begins at its earliest retrievable log block'))).toBe(true)
	} finally {
		clearTimeout(timeout)
		controller.abort()
		await rpcServer.stop(true)
		info.mockRestore()
		error.mockRestore()
		warn.mockRestore()
	}
})

test('does not select shared tokens as standalone activity sources', () => {
	const contract = (kind: string): ContractMetadata => ({
		address: '0x1000000000000000000000000000000000000001',
		label: kind,
		kind,
		provenance: 'manifest',
	})

	expect(isProtocolActivitySource(contract('weth'))).toBe(false)
	expect(isProtocolActivitySource(contract('usdc'))).toBe(false)
	expect(isProtocolActivitySource(contract('reputationToken'))).toBe(false)
	expect(isProtocolActivitySource(contract('multicall3'))).toBe(false)
	expect(isProtocolActivitySource(contract('proxyDeployer'))).toBe(false)
	expect(isProtocolEvidenceEmitter(contract('weth'))).toBe(true)
	expect(isProtocolEvidenceEmitter(contract('reputationToken'))).toBe(true)
	expect(isProtocolActivitySource(contract('openOracle'))).toBe(true)
	expect(isProtocolActivitySource(contract('shareToken'))).toBe(true)
})
