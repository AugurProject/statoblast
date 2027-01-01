import { beforeEach, describe, expect, test } from 'bun:test'
import { DEFAULT_PROTOCOL_CONFIG } from '@zoltar/core-shared/deployment/protocolConfig'
import { getQuestionId } from '@zoltar/zoltar-shared/questions/questionId'
import type { AnvilWindowEthereum } from '../testSupport/simulator/AnvilWindowEthereum'
import { useIsolatedAnvilNode } from '../testSupport/simulator/useIsolatedAnvilNode'
import assert from '../testSupport/simulator/utils/assert'
import { addressString } from '../testSupport/simulator/utils/bigint'
import { createWriteClient, type WriteClient, writeContractAndWait } from '../testSupport/simulator/utils/clients'
import { GENESIS_REPUTATION_TOKEN, MAX_UINT256, TEST_ADDRESSES } from '../testSupport/simulator/utils/constants'
import { ensureChild, ensureZoltarDeployed, forkUniverse, getRepTokenAddress, getUniverseTheoreticalSupplyAttoRep, getZoltarAddress, splitMigrationRep } from '../testSupport/simulator/utils/contracts/zoltar'
import { createQuestion, makeQuestion } from '../testSupport/simulator/utils/contracts/zoltarQuestionData'
import { approveToken, getChildUniverseId, getERC20Balance, setupTestAccounts } from '../testSupport/simulator/utils/utilities'
import { ReputationToken_ReputationToken, Zoltar_Zoltar } from '../types/contractArtifact'

