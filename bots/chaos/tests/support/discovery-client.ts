import { refundCapitalState } from './capital-lens.js'
import type { ImmutableTopologyIdentity } from '../../src/monitoring/topology-identity.ts'
import { expect } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getAddress, zeroAddress, type Abi, type AbiValue, type Address } from '@zoltar/bot-shared/ethereum'
import type { ChaosReadClient } from '../../src/monitoring/discovery-client.ts'
import { address, hash } from '../operations/fixture.ts'

export const temporaryDirectories: string[] = []

export async function releaseDiscoveryFixtures() {
	await Promise.all(temporaryDirectories.splice(0).map(path => rm(path, { force: true, recursive: true })))
}

export async function temporaryStatePath() {
	const directory = await mkdtemp(join(tmpdir(), 'zoltar-chaos-discovery-'))
	temporaryDirectories.push(directory)
	return join(directory, 'operator.json')
}

export function topologyIdentity(): ImmutableTopologyIdentity {
	return {
		chainId: 31_337,
		openOracle: address(6),
		questionData: address(3),
		securityPoolFactory: address(4),
		questionForker: address(5),
		tradingFactory: address(8),
		tradingRouter: address(9),
		weth: address(7),
		zoltar: address(2),
	}
}

export interface GraphOverrides {
	childPreparation?: { shared: boolean; ready: boolean }
	chainId?: number
	missingContract?: Address
	missingContracts?: readonly Address[]
	baseFeePerGas?: bigint | null
	childOutcomesByUniverse?: Readonly<Record<string, readonly bigint[]>>
	delayUniswapPoolReads?: boolean
	forkerZoltar?: Address
	historicalBlockErrors?: readonly string[]
	historicalBlockHashes?: Readonly<Record<string, `0x${string}`>>
	beforeLabelRead?: () => Promise<void>
	outcomeCount?: bigint
	outcomeLabelsByQuestion?: Readonly<Record<string, readonly string[]>>
	poolDeployments?: readonly {
		parent: Address
		priceFeed: Address
		questionId: bigint
		questionLedger: Address
		shareToken: Address
		universeId: bigint
	}[]
	questionIds?: readonly bigint[]
	routerFactory?: Address
	tokenTheoreticalSupplyAttoRep?: bigint
	tradingSecurityPoolFactory?: Address
	uniswapRouter?: Address
	uniswapRouterWeth?: Address
	uniswapPositionLiquidity?: bigint
	uniswapFactory?: Address
	universeTheoreticalSupplyAttoRep?: bigint
	uniswapPoolsByRep?: Readonly<Record<string, { initialized: boolean; liquidity: bigint; pool: Address }>>
}

