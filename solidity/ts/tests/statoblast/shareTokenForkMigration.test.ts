import { getShareId, shareOutcome } from '@zoltar/statoblast-shared/statoblast/shareToken'
import { describe, expect, test } from 'bun:test'
import { encodeAbiParameters, encodeDeployData, keccak256, zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { getQuestionId } from '@zoltar/zoltar-shared/questions/questionId'
import { deployContract } from '../../testSupport/deployContract'
import { useIsolatedAnvilNode } from '../../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { approveToken, setupTestAccounts, sortStringArrayByKeccak } from '../../testSupport/simulator/utils/utilities'
import { ensureZoltarDeployed, forkUniverse, getRepTokenAddress, getZoltarAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { createQuestion, makeQuestion } from '../../testSupport/simulator/utils/contracts/zoltarQuestionData'
import { statoblast_tokens_ShareToken_ShareToken as tokenArtifact, test_statoblast_ShareTokenMigrationTestPool_ShareTokenMigrationTestPool as poolArtifact } from '../../types/contractArtifact'
import { outcomeShareSupply } from '../../testSupport/simulator/utils/contracts/statoblast'

/** Creates an open-ended Yes/No question titled `title`, its share token, and a migration test pool over that token. */
async function deployMigrationSource(owner: ReturnType<typeof createWriteClient>, title: string) {
	const data = { ...makeQuestion(title), startTime: 0n, endTime: 0n }
	const outcomes = sortStringArrayByKeccak(['Yes', 'No'])
	await createQuestion(owner, data, outcomes)
	const question = getQuestionId(data, outcomes)
	const token = await deployContract(owner, encodeDeployData({ abi: tokenArtifact.abi, bytecode: `0x${tokenArtifact.evm.bytecode.object}`, args: [owner.account.address, getZoltarAddress(), question] }))
	const source = await deployContract(owner, encodeDeployData({ abi: poolArtifact.abi, bytecode: `0x${poolArtifact.evm.bytecode.object}`, args: [token, 0n, zeroAddress, owner.account.address] }))
	return { question, source, token }
}

describe('Statoblast: share migration after a fork', () => {
	const { getAnvilWindowEthereum } = useIsolatedAnvilNode()
	test('split outcome holders migrate independently to every branch and keep locked source shares', async () => {
		const ethereum = getAnvilWindowEthereum()
		const owner = createWriteClient(ethereum, TEST_ADDRESSES[0])
		const bob = createWriteClient(ethereum, TEST_ADDRESSES[1])
		await setupTestAccounts(ethereum)
		await ensureZoltarDeployed(owner)
		const { question, source, token } = await deployMigrationSource(owner, 'split holders')
		const send = async (client: typeof owner, call: Parameters<typeof owner.writeContract>[0]) => await writeContractAndWait(client, () => client.writeContract(call))
		await send(owner, { abi: tokenArtifact.abi, address: token, functionName: 'registerQuestionLedger', args: [0n, source] })
		await send(owner, { abi: poolArtifact.abi, address: source, functionName: 'mintCompleteSets', args: [owner.account.address, 10n] })
		await send(owner, { abi: tokenArtifact.abi, address: token, functionName: 'safeBatchTransferFrom', args: [owner.account.address, bob.account.address, [getShareId(0n, 0), getShareId(0n, 2)], [10n, 10n], '0x'] })
		await approveToken(owner, getRepTokenAddress(0n), getZoltarAddress())
		await forkUniverse(owner, 0n, question)
		const childIds: bigint[] = []
		for (const outcome of [1n, 2n]) {
			const universe = BigInt(keccak256(encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [0n, outcome])))
			childIds.push(universe)
			const child = await deployContract(owner, encodeDeployData({ abi: poolArtifact.abi, bytecode: `0x${poolArtifact.evm.bytecode.object}`, args: [token, universe, source, owner.account.address] }))
			await send(owner, { abi: tokenArtifact.abi, address: token, functionName: 'registerQuestionLedger', args: [universe, child] })
		}
		await send(owner, { abi: tokenArtifact.abi, address: token, functionName: 'migrate', args: [0n, 1, [1n]] })
		for (const id of [0n, 2n]) await send(bob, { abi: tokenArtifact.abi, address: token, functionName: 'migrate', args: [0n, shareOutcome(id), [1n]] })
		await expect(bob.writeContract({ abi: tokenArtifact.abi, address: token, functionName: 'safeTransferFrom', args: [bob.account.address, owner.account.address, getShareId(0n, 0), 10n, '0x'] })).rejects.toThrow('ShareToken migrated source balance is locked')
		await send(owner, { abi: tokenArtifact.abi, address: token, functionName: 'migrate', args: [0n, 1, [2n]] })
		for (const id of [0n, 2n]) await send(bob, { abi: tokenArtifact.abi, address: token, functionName: 'migrate', args: [0n, shareOutcome(id), [2n]] })
		for (const universe of [0n, ...childIds]) {
			expect(await owner.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOfShares', args: [universe, owner.account.address] })).toEqual([0n, 10n, 0n])
			expect(await owner.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOfShares', args: [universe, bob.account.address] })).toEqual([10n, 0n, 10n])
		}
	})

	test('migration locks source transfers but not burns, and repeats only for new branches', async () => {
		const ethereum = getAnvilWindowEthereum()
		const owner = createWriteClient(ethereum, TEST_ADDRESSES[0])
		const stranger = createWriteClient(ethereum, TEST_ADDRESSES[1])
		await setupTestAccounts(ethereum)
		await ensureZoltarDeployed(owner)
		const { question, source, token } = await deployMigrationSource(owner, 'burnable source')
		const send = async (call: Parameters<typeof owner.writeContract>[0]) => await writeContractAndWait(owner, () => owner.writeContract(call))
		await send({ abi: tokenArtifact.abi, address: token, functionName: 'registerQuestionLedger', args: [0n, source] })
		await send({ abi: poolArtifact.abi, address: source, functionName: 'mintCompleteSets', args: [owner.account.address, 10n] })
		await approveToken(owner, getRepTokenAddress(0n), getZoltarAddress())
		await forkUniverse(owner, 0n, question)
		const locked = () => owner.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'isSourceBalanceLocked', args: [getShareId(0n, 1), owner.account.address] })
		expect(await locked()).toBe(false)
		for (const outcome of [1n, 2n]) {
			const universe = BigInt(keccak256(encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [0n, outcome])))
			const child = await deployContract(owner, encodeDeployData({ abi: poolArtifact.abi, bytecode: `0x${poolArtifact.evm.bytecode.object}`, args: [token, universe, outcome === 2n ? zeroAddress : source, owner.account.address] }))
			await send({ abi: tokenArtifact.abi, address: token, functionName: 'registerQuestionLedger', args: [universe, child] })
			await send({ abi: tokenArtifact.abi, address: token, functionName: 'migrate', args: [0n, 1, [outcome]] })
			expect(await owner.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [owner.account.address, getShareId(universe, 1)] })).toBe(10n)
		}
		await expect(owner.writeContract({ abi: tokenArtifact.abi, address: token, functionName: 'safeTransferFrom', args: [owner.account.address, stranger.account.address, getShareId(0n, 1), 1n, '0x'] })).rejects.toThrow('ShareToken migrated source balance is locked')
		expect(await locked()).toBe(true)
		await expect(owner.writeContract({ abi: tokenArtifact.abi, address: token, functionName: 'migrate', args: [0n, 1, [1n]] })).rejects.toThrow('ShareToken has no new shares to migrate')
		await send({ abi: poolArtifact.abi, address: source, functionName: 'burnTokenId', args: [1, owner.account.address] })
		expect(await owner.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOfShares', args: [0n, owner.account.address] })).toEqual([10n, 0n, 10n])
	})

	test('shares received after a first migration reach each branch once, however often the holder migrates', async () => {
		const ethereum = getAnvilWindowEthereum()
		const owner = createWriteClient(ethereum, TEST_ADDRESSES[0])
		const bob = createWriteClient(ethereum, TEST_ADDRESSES[1])
		await setupTestAccounts(ethereum)
		await ensureZoltarDeployed(owner)
		const { question, source, token } = await deployMigrationSource(owner, 'top up')
		const target = { abi: tokenArtifact.abi, address: token }
		const send = async (client: typeof owner, call: Parameters<typeof owner.writeContract>[0]) => await writeContractAndWait(client, () => client.writeContract(call))
		await send(owner, { ...target, functionName: 'registerQuestionLedger', args: [0n, source] })
		await send(owner, { abi: poolArtifact.abi, address: source, functionName: 'mintCompleteSets', args: [owner.account.address, 100n] })
		await send(owner, { ...target, functionName: 'safeTransferFrom', args: [owner.account.address, bob.account.address, getShareId(0n, 1), 10n, '0x'] })
		await approveToken(owner, getRepTokenAddress(0n), getZoltarAddress())
		await forkUniverse(owner, 0n, question)
		const universes = [1n, 2n].map(outcome => BigInt(keccak256(encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [0n, outcome]))))
		for (const universe of universes) {
			const child = await deployContract(owner, encodeDeployData({ abi: poolArtifact.abi, bytecode: `0x${poolArtifact.evm.bytecode.object}`, args: [token, universe, source, owner.account.address] }))
			await send(owner, { ...target, functionName: 'registerQuestionLedger', args: [universe, child] })
		}
		const migrateToBoth = { ...target, functionName: 'migrate', args: [0n, 1, [1n, 2n]] } as const
		const branchShares = async () => await Promise.all(universes.map(async universe => await owner.readContract({ ...target, functionName: 'balanceOf', args: [owner.account.address, getShareId(universe, 1)] })))
		await send(owner, { ...target, functionName: 'migrate', args: [0n, 1, [1n]] })
		expect(await branchShares()).toEqual([90n, 0n])
		await send(bob, { ...target, functionName: 'safeTransferFrom', args: [bob.account.address, owner.account.address, getShareId(0n, 1), 10n, '0x'] })
		await send(owner, migrateToBoth)
		expect(await branchShares()).toEqual([100n, 100n])
		await expect(owner.writeContract(migrateToBoth)).rejects.toThrow('ShareToken has no new shares to migrate')
		expect(await branchShares()).toEqual([100n, 100n])
	})

	test('migrating one source outcome mints only that outcome in its branch, and unknown or unforked sources cannot migrate', async () => {
		const ethereum = getAnvilWindowEthereum()
		const owner = createWriteClient(ethereum, TEST_ADDRESSES[0])
		await setupTestAccounts(ethereum)
		await ensureZoltarDeployed(owner)
		const { question, source, token } = await deployMigrationSource(owner, 'maximum outcome supply')
		const target = { abi: tokenArtifact.abi, address: token }
		const send = async (call: Parameters<typeof owner.writeContract>[0]) => await writeContractAndWait(owner, () => owner.writeContract(call))
		const supplies = async (universe: bigint) => await Promise.all([0, 1, 2].map(outcome => outcomeShareSupply(owner, token, universe, outcome)))
		const migrationEligible = async (universe: bigint) => await owner.readContract({ ...target, functionName: 'isForkMigrationEligible', args: [universe] })
		await send({ abi: tokenArtifact.abi, address: token, functionName: 'registerQuestionLedger', args: [0n, source] })
		await send({ abi: poolArtifact.abi, address: source, functionName: 'mintCompleteSets', args: [owner.account.address, 10n] })
		expect(await supplies(0n)).toEqual([10n, 10n, 10n])
		expect(await migrationEligible(0n)).toBe(false)
		expect(await migrationEligible(12345n)).toBe(false)
		await approveToken(owner, getRepTokenAddress(0n), getZoltarAddress())
		await forkUniverse(owner, 0n, question)
		const childIds: bigint[] = []
		for (const outcome of [1n, 2n]) {
			const universe = BigInt(keccak256(encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [0n, outcome])))
			childIds.push(universe)
			const child = await deployContract(owner, encodeDeployData({ abi: poolArtifact.abi, bytecode: `0x${poolArtifact.evm.bytecode.object}`, args: [token, universe, source, owner.account.address] }))
			await send({ abi: tokenArtifact.abi, address: token, functionName: 'registerQuestionLedger', args: [universe, child] })
		}
		const [yesBranch, noBranch] = childIds
		if (yesBranch === undefined || noBranch === undefined) throw new Error('Missing child universe')
		expect(await migrationEligible(0n)).toBe(true)
		// Migrating a single source outcome mints that outcome, and only that outcome, in the branch.
		await send({ ...target, functionName: 'migrate', args: [0n, 2, [1n]] })
		expect(await supplies(yesBranch)).toEqual([0n, 0n, 10n])
		await send({ ...target, functionName: 'migrate', args: [0n, 1, [2n]] })
		expect(await supplies(noBranch)).toEqual([0n, 10n, 0n])
	})
})