describe('Zoltar migration accounting', () => {
	const { getAnvilWindowEthereum } = useIsolatedAnvilNode()
	let mockWindow: AnvilWindowEthereum
	let client: WriteClient

	beforeEach(async () => {
		mockWindow = getAnvilWindowEthereum()
		client = createWriteClient(mockWindow, TEST_ADDRESSES[0])
		await setupTestAccounts(mockWindow)
		await ensureZoltarDeployed(client)
	})

	test('variable migrations share one preparation and roll back every leg on failure', async () => {
		const protocol = { address: getZoltarAddress(), abi: Zoltar_Zoltar.abi }
		const question = makeQuestion('Ordered variable REP migration')
		const labels = ['Yes', 'No']
		await createQuestion(client, question, labels)
		await approveToken(client, addressString(GENESIS_REPUTATION_TOKEN), protocol.address)
		const migrator = createWriteClient(mockWindow, TEST_ADDRESSES[1])
		const owner = migrator.account.address
		const genesis = addressString(GENESIS_REPUTATION_TOKEN)
		await approveToken(migrator, genesis, protocol.address)
		const preview = (answer: bigint) => client.readContract({ ...protocol, functionName: 'previewMigration', args: [owner, 0n, answer] })
		const snapshot = () => client.readContract({ ...protocol, functionName: 'getSupplyAccounting', args: [0n] })
		const migrate = (preparation: bigint, entries: [bigint, bigint][]) => writeContractAndWait(migrator, () => migrator.writeContract({ ...protocol, functionName: 'migrateRep', args: [0n, preparation, entries.map(([answer, amountAttoRep]) => ({ answer, amountAttoRep }))] }))
		await assert.rejects(preview(0n), /Universe has not forked/)
		await assert.rejects(migrate(0n, [[0n, 1n]]), /Universe has not forked/)
		await forkUniverse(client, 0n, getQuestionId(question, labels))
		await assert.rejects(preview(3n), /Malformed outcome/)
		const before = await snapshot()
		const wallet = await getERC20Balance(client, genesis, owner)
		await assert.rejects(migrate(10n, []), /Select at least one/)
		await assert.rejects(
			migrate(10n, [
				[0n, 5n],
				[1n, 0n],
			]),
			/greater than zero/,
		)
		await assert.rejects(
			migrate(10n, [
				[0n, 5n],
				[0n, 1n],
			]),
			/strictly increasing/,
		)
		await assert.rejects(
			migrate(10n, [
				[1n, 5n],
				[0n, 1n],
			]),
			/strictly increasing/,
		)
		await assert.rejects(
			migrate(10n, [
				[0n, 5n],
				[3n, 1n],
			]),
			/Malformed outcome/,
		)
		await assert.rejects(
			migrate(10n, [
				[0n, 5n],
				[1n, 11n],
			]),
			/Cannot migrate more/,
		)
		expect(await snapshot()).toEqual(before)
		expect(await getERC20Balance(client, genesis, owner)).toBe(wallet)
		for (const answer of [0n, 1n, 2n]) expect(await preview(answer)).toEqual({ childUniverseId: getChildUniverseId(0n, answer), reputationToken: addressString(0n), mintedAttoRep: 0n, remainingAttoRep: 0n })
		await migrate(10n, [
			[0n, 10n],
			[1n, 4n],
			[2n, 7n],
		])
		expect(await getERC20Balance(client, genesis, owner)).toBe(wallet - 10n)
		expect((await snapshot()).migrationCreditAttoRep).toBe(before.migrationCreditAttoRep + 10n)
		await splitMigrationRep(migrator, 0n, 3n, [1n, 2n])
		await assert.rejects(
			migrate(0n, [
				[1n, 3n],
				[2n, 1n],
			]),
			/Cannot migrate more/,
		)
		expect((await preview(1n)).remainingAttoRep).toBe(3n)
		await migrate(0n, [[1n, 3n]])
		for (const answer of [0n, 1n, 2n]) {
			const childUniverseId = getChildUniverseId(0n, answer)
			const reputationToken = getRepTokenAddress(childUniverseId)
			expect(await preview(answer)).toEqual({ childUniverseId, reputationToken, mintedAttoRep: 10n, remainingAttoRep: 0n })
			expect(await getERC20Balance(client, reputationToken, owner)).toBe(10n)
		}
	})

	test('seeded fork sequences preserve modeled supply, child caps and per-branch credit across six generations', async () => {
		const protocol = { address: getZoltarAddress(), abi: Zoltar_Zoltar.abi }
		const account = client.account.address
		const genesis = addressString(GENESIS_REPUTATION_TOKEN)
		await approveToken(client, genesis, protocol.address)
		const question = { ...makeQuestion('Full-width fork model'), numTicks: MAX_UINT256 - 1n, displayValueMax: 1n }
		const labels = ['Lower', 'Upper']
		await createQuestion(client, question, labels)
		const questionId = getQuestionId(question, labels)
		const accounting = (id: bigint) => client.readContract({ ...protocol, functionName: 'getSupplyAccounting', args: [id] })
		const quote = (id: bigint) => client.readContract({ ...protocol, functionName: 'previewFork', args: [id] })
		const burn = (id: bigint, amount: bigint) => writeContractAndWait(client, () => client.writeContract({ ...protocol, functionName: 'burnRep', args: [id, amount] }))
		await assert.rejects(accounting(1n), /Unknown universe/)
		await assert.rejects(quote(1n), /Unknown universe/)
		let seed = 93751n
		function draw(bound: bigint) {
			seed = (1664525n * seed + 1013904223n) % (1n << 32n)
			return (seed >> 8n) % bound
		}
		let parent = 0n
		let supply = await getUniverseTheoreticalSupplyAttoRep(client, parent)
		const grossGenesis = supply
		let actual = await client.readContract({ abi: ReputationToken_ReputationToken.abi, address: genesis, functionName: 'totalSupply' })
		let wallet = await getERC20Balance(client, genesis, account)
		const { forkThresholdDivisor, forkBurnDivisor } = DEFAULT_PROTOCOL_CONFIG
		const ancestors = new Map<bigint, Awaited<ReturnType<typeof accounting>>>()
		for (let depth = 0; depth < 6; depth++) {
			const direct = 1n + draw(10000n)
			await burn(parent, direct)
			supply -= direct
			wallet -= direct
			if (parent !== 0n) actual -= direct
			expect(await accounting(parent)).toEqual({ tokenTotalSupplyAttoRep: actual, theoreticalSupplyAttoRep: supply, permanentBurnAttoRep: direct, forkHaircutAttoRep: 0n, childSupplyCapAttoRep: 0n, migrationCreditAttoRep: 0n })
			const threshold = (supply + forkThresholdDivisor - 1n) / forkThresholdDivisor
			const haircut = threshold / forkBurnDivisor
			const cap = supply - haircut
			expect(await quote(parent)).toEqual({ thresholdAttoRep: threshold, haircutAttoRep: haircut, migrationCreditAttoRep: threshold - haircut, childSupplyCapAttoRep: cap })
			await forkUniverse(client, parent, questionId)
			await assert.rejects(quote(parent), /already forked/)
			const extraBurn = 1n + draw(1000n)
			const preparation = wallet - threshold - extraBurn
			const credit = threshold - haircut + preparation
			const branch = draw(2n) === 0n ? 0n : MAX_UINT256
			const sibling = MAX_UINT256 - branch
			const early = getChildUniverseId(parent, sibling)
			await ensureChild(client, parent, sibling)
			await burn(parent, extraBurn)
			const small = 1n + draw(1000n)
			const targets = [0n, MAX_UINT256].map(answer => ({ answer, amountAttoRep: answer === branch ? credit : small }))
			await writeContractAndWait(client, () => client.writeContract({ ...protocol, functionName: 'migrateRep', args: [parent, preparation, targets] }))
			const child = getChildUniverseId(parent, branch)
			const parentTotals = await accounting(parent)
			expect(parentTotals).toEqual({ theoreticalSupplyAttoRep: supply - threshold - extraBurn - preparation, tokenTotalSupplyAttoRep: parent === 0n ? actual : 0n, migrationCreditAttoRep: credit, permanentBurnAttoRep: direct + extraBurn + haircut, forkHaircutAttoRep: haircut, childSupplyCapAttoRep: cap })
			if (parent === 0n) expect(parentTotals.theoreticalSupplyAttoRep + parentTotals.permanentBurnAttoRep + parentTotals.migrationCreditAttoRep).toBe(grossGenesis)
			ancestors.set(parent, parentTotals)
			for (const [id, answer, minted] of [
				[early, sibling, small],
				[child, branch, credit],
			] as const) {
				const totals = await accounting(id)
				expect(totals.theoreticalSupplyAttoRep).toBe(cap)
				expect(totals.tokenTotalSupplyAttoRep).toBe(minted)
				expect(minted <= cap).toBeTrue()
				const preview = await client.readContract({ ...protocol, functionName: 'previewMigration', args: [account, parent, answer] })
				expect(preview.remainingAttoRep).toBe(credit - minted)
				expect(preview.mintedAttoRep).toBe(minted)
			}
			await ensureChild(client, parent, branch)
			const [ids, children] = await client.readContract({ ...protocol, functionName: 'getDeployedChildUniverses', args: [parent, 0n, 3n] })
			expect(ids).toEqual([early, child])
			expect(children.map(entry => entry.forkingOutcomeIndex)).toEqual([sibling, branch])
			expect(children.map(entry => entry.parentUniverseId)).toEqual([parent, parent])
			expect(await client.readContract({ ...protocol, functionName: 'childReputationTokenCount' })).toBe(BigInt(2 * (depth + 1)))
			await assert.rejects(splitMigrationRep(client, parent, 1n, [branch]), /Cannot migrate more/)
			// Interleave partial mints, burns and idempotent deployments on the sibling.
			let cumulative = small
			let burned = 0n
			for (let step = 0; step < 8; step++) {
				const action = draw(3n)
				if (action === 0n && cumulative > burned) {
					const amount = 1n + draw(cumulative - burned)
					await burn(early, amount)
					burned += amount
				} else if (action === 1n) {
					const amount = 1n + draw(10000n)
					await splitMigrationRep(client, parent, amount, [sibling])
					cumulative += amount
				} else {
					await ensureChild(client, parent, sibling)
				}
				const siblingState = await accounting(early)
				expect(siblingState.tokenTotalSupplyAttoRep).toBe(cumulative - burned)
				expect(siblingState.theoreticalSupplyAttoRep).toBe(cap - burned)
				expect(siblingState.permanentBurnAttoRep).toBe(burned)
				const headroom = await client.readContract({ ...protocol, functionName: 'previewMigration', args: [account, parent, sibling] })
				expect(headroom.remainingAttoRep).toBe(credit - cumulative)
				expect((await accounting(child)).theoreticalSupplyAttoRep).toBe(cap)
			}
			for (const [id, totals] of ancestors) expect(await accounting(id)).toEqual(totals)
			parent = child
			supply = cap
			wallet = credit
			actual = credit
		}
	})
})