export function fakeClient(anchorBlockNumber: bigint, blockHash = hash(99), graph: GraphOverrides = {}, poisonToken?: Address) {
	const balanceAddresses: Address[] = []
	const pinnedReads: Array<bigint | undefined> = []
	const contractReads: Array<{ args?: readonly AbiValue[]; functionName: string }> = []
	let requestedBlock: bigint | undefined
	const implementation = {
		async getBalance(parameters: { address: Address; blockNumber?: bigint }) {
			balanceAddresses.push(parameters.address)
			pinnedReads.push(parameters.blockNumber)
			return 10n
		},
		async getBlock(parameters: { blockNumber?: bigint }) {
			requestedBlock = parameters.blockNumber
			const number = parameters.blockNumber ?? anchorBlockNumber
			if (graph.historicalBlockErrors?.includes(number.toString()) === true) throw new Error(`Historical block ${number.toString()} unavailable`)
			return { baseFeePerGas: graph.baseFeePerGas === undefined ? 1n : graph.baseFeePerGas, hash: graph.historicalBlockHashes?.[number.toString()] ?? (number === anchorBlockNumber ? blockHash : hash(Number(number))), number, timestamp: 1_000n }
		},
		async getChainId() {
			return graph.chainId ?? 31337
		},
		async getCode(parameters: { address: Address; blockNumber?: bigint }) {
			pinnedReads.push(parameters.blockNumber)
			if (parameters.address === graph.uniswapRouter) return '0x01'
			if (parameters.address === graph.missingContract || graph.missingContracts?.includes(parameters.address) === true) return '0x'
			if ([address(2), address(3), address(4), address(5), address(6), address(7), address(8), address(9)].includes(parameters.address)) return '0x01'
			return graph.uniswapFactory !== undefined && parameters.address.toLowerCase() === graph.uniswapFactory.toLowerCase() ? '0x01' : '0x'
		},
		async readContract(parameters: { abi: Abi; address: Address; args?: readonly AbiValue[]; blockNumber?: bigint; functionName: string }) {
			pinnedReads.push(parameters.blockNumber)
			contractReads.push({ ...(parameters.args === undefined ? {} : { args: parameters.args }), functionName: parameters.functionName })
			if (graph.delayUniswapPoolReads === true && ['factory', 'fee', 'liquidity', 'slot0', 'token0', 'token1'].includes(parameters.functionName) && Object.values(graph.uniswapPoolsByRep ?? {}).some(candidate => candidate.pool.toLowerCase() === parameters.address.toLowerCase())) {
				await new Promise(resolve => setTimeout(resolve, 5))
			}
			if ((parameters.functionName === 'balanceOf' || parameters.functionName === 'allowance') && parameters.address !== undefined && poisonToken !== undefined && parameters.address.toLowerCase() === poisonToken.toLowerCase()) {
				throw new Error('Hostile token read reverted')
			}
			switch (parameters.functionName) {
				case 'zoltar':
					return graph.forkerZoltar ?? address(2)
				case 'securityPoolFactory':
					return graph.tradingSecurityPoolFactory ?? address(4)
				case 'WETH9':
					return graph.uniswapRouterWeth ?? address(7)
				case 'factory':
					if (parameters.address === graph.uniswapRouter) return graph.uniswapFactory
					return Object.values(graph.uniswapPoolsByRep ?? {}).some(candidate => candidate.pool.toLowerCase() === parameters.address.toLowerCase()) ? graph.uniswapFactory : (graph.routerFactory ?? address(8))
				case 'getPool': {
					const rep = parameters.args?.[0]
					if (typeof rep !== 'string') throw new Error('Uniswap REP token required')
					return graph.uniswapPoolsByRep?.[rep.toLowerCase()]?.pool ?? address(0)
				}
				case 'token0':
				case 'token1': {
					const entry = Object.entries(graph.uniswapPoolsByRep ?? {}).find(([, candidate]) => candidate.pool.toLowerCase() === parameters.address.toLowerCase())
					if (entry === undefined) throw new Error('Unknown Uniswap pool')
					return parameters.functionName === 'token0' ? getAddress(entry[0]) : address(7)
				}
				case 'fee':
					return 10_000n
				case 'feeGrowthGlobal0X128':
				case 'feeGrowthGlobal1X128':
					return graph.uniswapPositionLiquidity === undefined ? 0n : 1n << 128n
				case 'ticks':
					return [100n, 0n, 0n, 0n, 0n, 0n, 0, true]
				case 'positions':
					return graph.uniswapPositionLiquidity === undefined ? [0n, 0n, 0n, 0n, 0n] : [graph.uniswapPositionLiquidity, 0n, 0n, 3n, 4n]
				case 'slot0': {
					const entry = Object.values(graph.uniswapPoolsByRep ?? {}).find(candidate => candidate.pool.toLowerCase() === parameters.address.toLowerCase())
					return [entry?.initialized === true ? 1n << 96n : 0n, 0, 0, 0, 0, 0, true]
				}
				case 'liquidity':
					return Object.values(graph.uniswapPoolsByRep ?? {}).find(candidate => candidate.pool.toLowerCase() === parameters.address.toLowerCase())?.liquidity ?? 0n
				case 'universes': {
					const universeId = parameters.args?.[0]
					if (typeof universeId !== 'bigint') throw new Error('Universe ID required')
					return [0n, 0n, universeId, address(10 + Number(universeId)), 0n]
				}
				case 'getForkThresholdAttoRep':
					return 100n
				case 'getTotalTheoreticalSupply':
					return graph.tokenTheoreticalSupplyAttoRep ?? 1_000_000n
				case 'getUniverseTheoreticalSupplyAttoRep':
					return graph.universeTheoreticalSupplyAttoRep ?? 1_000_000n
				case 'forkBurnDivisor':
					return 5n
				case 'getChildUniverseId':
					return 88n
				case 'securityPoolOf':
					return graph.childPreparation?.shared ? address(90) : zeroAddress
				case 'getChildQuestionLedgerCoordinator':
					return graph.childPreparation?.ready ? address(91) : zeroAddress
				case 'getForkSchedule':
					return { phase: graph.childPreparation?.ready ? 1n : 0n, forkTime: 0n, choiceDeadline: 0n, activationDeadline: 0n }
				case 'getRepToken':
				case 'forkController':
				case 'reporters':
					return address(89)
				case 'question':
					return [{ balanceAttoRep: 0n, sourceGame: zeroAddress, finalAfter: 0, winnerHaircutPaidByFork: false }, false]
				case 'questionId':
					return 101n
				case 'getQuestionLedger':
					return graph.childPreparation?.ready ? address(93) : zeroAddress
				case 'sharedPriceFeeds':
					return graph.childPreparation?.ready ? address(94) : zeroAddress
				case 'getForkTime':
				case 'systemState':
				case 'getMigrationRepBalanceAttoRep':
				case 'securityPoolCount':
					return 0n
				case 'getDeployedChildUniverses': {
					const universeId = parameters.args?.[0]
					const start = parameters.args?.[1]
					const count = parameters.args?.[2]
					if (typeof universeId !== 'bigint' || typeof start !== 'bigint' || typeof count !== 'bigint') throw new Error('Child-universe page arguments required')
					const outcomes = [...(graph.childOutcomesByUniverse?.[universeId.toString()] ?? [])].slice(Number(start), Number(start + count))
					const childIds = outcomes.map(outcome => (universeId === 0n ? outcome : universeId * 100n + outcome))
					return [childIds, outcomes.map(forkingOutcomeIndex => ({ forkingOutcomeIndex }))]
				}
				case 'getQuestionCount':
					return BigInt(graph.questionIds?.length ?? 0)
				case 'getQuestions': {
					const start = parameters.args?.[0]
					const count = parameters.args?.[1]
					if (typeof start !== 'bigint' || typeof count !== 'bigint') throw new Error('Question page arguments required')
					return [...(graph.questionIds ?? [])].slice(Number(start), Number(start + count))
				}
				case 'questions':
					return ['Question', 'Description', 1_000n, 2_000n, 1n, 0n, 0n, '']
				case 'questionCreatedTimestamp':
					return 900n
				case 'getQuestionShape':
				case 'getOutcomeLabel': {
					const [questionId, index] = parameters.args ?? []
					if (typeof questionId !== 'bigint') throw new Error('Question ID required')
					const labels = graph.outcomeLabelsByQuestion?.[questionId.toString()] ?? ['Yes', 'No']
					if (parameters.functionName === 'getQuestionShape') return { outcomeCount: graph.outcomeCount ?? BigInt(labels.length) }
					if (typeof index !== 'bigint' || index < 1n || index > BigInt(labels.length)) throw new Error('Unexpected outcome index')
					await graph.beforeLabelRead?.()
					return labels[Number(index - 1n)]
				}
				case 'questionLedgerDeploymentCount':
					return BigInt(graph.poolDeployments?.length ?? 0)
				case 'questionLedgerDeploymentsRange': {
					const start = parameters.args?.[0]
					const count = parameters.args?.[1]
					if (typeof start !== 'bigint' || typeof count !== 'bigint') throw new Error('Pool-deployment page arguments required')
					return [...(graph.poolDeployments ?? [])].slice(Number(start), Number(start + count))
				}
				case 'escalationGame':
					return zeroAddress
				case 'balanceOf':
				case 'allowance':
					return 0n
				case 'tokenHolder':
					return 1n
				case 'availableMintCapacity':
				case 'internalAllowance':
					return 0n
				default:
					throw new Error(`Unexpected read ${parameters.functionName}`)
			}
		},
	}
	const client = new Proxy({} as ChaosReadClient, {
		get(_target, property) {
			const value = implementation[property as keyof typeof implementation]
			if (value === undefined) throw new Error(`Unexpected client method ${String(property)}`)
			return value
		},
	})
	return { balanceAddresses, client, contractReads, pinnedReads, requested: () => requestedBlock }
}
export interface RefundBackfillOverrides {
	auctionRefundAttoEth?: bigint
	auctionOpened?: boolean
	auctionOpeningError?: Error
	purchaseShares?: bigint
	sharedExposure?: bigint
	auctionFinalized?: boolean
	baseFeePerGas?: bigint
}
export function refundBackfillClient(_walletVaultRegistered = false, overrides: RefundBackfillOverrides = {}) {
	const pool = address(20)
	const coordinator = address(21)
	const shareToken = address(22)
	const collateralRepairAuction = address(23)
	const contractReads: string[] = []
	const baseFeePerGas = overrides.baseFeePerGas ?? 1n
	const base = fakeClient(10n, hash(10), {
		baseFeePerGas,
		poolDeployments: [
			{
				parent: address(0),
				priceFeed: coordinator,
				questionId: 101n,
				questionLedger: pool,
				shareToken,
				universeId: 0n,
			},
		],
		questionIds: [101n],
	})
	const implementation = {
		async simulateContract(parameters: { functionName: string; blockNumber?: bigint; args?: readonly AbiValue[] }) {
			expect(parameters.blockNumber).toBe(10n)
			if (parameters.functionName === 'open') {
				if (overrides.auctionOpeningError !== undefined) throw overrides.auctionOpeningError
				return { result: undefined }
			}
			if (parameters.functionName === 'claimRepairAuctionBids') {
				expect(parameters.args).toEqual([[1n]])
				return { result: [0n] }
			}
			expect(parameters.functionName).toBe('refundBid')
			expect(parameters.args?.[0]).toBe(1n)
			return { result: undefined }
		},
		async readContract(parameters: { abi: Abi; address: Address; args?: readonly AbiValue[]; blockNumber?: bigint; functionName: string; gasPrice?: bigint }) {
			contractReads.push(parameters.functionName)
			if (parameters.functionName === 'securityPoolTime') return 2000000000n
			// Geth evaluates BASEFEE as zero for eth_call without a nonzero fee.
			const callBaseFee = (parameters.gasPrice ?? 0n) === 0n ? 0n : baseFeePerGas
			switch (parameters.functionName) {
				case 'poolState':
				case 'ownerState':
					return refundCapitalState(parameters.functionName)
				case 'securityPoolCount':
					return 1n
				case 'securityPoolsRange':
					return [address(90)]
				case 'getRepToken':
					return address(10)
				case 'sharedPriceFeeds':
					return coordinator
				case 'securityPoolOf':
					return address(90)
				case 'getQuestionLedger':
					return pool
				case 'factory':
					return parameters.address === address(90) ? address(4) : address(8)
				case 'underwriterLedger':
				case 'capital':
					return address(91)
				case 'lens':
				case 'commitmentIndex':
					return address(92)
				case 'collateralCustody':
					return address(93)
				case 'claimLedger':
					return address(94)
				case 'forkController':
				case 'forkAuthority':
					return address(95)
				case 'securityPool':
					return parameters.address === address(92) ? address(91) : address(90)
				case 'repairAuctions':
					return collateralRepairAuction
				case 'ownerAccount':
					return [0n, 0n, 10000n, 0n]
				case 'totals':
					return [0n, 0n, 0n]
				case 'bids':
					return [address(1), false, false, 1n, 100n]
				case 'purchaseQuote':
					return 0n
				case 'attoSharesToRawCollateral':
					return parameters.args?.[0]
				case 'rawCollateralToAttoShares':
					return overrides.purchaseShares ?? 0n
				case 'opened':
					return overrides.auctionOpened ?? true
				case 'frozen':
				case 'importing':
				case 'forkChoiceExported':
				case 'isApprovedForAll':
					return false
				case 'securityMultiplierBps':
					return 10000n
				case 'acceptedPrice':
				case 'conservativePrice':
				case 'liquidationPrice':
				case 'openingConservativePrice':
					return 10n ** 18n
				case 'closesAt':
					return 2000n
				case 'repGrid':
				case 'lotRawCollateral':
				case 'minimumCollateralAttoRepPerLot':
					return 1n
				case 'acceptedExposureLimitRawCollateral':
				case 'maximumBidAttoRepPerLot':
				case 'maximumAdmissibleBidAttoRepPerLot':
					return 1000n
				case 'originUniverseId':
				case 'annualFeeBps':
				case 'minimumPurchaseFeeRawCollateral':
				case 'minimumCommitmentRawCollateral':
				case 'purchaseFeePeriod':
				case 'resolutionFeePeriod':
				case 'demandRawCollateral':
				case 'minimumOutcomeExchangeRate':
				case 'settlementRawCollateral':
				case 'lastSettlementSecurityPoolTime':
				case 'unclaimedRepairAuctionBids':
				case 'universeId':
				case 'systemState':
					return 0n
				case 'repToken':
				case 'reputationToken':
					return address(10)
				case 'shareToken':
					return shareToken
				case 'questionId':
					return 101n
				case 'escalationGame':
				case 'getPair':
					return address(0)
				case 'shareTokenSupplyAttoShares':
				case 'totalRepBackingUnits':
				case 'totalBadDebtAttoEth':
				case 'minimumVaultRepDepositAttoRep':
				case 'initialEscalationGameDepositAttoRep':
				case 'lastSettlementTimestamp':
				case 'priceValidUntil':
				case 'pendingReportId':
				case 'getQuestionOutcome':
				case 'additionalMintCapacityRawCollateral':
				case 'getVaultOpenInterestAttoEth':
				case 'vaultBadDebtAttoEth':
					return 0n
				case 'isPriceValid':
					return true
				case 'maxSettlementBaseFeeMultiplierBps':
					return 30_000n
				case 'getRequestPriceCostAttoEth':
					return overrides.sharedExposure === undefined ? 8n * callBaseFee + 101n : 392_002n * (callBaseFee + 1n) * 3n + 101n
				case 'vaultOperations':
					return address(70)
				case 'settlementTime':
					return 100n
				case 'lastPrice':
					return 10n ** 18n
				case 'aggregateExposureRawCollateral':
					expect(parameters.blockNumber).toBe(10n)
					expect(parameters.address).toBe(address(21))
					return overrides.sharedExposure ?? 0n
				case 'reportCallback':
					return address(79)
				case 'reportCandidates':
					expect(parameters.blockNumber).toBe(10n)
					expect(parameters.address).toBe(address(21))
					if (parameters.args?.[0] === 7n) return [address(87), 1n]
					return [parameters.args?.[0] === 6n ? address(86) : zeroAddress, 1n]
				case 'minimumReportCollateral':
					return 10_001n
				case 'minimumToken1ReportRawCollateral':
					return 10_001n + ((overrides.sharedExposure ?? 0n) + 99n) / 100n
				case 'gasConsumedOpenOracleReportPrice':
				case 'getSettlementCallbackGasLimit':
				case 'gasUnitsForOneDispute':
				case 'initialReportPriorityFeeAttoEthPerGas':
					return 1n
				case 'targetPriceErrorForDispute':
					return 1_000n
				case 'getVaultUnderwritingLimitRawCollateral':
				case 'minimumToken2ReportAttoRep':
					return 0n
				case 'openOracleSecurityMultiplierBps':
				case 'escalationHaltMultiplierBps':
				case 'statoblastSecurityMultiplierBps':
					return 10_000n
				case 'protocolFee':
				case 'feePercentage':
					return 0n
				case 'forkData':
					return [0n, address(0), 0n, 0n, 0n, 0n, 0n, 0n, false, false, 0n, 0n] as const
				case 'getOwnForkMigrationStatus':
					return [false, 0n, 0n, 0n, 0n] as const
				case 'getEscalationMigrationEntitlementStatus':
					return [false, 0n, [false, false, false]] as const
				case 'securityPoolFactory':
					return address(4)
				case 'questionForker':
					return address(5)
				case 'questionData':
					return address(3)
				case 'priceFeed':
					return coordinator
				case 'questionLedger':
					return pool
				case 'openOracle':
					return address(6)
				case 'collateralCustody':
					return address(79)
				case 'collateralToken':
				case 'weth':
					return address(7)
				case 'getPendingSettlementOperationIds':
					return []
				case 'auctionStarted':
				case 'minBidSizeAttoEth':
					return 1n
				case 'previewBid':
					return { bidder: address(1), filledLots: 1n, usedRawCollateral: 1n, principalAttoRep: 100n, refundRawCollateral: overrides.auctionRefundAttoEth ?? 1n }
				case 'finalized':
					return overrides.auctionFinalized ?? false
				default:
					return await Reflect.apply(base.client.readContract, base.client, [parameters])
			}
		},
	}
	const client = new Proxy({} as ChaosReadClient, {
		get(_target, property) {
			const override = implementation[property as keyof typeof implementation]
			return override ?? Reflect.get(base.client, property)
		},
	})
	return { client, contractReads, pool, collateralRepairAuction }
}
