import { getShareId } from '@zoltar/statoblast-shared/statoblast/shareToken'
import { describe, expect, test } from 'bun:test'
import { encodeDeployData, type Abi, maxUint256 } from '@zoltar/core-shared/evm/ethereum'
import { encodeReceiveRequest } from '@zoltar/trading-shared/trading/receiveRequest'
import { deployContract } from '../../testSupport/deployContract'
import { getInfraContractAddresses } from '../../testSupport/simulator/utils/contracts/deployStatoblast'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { forkUniverse, getZoltarAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { approveToken } from '../../testSupport/simulator/utils/utilities'
import { addressString } from '../../testSupport/simulator/utils/bigint'
import { GENESIS_REPUTATION_TOKEN } from '../../testSupport/simulator/utils/constants'
import {
	trading_TwoWayConstantProductFactory_TwoWayConstantProductFactory as factoryArtifact,
	trading_TwoWayConstantProductRouter_TwoWayConstantProductRouter as routerArtifact,
	trading_TwoWayConstantProductPair_TwoWayConstantProductPair as pairArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as forkArtifact,
	statoblast_tokens_ShareToken_ShareToken as sharesArtifact,
} from '../../types/contractArtifact'
import { createE2E } from '../forkLifecycleHarness'
import { manipulatePriceOracle } from '../../testSupport/simulator/utils/contracts/statoblastTestUtils'
import { unit, useSecurityPoolFixture } from '../statoblast/securityPoolFixture'

const erc20Abi = [
	{ type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'owner', type: 'address' }], outputs: [{ type: 'uint256' }] },
	{
		type: 'function',
		name: 'allowance',
		stateMutability: 'view',
		inputs: [
			{ name: 'owner', type: 'address' },
			{ name: 'spender', type: 'address' },
		],
		outputs: [{ type: 'uint256' }],
	},
] as const satisfies Abi

const zoltarForkAbi = [
	{
		type: 'function',
		name: 'getChildUniverseId',
		stateMutability: 'pure',
		inputs: [
			{ name: 'universeId', type: 'uint256' },
			{ name: 'outcomeIndex', type: 'uint256' },
		],
		outputs: [{ type: 'uint256' }],
	},
] as const satisfies Abi

// The router quotes the purchase fee itself, wraps `cash + fee`, and approves the security pool
// services for that amount. The services contract re-quotes inside the purchase. If the two quotes ever
// differed, wrapped collateral and an allowance would strand in the router, which has no sweep. The existing
// suite only asserts the router's native ETH balance, so this pins the wrapped-collateral side across fee accrual.
describe('router keeps no wrapped collateral or services allowance', () => {
	const fixture = useSecurityPoolFixture()

	test('entries, liquidity additions, and exits across irregular fee accrual leave the router empty', async () => {
		await fixture.prepare()
		const owner = fixture.owner()
		const account = owner.account.address
		const native = fixture.poolFor(fixture.base.questionId)
		const factory = await deployContract(owner, encodeDeployData({ abi: factoryArtifact.abi, bytecode: `0x${factoryArtifact.evm.bytecode.object}`, args: [getInfraContractAddresses().securityPoolFactory, 30n] }))
		const router = await deployContract(owner, encodeDeployData({ abi: routerArtifact.abi, bytecode: `0x${routerArtifact.evm.bytecode.object}`, args: [factory] }))
		const collateral = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralToken' })
		const services = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
		const deadline = fixture.base.questionData.endTime - 1n
		const universeId = fixture.base.genesisUniverse
		const ids = [getShareId(universeId, 0), getShareId(universeId, 1), getShareId(universeId, 2)] as const
		const expectEmptyRouter = async () => {
			expect(await owner.getBalance({ address: router })).toBe(0n)
			expect(await owner.readContract({ abi: erc20Abi, address: collateral, functionName: 'balanceOf', args: [router] })).toBe(0n)
			expect(await owner.readContract({ abi: erc20Abi, address: collateral, functionName: 'allowance', args: [router, services] })).toBe(0n)
			for (const id of ids) expect(await owner.readContract({ abi: sharesArtifact.abi, address: native.shareToken, functionName: 'balanceOf', args: [router, id] })).toBe(0n)
		}
		const advance = async (seconds: bigint) => {
			await fixture.base.mockWindow.setTime((await fixture.base.mockWindow.getTime()) + seconds)
			// Minting capacity is zero while the oracle price is stale.
			await fixture.refreshPrice()
			await fixture.base.mockWindow.advanceTime(17n)
		}

		await writeContractAndWait(owner, () => owner.writeContract({ abi: routerArtifact.abi, address: router, functionName: 'provideLiquidity', args: [native.questionLedger, unit, 6_300n, maxUint256, maxUint256, 0n, 0n, 1n, account, deadline, 2n * unit], value: 2n * unit }))
		await expectEmptyRouter()
		const pair = await owner.readContract({ abi: factoryArtifact.abi, address: factory, functionName: 'getPair', args: [native.questionLedger] })

		for (const [elapsed, cash] of [
			[17n, 5n * unit + 1n],
			[3_601n, 8n * unit + 1n],
			[86_399n, 12n * unit + 13n],
			[1n, 1_000_003n],
		] as const) {
			await advance(elapsed)
			const entry = { abi: routerArtifact.abi, address: router, functionName: 'enterPosition' as const, args: [pair, cash, 1, 1n, account, deadline, 2n * cash + unit] as const, value: 2n * cash + unit }
			const quote = await owner.simulateContract(entry)
			await writeContractAndWait(owner, () => owner.writeContract(entry))
			await expectEmptyRouter()

			await advance(elapsed + 5n)
			await writeContractAndWait(owner, () => owner.writeContract({ abi: routerArtifact.abi, address: router, functionName: 'provideLiquidity', args: [native.questionLedger, cash, 0n, 2n ** 256n - 1n, 2n ** 256n - 1n, 0n, 0n, 1n, account, deadline, 2n * cash + unit], value: 2n * cash + unit }))
			await expectEmptyRouter()

			const exitAmount = quote.result.completeSetShares / 3n
			const exitData = encodeReceiveRequest([3, 0, native.questionLedger, pair, 1, exitAmount, quote.result.totalLongShares, 0n, account, account, deadline])
			await writeContractAndWait(owner, () => owner.writeContract({ abi: sharesArtifact.abi, address: native.shareToken, functionName: 'safeBatchTransferFrom', args: [account, router, [ids[0], ids[1]], [exitAmount, quote.result.totalLongShares], exitData] }))
			await expectEmptyRouter()
		}
	})
})

