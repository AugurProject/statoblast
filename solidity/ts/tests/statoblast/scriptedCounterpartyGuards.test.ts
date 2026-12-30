import { beforeAll, describe, expect, test } from 'bun:test'
import { decodeFunctionData, encodeAbiParameters, encodeDeployData, encodeFunctionData, parseAbiItem, parseAbiParameters, toFunctionSelector, type Address, type Hex } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_openOracle_OpenOracle_OpenOracle as oracleArtifact,
	statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact,
	statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as forkArtifact,
	test_statoblast_CollateralTestToken_CollateralTestToken as tokenArtifact,
	test_statoblast_ScriptedCallTarget_ScriptedCallTarget as scriptArtifact,
	test_statoblast_SecurityPoolSettlementHarness_SecurityPoolSettlementHarness as settlementArtifact,
} from '../../types/contractArtifact'
import { boundCloneInitCode, deployClaimLedger, deployForkCoordinator, deploySettlement, priceFeedCloneBindings } from '../../testSupport/boundClones'
import { deployContract } from '../../testSupport/deployContract'
import { useIsolatedAnvilNode } from '../../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { MAX_UINT256, TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { setupTestAccounts } from '../../testSupport/simulator/utils/utilities'

type ScriptedCall = { target: Address; value: bigint; data: Hex }

/**
 * These guards stop a counterparty that canonical modules never are: a security pool, capital ledger or oracle
 * that calls back mid-operation. One scripted contract therefore plays every counterparty of a real module.
 */
