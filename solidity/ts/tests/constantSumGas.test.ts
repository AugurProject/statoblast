import { expect, test } from 'bun:test'
import { encodeFunctionData, type Hex } from '@zoltar/core-shared/evm/ethereum'
import { decodeAnswer, maxAnswer, MAX_TICKS, SCALAR_LABELS } from '@zoltar/zoltar-shared/questions/constantSum'
import { getQuestionId } from '@zoltar/zoltar-shared/questions/questionId'
import { useIsolatedAnvilNode } from '../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient } from '../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../testSupport/simulator/utils/constants'
import { setupTestAccounts, sortStringArrayByKeccak } from '../testSupport/simulator/utils/utilities'
import { ensureZoltarDeployed } from '../testSupport/simulator/utils/contracts/zoltar'
import { getInfraContractAddresses } from '../testSupport/simulator/utils/contracts/deployStatoblast'
import { createQuestion, makeQuestion } from '../testSupport/simulator/utils/contracts/zoltarQuestionData'
import { ZoltarQuestionData_ZoltarQuestionData } from '../types/contractArtifact'

const { getAnvilWindowEthereum } = useIsolatedAnvilNode()

// Send the view calls as independent transactions to measure actual gas used,
// including calldata, intrinsic gas and cold storage reads. No gas estimation.
test('benchmarks cold constant-sum decoding and individual payout reads', async () => {
	const node = getAnvilWindowEthereum()
	await setupTestAccounts(node)
	const client = createWriteClient(node, TEST_ADDRESSES[0])
	await ensureZoltarDeployed(client)
	const contract = { address: getInfraContractAddresses().zoltarQuestionData, abi: ZoltarQuestionData_ZoltarQuestionData.abi }
	async function measure(data: Hex) {
		const hash = await client.sendTransaction({ to: contract.address, data, gas: 16_000_000n })
		const receipt = await client.waitForTransactionReceipt({ hash })
		expect(receipt.status).toBe('success')
		return receipt.gasUsed
	}
	for (const [count, numTicks] of [
		[2, 1n],
		[2, MAX_TICKS],
		[3, 100n],
		[5, 10n ** 18n],
		[26, 10_000n],
		[44, 1000n],
		[176, 100n],
	] as const) {
		const scalar = numTicks === MAX_TICKS
		const labels = scalar ? [...SCALAR_LABELS] : sortStringArrayByKeccak(Array.from({ length: count }, (_, i) => 'Option ' + i))
		const question = { ...makeQuestion('Gas benchmark'), numTicks, displayValueMax: scalar ? 1n : 0n }
		await createQuestion(client, question, labels)
		const id = getQuestionId(question, labels)
		const maximum = maxAnswer(numTicks, count)
		for (const answer of new Set([0n, 1n, maximum / 2n, maximum])) {
			const expected = decodeAnswer(numTicks, count, answer)
			const decode = { ...contract, functionName: 'decodeAnswer', args: [id, answer] } as const
			const payout = { ...contract, functionName: 'getPayout', args: [id, answer, BigInt(count)] } as const
			expect(await client.readContract(decode)).toEqual(expected)
			const lastPayout = expected[count]
			if (lastPayout === undefined) throw new Error('Missing final outcome payout')
			expect(await client.readContract(payout)).toBe(lastPayout)
			const decodeGas = await measure(encodeFunctionData(decode))
			const payoutGas = await measure(encodeFunctionData(payout))
			console.log('constant-sum gas', { count, numTicks, answer, decodeGas, payoutGas })
		}
	}
})