// The pair cannot call ShareToken.migrate, so LP claims on a forked universe survive only if
// withdrawn source shares stay transferable out of the pair and migratable by the LP afterwards.
describe('LP claims survive a universe fork', () => {
	const securityPool = useSecurityPoolFixture({ annualFeeBps: 0n, minimumPurchaseFeeRawCollateral: 0n })
	const fixture = securityPool.base

	test('a live child market trades on the shared token without moving parent reserves', async () => {
		await securityPool.prepare()
		const client = fixture.client
		const account = client.account.address
		const native = securityPool.poolFor(securityPool.secondQuestionId)
		const factory = await deployContract(client, encodeDeployData({ abi: factoryArtifact.abi, bytecode: `0x${factoryArtifact.evm.bytecode.object}`, args: [getInfraContractAddresses().securityPoolFactory, 30n] }))
		const router = await deployContract(client, encodeDeployData({ abi: routerArtifact.abi, bytecode: `0x${routerArtifact.evm.bytecode.object}`, args: [factory] }))
		const e2e = createE2E(securityPool)
		const provide = async (ledger: typeof native.questionLedger) => {
			await writeContractAndWait(client, () => client.writeContract({ abi: routerArtifact.abi, address: router, functionName: 'provideLiquidity', args: [ledger, 10n * unit, 5_000n, maxUint256, maxUint256, 0n, 0n, 1n, account, maxUint256, 10n * unit], value: 10n * unit }))
			return client.readContract({ abi: factoryArtifact.abi, address: factory, functionName: 'getPair', args: [ledger] })
		}
		const parent = await provide(native.questionLedger)
		await securityPool.mint(unit, securityPool.secondQuestionId, { sender: client })
		const reserves = () => client.readContract({ abi: pairArtifact.abi, address: parent, functionName: 'getReserves' })
		const before = await reserves()
		const { forks, forkTime, child } = await securityPool.forkAndStartYesBranch(() => e2e.migrateWalletRep(client, fixture.genesisUniverse, 200n * unit, [1]))
		await fixture.mockWindow.setTime(forkTime + 63n * 86_400n)
		await writeContractAndWait(client, () => client.writeContract({ abi: forkArtifact.abi, address: forks, functionName: 'activateBranch', args: [child] }))
		await writeContractAndWait(client, () => client.writeContract({ ...e2e.forker(), functionName: 'materialize', args: [native.questionLedger, child, true] }))
		const pool = { abi: securityPoolArtifact.abi, address: securityPool.securityPool }
		const ledger = await client.readContract({ ...pool, functionName: 'getQuestionLedger', args: [securityPool.secondQuestionId, child] })
		const feed = await client.readContract({ ...pool, functionName: 'priceFeed', args: [child] })
		await manipulatePriceOracle(client, fixture.mockWindow, feed, unit, 100n * unit)
		const pair = await provide(ledger)
		expect(pair).not.toBe(parent)
		const token = { abi: sharesArtifact.abi, address: native.shareToken }
		const ids = [getShareId(child, 0), getShareId(child, 1), getShareId(child, 2)] as const
		for (const side of [1, 2] as const) {
			const entry = { abi: routerArtifact.abi, address: router, functionName: 'enterPosition', args: [pair, unit, side, 1n, account, maxUint256, unit], value: unit } as const
			const { result } = await client.simulateContract(entry)
			await writeContractAndWait(client, () => client.writeContract(entry))
			const amount = result.completeSetShares / 3n
			const data = encodeReceiveRequest([3, 0, ledger, pair, side, amount, result.totalLongShares, 0n, account, account, maxUint256])
			await writeContractAndWait(client, () => client.writeContract({ ...token, functionName: 'safeBatchTransferFrom', args: [account, router, [ids[0], ids[side]], [amount, result.totalLongShares], data] }))
			expect(await reserves()).toEqual(before)
			expect(await client.getBalance({ address: router })).toBe(0n)
			for (const id of ids) expect(await client.readContract({ ...token, functionName: 'balanceOf', args: [router, id] })).toBe(0n)
		}
		const custody = await client.readContract({ ...pool, functionName: 'collateralCustody' })
		await approveToken(client, await client.readContract({ ...pool, functionName: 'collateralToken' }), custody)
		await writeContractAndWait(client, () => client.writeContract({ ...pool, functionName: 'createCompleteSet', args: [child, securityPool.secondQuestionId, unit, account, unit, 0n] }))
		const redeem = encodeReceiveRequest([3, 1, ledger, pair, 3, unit, 0n, 0n, account, account, maxUint256])
		const parentIds = ids.map((_, outcome) => getShareId(fixture.genesisUniverse, outcome))
		await expect(client.simulateContract({ ...token, functionName: 'safeBatchTransferFrom', args: [account, router, parentIds, [unit, unit, unit], redeem] })).rejects.toThrow('ERC1155: receiver rejected tokens during batch-transfer acceptance check')
		await writeContractAndWait(client, () => client.writeContract({ ...token, functionName: 'safeBatchTransferFrom', args: [account, router, ids, [unit, unit, unit], redeem] }))
		expect(await reserves()).toEqual(before)
		expect(await client.getBalance({ address: router })).toBe(0n)
		for (const id of [...ids, ...parentIds]) expect(await client.readContract({ ...token, functionName: 'balanceOf', args: [router, id] })).toBe(0n)
	})

	test('an LP withdraws source shares after the fork and materializes them in a child universe', async () => {
		await securityPool.prepare()
		const client = fixture.client
		const account = client.account.address
		const native = securityPool.poolFor(fixture.questionId)
		const factory = await deployContract(client, encodeDeployData({ abi: factoryArtifact.abi, bytecode: `0x${factoryArtifact.evm.bytecode.object}`, args: [getInfraContractAddresses().securityPoolFactory, 30n] }))
		const router = await deployContract(client, encodeDeployData({ abi: routerArtifact.abi, bytecode: `0x${routerArtifact.evm.bytecode.object}`, args: [factory] }))
		const deadline = fixture.questionData.endTime - 1n
		const amount = 1_000_000n
		await writeContractAndWait(client, () => client.writeContract({ abi: routerArtifact.abi, address: router, functionName: 'provideLiquidity', args: [native.questionLedger, amount, 5_000n, maxUint256, maxUint256, 0n, 0n, 1n, account, deadline, amount], value: amount }))
		const pair = await client.readContract({ abi: factoryArtifact.abi, address: factory, functionName: 'getPair', args: [native.questionLedger] })
		const universeId = fixture.genesisUniverse
		const yesId = getShareId(universeId, 1)
		const balance = async (owner: `0x${string}`, id: bigint) => await client.readContract({ abi: sharesArtifact.abi, address: native.shareToken, functionName: 'balanceOf', args: [owner, id] })

		await fixture.mockWindow.setTime(fixture.questionData.endTime + 1n)
		await approveToken(client, addressString(GENESIS_REPUTATION_TOKEN), getZoltarAddress())
		await forkUniverse(client, universeId, fixture.questionId)
		expect(await client.readContract({ abi: pairArtifact.abi, address: pair, functionName: 'tradingStatus' })).toBe(1n)

		const pairYesBefore = await balance(pair, yesId)
		const [yesReserve] = await client.readContract({ abi: pairArtifact.abi, address: pair, functionName: 'getReserves' })
		expect(pairYesBefore).toBe(yesReserve)

		const accountYesBefore = await balance(account, yesId)
		const liquidity = await client.readContract({ abi: pairArtifact.abi, address: pair, functionName: 'balanceOf', args: [account] })
		await writeContractAndWait(client, () => client.writeContract({ abi: pairArtifact.abi, address: pair, functionName: 'removeLiquidity', args: [liquidity, 1n, 1n, account, 10n ** 12n] }))
		const withdrawnYes = (await balance(account, yesId)) - accountYesBefore
		expect(withdrawnYes).toBeGreaterThan(0n)
		// Only the 1,000-unit minimum-liquidity lock stays behind.
		expect(await balance(pair, yesId)).toBe(pairYesBefore - withdrawnYes)
		expect(await balance(pair, yesId)).toBeLessThanOrEqual(1_000n)

		const forks = await client.readContract({ abi: securityPoolArtifact.abi, address: securityPool.securityPool, functionName: 'forkController' })
		const activationDeadline = (await client.readContract({ abi: forkArtifact.abi, address: forks, functionName: 'getForkSchedule', args: [universeId] })).activationDeadline
		expect(activationDeadline).toBeGreaterThan(0n)
		await fixture.mockWindow.setTime(activationDeadline + 1n)
		// Prepare, start and activate the branch separately, as the production fork workflow does;
		// share migration only materializes the question in an active branch.
		const childUniverse = await client.readContract({ abi: zoltarForkAbi, address: getZoltarAddress(), functionName: 'getChildUniverseId', args: [universeId, 1n] })
		await writeContractAndWait(client, () => client.writeContract({ abi: forkArtifact.abi, address: forks, functionName: 'prepareBranch', args: [universeId, 1n] }))
		await writeContractAndWait(client, () => client.writeContract({ abi: forkArtifact.abi, address: forks, functionName: 'startBranch', args: [universeId, 1n] }))
		await writeContractAndWait(client, () => client.writeContract({ abi: forkArtifact.abi, address: forks, functionName: 'activateBranch', args: [childUniverse] }))
		const coordinator = { abi: forkArtifact.abi, address: forks }
		const { inheritedTime: inherited, activatedAt } = await client.readContract({ ...coordinator, functionName: 'getBranchStatus', args: [childUniverse] })
		expect(activatedAt).toBe((await client.getBlock()).timestamp)
		expect(await client.readContract({ ...coordinator, functionName: 'securityPoolTime', args: [childUniverse] })).toBe(inherited + 1n)
		expect(await client.readContract({ ...coordinator, functionName: 'securityPoolTimeForNative', args: [childUniverse, activatedAt - 1n] })).toBe(inherited)
		await writeContractAndWait(client, () => client.writeContract({ abi: sharesArtifact.abi, address: native.shareToken, functionName: 'migrate', args: [universeId, 1, [1n]] }))
		expect(await balance(account, getShareId(childUniverse, 1))).toBe(await balance(account, yesId))
		expect(await client.readContract({ ...coordinator, functionName: 'securityPoolTimeForNative', args: [childUniverse, activatedAt] })).toBe(inherited + 1n)
		const childLedger = await client.readContract({ abi: sharesArtifact.abi, address: native.shareToken, functionName: 'canonicalQuestionLedgerByUniverse', args: [childUniverse] })
		await writeContractAndWait(client, () => client.writeContract({ abi: factoryArtifact.abi, address: factory, functionName: 'createPair', args: [childLedger] }))
		const childPair = await client.readContract({ abi: factoryArtifact.abi, address: factory, functionName: 'getPair', args: [childLedger] })
		expect(childPair).not.toBe(pair)
		const market = { abi: pairArtifact.abi, address: childPair }
		expect(await client.readContract({ ...market, functionName: 'universeId' })).toBe(childUniverse)
		expect(await client.readContract({ ...market, functionName: 'yesTokenId' })).toBe(getShareId(childUniverse, 1))
		await expect(client.simulateContract({ ...market, functionName: 'initialize', args: [amount, amount, 1n, account, maxUint256] })).rejects.toThrow('Question ended')
	})
})