describe('Statoblast: guards against a re-entering counterparty', () => {
	const { getAnvilWindowEthereum, setBaselineSnapshot } = useIsolatedAnvilNode()
	const universe = 0n
	const uint = (...values: bigint[]) =>
		encodeAbiParameters(
			values.map(() => ({ type: 'uint256' })),
			values,
		)
	let client: WriteClient
	let script: Address

	const respond = (signature: string, response: Hex) => writeContractAndWait(client, () => client.writeContract({ abi: scriptArtifact.abi, address: script, functionName: 'setResponse', args: [toFunctionSelector(parseAbiItem(`function ${signature}`)), response] }))
	const respondWithScript = async (...signatures: string[]) => {
		for (const signature of signatures) await respond(signature, uint(BigInt(script)))
	}
	const execute = (target: Address, data: Hex) => writeContractAndWait(client, () => client.writeContract({ abi: scriptArtifact.abi, address: script, functionName: 'execute', args: [target, data] }))
	const reenterDuring = (signature: string, calls: ScriptedCall[]) => writeContractAndWait(client, () => client.writeContract({ abi: scriptArtifact.abi, address: script, functionName: 'reenterOnce', args: [toFunctionSelector(parseAbiItem(`function ${signature}`)), calls] }))
	/** The revert string of the re-entering call, or `undefined` when it went through. */
	const reentryError = async () => {
		const read = { abi: scriptArtifact.abi, address: script } as const
		expect(await client.readContract({ ...read, functionName: 'reentered' })).toBe(true)
		if (await client.readContract({ ...read, functionName: 'reentrySucceeded' })) return undefined
		return await client.readContract({ ...read, functionName: 'reentryRevertReason' })
	}
	const deployToken = () => deployContract(client, encodeDeployData({ abi: tokenArtifact.abi, bytecode: `0x${tokenArtifact.evm.bytecode.object}`, args: [18] }))
	const mintTokens = (token: Address, recipient: Address, amount: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: tokenArtifact.abi, address: token, functionName: 'mint', args: [recipient, amount] }))

	beforeAll(async () => {
		const ethereum = getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		await ethereum.advanceTime(1_000_000n)
		client = createWriteClient(ethereum, TEST_ADDRESSES[0])
		script = await deployContract(client, `0x${scriptArtifact.evm.bytecode.object}`)
		await ethereum.setBalance(script, 10n ** 20n)
		await setBaselineSnapshot()
	})

	test('settlement custody refuses a redemption while the security pool is executing a purchase', async () => {
		const token = await deployToken()
		const custody = await deploySettlement(client, script, token)
		const claimLedger = await deployClaimLedger(client, custody, 1n, 1)
		const cash = 100n
		const recipient = createWriteClient(getAnvilWindowEthereum(), TEST_ADDRESSES[1]).account.address
		const redeemed = () => client.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [recipient] })
		const question = client.account.address
		await respondWithScript('underwriterLedger(uint256)', 'forkController()')
		await respond('securityPoolTime(uint256)', uint(0n))
		await mintTokens(token, custody, cash)
		await execute(custody, encodeFunctionData({ abi: settlementArtifact.abi, functionName: 'initialize', args: [claimLedger, universe, 0n] }))
		await execute(custody, encodeFunctionData({ abi: settlementArtifact.abi, functionName: 'registerQuestion', args: [question, universe, 1n] }))
		await execute(custody, encodeFunctionData({ abi: settlementArtifact.abi, functionName: 'mint', args: [question, cash, 0n] }))
		const redeem = () => writeContractAndWait(client, () => client.writeContract({ abi: settlementArtifact.abi, address: custody, functionName: 'redeemQuestionSettlement', args: [recipient, cash] }))

		await respond('purchaseActive()', uint(1n))
		await expect(redeem()).rejects.toThrow('Settlement operation active')
		expect(await redeemed()).toBe(0n)
		await respond('purchaseActive()', uint(0n))
		await redeem()
		expect(await redeemed()).toBe(cash)
	})

	test('the fork coordinator refuses a second operation while the underwriter ledger freezes', async () => {
		const coordinator = await deployForkCoordinator(client, script, script, universe)
		await respondWithScript('underwriterLedger(uint256)', 'collateralCustody()', 'reporters()')
		await respond('getForkTime(uint256)', uint(1n))
		await respond('freeze()', uint(7n, 5n))
		await respond('sealUniverse(uint256,uint48)', uint(3n, 2n))
		await execute(coordinator, encodeFunctionData({ abi: forkArtifact.abi, functionName: 'activateOrigin' }))
		const freeze = { abi: forkArtifact.abi, functionName: 'freeze', args: [universe] } as const
		await reenterDuring('freeze()', [{ target: coordinator, value: 0n, data: encodeFunctionData(freeze) }])

		await writeContractAndWait(client, () => client.writeContract({ ...freeze, address: coordinator }))
		expect(await reentryError()).toBe('Fork operation active')
		const [pledged, commitment, fundedCollateral, claimUnits, , frozen] = await client.readContract({ abi: forkArtifact.abi, address: coordinator, functionName: 'forks', args: [universe] })
		expect([pledged, commitment, fundedCollateral, claimUnits, frozen]).toEqual([7n, 5n, 3n, 2n, true])
	})

	describe('price feed', () => {
		const price = 10n ** 18n
		const settlementTime = 480n
		const minimumReport = 1n
		const storedGame = parseAbiParameters('uint128, uint128, address, uint48, uint48, address, uint48, uint48, uint128, address, uint96, address, uint24, uint24, uint24, uint16, address, uint32, uint24, uint8')
		const oracleFunction = (name: string) => {
			const item = oracleArtifact.abi.find(entry => entry.type === 'function' && entry.name === name)
			if (item?.type !== 'function') throw new Error(`OpenOracle has no function ${name}`)
			return toFunctionSelector(item)
		}

		/** A feed whose oracle, security pool and capital ledger are all the scripted contract, which also sponsors its reports. */
		async function deployFeed(escalationHaltMultiplierBps: bigint, exposure: bigint) {
			const [collateral, rep] = [await deployToken(), await deployToken()]
			const implementation = await deployContract(client, encodeDeployData({ abi: feedArtifact.abi, bytecode: `0x${feedArtifact.evm.bytecode.object}`, args: [script, script, 1_000_000n, settlementTime, 0n, 0n, 0n, 200n, script, escalationHaltMultiplierBps, 20_000n] }))
			const feed = await deployContract(client, boundCloneInitCode(implementation, priceFeedCloneBindings({ securityPool: script, universeId: universe, repToken: rep })))
			await respondWithScript('forkController()', 'underwriterLedger(uint256)')
			await respond('isPriceReportingOpen(uint256)', uint(1n))
			await respond('initialReportPriorityFeeAttoEthPerGas()', uint(0n))
			await respond('minimumReportCollateral()', uint(minimumReport))
			await respond('collateralToken()', uint(BigInt(collateral)))
			await respond('oracleExposure(uint256)', uint(exposure))
			await respond('oracleRepExposure(uint256)', uint(0n))
			for (const token of [collateral, rep]) {
				await mintTokens(token, script, 10n ** 24n)
				await execute(token, encodeFunctionData({ abi: tokenArtifact.abi, functionName: 'approve', args: [feed, MAX_UINT256] }))
			}
			return feed
		}
		const oracleReturnsReport = (reportId: bigint): ScriptedCall => ({ target: script, value: 0n, data: encodeFunctionData({ abi: scriptArtifact.abi, functionName: 'setResponse', args: [oracleFunction('report'), uint(reportId)] }) })
		const send = ({ target, value, data }: ScriptedCall) => writeContractAndWait(client, () => client.writeContract({ abi: scriptArtifact.abi, address: script, functionName: 'execute', args: [target, data], value }))

		test('refuses to complete another report while the capital ledger accepts a price', async () => {
			const feed = await deployFeed(100_000n, 0n)
			const amount = 1_000n
			const bounty = 10n ** 18n
			const request: ScriptedCall = { target: feed, value: bounty, data: encodeFunctionData({ abi: feedArtifact.abi, functionName: 'requestSecurityPoolPrice', args: [price, amount, bounty, MAX_UINT256] }) }
			const recover = (reportId: bigint) => encodeFunctionData({ abi: feedArtifact.abi, functionName: 'recoverReport', args: [reportId] })
			const now = (await client.getBlock()).timestamp
			// The oracle claims that every report settled at the end of its challenge period.
			await writeContractAndWait(client, () =>
				client.writeContract({
					abi: scriptArtifact.abi,
					address: script,
					functionName: 'setResponse',
					args: [oracleFunction('storedGame'), encodeAbiParameters(storedGame, [amount, amount, script, Number(now - settlementTime), Number(now), script, 0, Number(settlementTime), 0n, script, 0n, script, 1, 0, 0, 200, script, 0, 0, 0])],
				}),
			)
			await send(oracleReturnsReport(1n))
			await send(request)
			await reenterDuring('acceptPrice(uint256,uint48,uint256,uint256,address,uint256)', [oracleReturnsReport(2n), request, { target: feed, value: 0n, data: recover(2n) }])

			await writeContractAndWait(client, () => client.sendTransaction({ to: feed, data: recover(1n) }))
			expect(await reentryError()).toBe('Report processing active')
			const outcome = (reportId: bigint) => client.readContract({ abi: feedArtifact.abi, address: feed, functionName: 'reportOutcome', args: [reportId] })
			expect([await outcome(1n), await outcome(2n)]).toEqual([1n, 0n])
			// Once the first report is complete, the second one can be recovered.
			await writeContractAndWait(client, () => client.sendTransaction({ to: feed, data: recover(2n) }))
			expect(await outcome(2n)).toBe(1n)
		})

		test('rounds the exposure escalation halt up to cover the last raw unit of exposure', async () => {
			const exposure = 1_000_001n
			// A halt multiplier below one hundred percent leaves the exposure rule in charge.
			const feed = await deployFeed(5_000n, exposure)
			const amount = await client.readContract({ abi: feedArtifact.abi, address: feed, functionName: 'minimumToken1ReportRawCollateral' })
			const bounty = 10n ** 18n
			const halt = 10_001n
			expect(halt * 100n).toBeGreaterThanOrEqual(exposure)
			expect((halt - 1n) * 100n).toBeLessThan(exposure)
			await send(oracleReturnsReport(1n))
			await writeContractAndWait(client, () => client.writeContract({ abi: scriptArtifact.abi, address: script, functionName: 'recordNext', args: [oracleFunction('report')] }))
			await send({ target: feed, value: bounty, data: encodeFunctionData({ abi: feedArtifact.abi, functionName: 'requestSecurityPoolPrice', args: [price, amount, bounty, MAX_UINT256] }) })
			const submitted = decodeFunctionData({ abi: oracleArtifact.abi, data: await client.readContract({ abi: scriptArtifact.abi, address: script, functionName: 'recordedCall' }) })
			if (submitted.functionName !== 'report') throw new Error('The feed submitted no report')
			expect(submitted.args[0].escalationHalt).toBe(halt)
		})
	})
})
