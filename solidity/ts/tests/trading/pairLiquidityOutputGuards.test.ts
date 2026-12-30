import { beforeAll, describe, expect, test } from 'bun:test'
import { getShareId } from '@zoltar/statoblast-shared/statoblast/shareToken'
import { encodeDeployData, type Abi, type Address } from '@zoltar/core-shared/evm/ethereum'
import { deployContract } from '../../testSupport/deployContract'
import { useIsolatedAnvilNode } from '../../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { setupTestAccounts } from '../../testSupport/simulator/utils/utilities'
import {
	trading_test_TradingProtocolMocks_TradingMockCoreFactory as coreFactoryArtifact,
	trading_test_TradingProtocolMocks_TradingMockForker as forkerArtifact,
	trading_test_TradingProtocolMocks_TradingMockQuestionData as questionDataArtifact,
	trading_test_TradingProtocolMocks_TradingMockQuestionLedger as ledgerArtifact,
	trading_test_TradingProtocolMocks_TradingMockShareToken as shareTokenArtifact,
	trading_test_TradingProtocolMocks_TradingMockZoltar as zoltarArtifact,
	trading_TwoWayConstantProductFactory_TwoWayConstantProductFactory as factoryArtifact,
	trading_TwoWayConstantProductPair_TwoWayConstantProductPair as pairArtifact,
} from '../../types/contractArtifact'

const universe = 17n
const question = 91n
const deadline = 10n ** 12n

describe('two-way pair: liquidity that rounds to zero', () => {
	const { getAnvilWindowEthereum, setBaselineSnapshot } = useIsolatedAnvilNode()
	let client: WriteClient
	let account: Address
	let shareToken: Address
	let pair: Address

	const deploy = (artifact: Readonly<{ abi: Abi; evm: Readonly<{ bytecode: Readonly<{ object: string }> }> }>, args: readonly unknown[] = []) => deployContract(client, encodeDeployData({ abi: artifact.abi, bytecode: `0x${artifact.evm.bytecode.object}`, args }))
	const shares = (holder: Address, outcome: 1 | 2) => client.readContract({ abi: shareTokenArtifact.abi, address: shareToken, functionName: 'balanceOf', args: [holder, getShareId(universe, outcome)] })
	const liquidity = () => client.readContract({ abi: pairArtifact.abi, address: pair, functionName: 'balanceOf', args: [account] })

	beforeAll(async () => {
		const ethereum = getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		client = createWriteClient(ethereum, TEST_ADDRESSES[0])
		account = client.account.address
		const zoltar = await deploy(zoltarArtifact)
		const questionData = await deploy(questionDataArtifact)
		const forker = await deploy(forkerArtifact)
		shareToken = await deploy(shareTokenArtifact)
		const coreFactory = await deploy(coreFactoryArtifact)
		const ledger = await deploy(ledgerArtifact, [shareToken, coreFactory, zoltar, questionData, forker, universe, question, 10n ** 18n])
		await writeContractAndWait(client, () => client.writeContract({ abi: forkerArtifact.abi, address: forker, functionName: 'setQuestionOutcome', args: [ledger, 3] }))
		await writeContractAndWait(client, () => client.writeContract({ abi: coreFactoryArtifact.abi, address: coreFactory, functionName: 'setSecurityPool', args: [ledger, ledger] }))
		await writeContractAndWait(client, () => client.writeContract({ abi: questionDataArtifact.abi, address: questionData, functionName: 'setEndTime', args: [question, deadline] }))
		const factory = await deploy(factoryArtifact, [coreFactory, 30n])
		await writeContractAndWait(client, () => client.writeContract({ abi: factoryArtifact.abi, address: factory, functionName: 'createPair', args: [ledger] }))
		pair = await client.readContract({ abi: factoryArtifact.abi, address: factory, functionName: 'getPair', args: [ledger] })
		await writeContractAndWait(client, () => client.writeContract({ abi: shareTokenArtifact.abi, address: shareToken, functionName: 'setApprovalForAll', args: [pair, true] }))
		for (const outcome of [1, 2] as const) await writeContractAndWait(client, () => client.writeContract({ abi: shareTokenArtifact.abi, address: shareToken, functionName: 'mint', args: [account, getShareId(universe, outcome), 10_000n] }))
		// The pool opens with 1_001 of each share: 1_000 locked liquidity units and one that belongs to the account.
		await writeContractAndWait(client, () => client.writeContract({ abi: pairArtifact.abi, address: pair, functionName: 'initialize', args: [1_001n, 1_001n, 1n, account, deadline] }))
		await setBaselineSnapshot()
	})

	test('a dust position pays only NO when its YES share rounds to zero', async () => {
		await writeContractAndWait(client, () => client.writeContract({ abi: pairArtifact.abi, address: pair, functionName: 'swapExactInput', args: [false, 2_000n, 1n, account, deadline] }))
		const [yesReserve, noReserve] = await client.readContract({ abi: pairArtifact.abi, address: pair, functionName: 'getReserves' })
		expect(yesReserve).toBeLessThan(1_001n)
		const recipient = createWriteClient(getAnvilWindowEthereum(), TEST_ADDRESSES[1]).account.address
		await writeContractAndWait(client, () => client.writeContract({ abi: pairArtifact.abi, address: pair, functionName: 'removeLiquidity', args: [1n, 0n, 0n, recipient, deadline] }))
		expect([await shares(recipient, 1), await shares(recipient, 2)]).toEqual([0n, noReserve / 1_001n])
		expect(await shares(recipient, 2)).toBeGreaterThan(0n)
		expect(await liquidity()).toBe(0n)
	})

	test('liquidity worth neither share is refused instead of burned for nothing', async () => {
		// Trading keeps the product of the reserves above the squared supply, so with a faithful share token one side
		// always pays. This token takes complete sets away from the pair, which leaves both reserves below the supply.
		const lost = 10n
		await writeContractAndWait(client, () => client.writeContract({ abi: shareTokenArtifact.abi, address: shareToken, functionName: 'forceMintWithoutCallback', args: [pair, getShareId(universe, 0), lost] }))
		await writeContractAndWait(client, () => client.writeContract({ abi: shareTokenArtifact.abi, address: shareToken, functionName: 'burnCompleteSets', args: [universe, pair, lost] }))
		expect(await client.readContract({ abi: pairArtifact.abi, address: pair, functionName: 'getReserves' })).toEqual([991n, 991n])
		await expect(client.writeContract({ abi: pairArtifact.abi, address: pair, functionName: 'removeLiquidity', args: [1n, 0n, 0n, account, deadline] })).rejects.toThrow('Liquidity output is zero')
		expect(await liquidity()).toBe(1n)
	})
})
