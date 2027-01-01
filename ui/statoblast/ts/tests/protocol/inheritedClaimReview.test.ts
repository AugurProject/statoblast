import { expect, test } from 'bun:test'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { asWriteClient, createMockWriteClient, createMulticallStub, getContractFunctionName } from '@zoltar/ui-core-shared/tests/testUtils/protocolTestSupport.js'
import type { TransactionPlanStep } from '@zoltar/ui-core-shared/wallet/chainBackend.js'
import { escalationDepositId } from '@zoltar/ui-statoblast-shared/protocol/reportingDepositSearch.js'
import { withdrawForkedEscalationDeposits } from '@zoltar/ui-statoblast-shared/protocol/reportingCarriedClaims.js'

const owner = '0x00000000000000000000000000000000000000c1' satisfies Address
const question = '0x00000000000000000000000000000000000000a1' satisfies Address
const game = '0x00000000000000000000000000000000000000b1' satisfies Address
const repToken = '0x00000000000000000000000000000000000000e8' satisfies Address
const rep = 10n ** 18n

test('inherited claim review rechecks the selected claims and wallet balance in a single simulation', async () => {
	const originGame = '0x00000000000000000000000000000000000000f1' satisfies Address
	const depositId = escalationDepositId(originGame, 'yes', 2n)
	const claim: { depositor: Address; depositId: bigint } = { depositor: owner, depositId }
	let step: TransactionPlanStep | undefined
	let wallet = 12n * rep
	let consumed = false
	const gasLimits: (bigint | undefined)[] = []
	const client = asWriteClient(
		createMockWriteClient(
			request => gasLimits.push(request.gas),
			request => {
				if (request.functionName === 'universeId') return 19n
				if (request.functionName === 'repToken') return repToken
				throw new Error(`Unexpected read: ${request.functionName}`)
			},
		),
	)
	client.account = { address: owner, type: 'json-rpc' }
	client.onTransactionPlan = steps => {
		step = steps[0]
	}
	client.multicall = createMulticallStub(({ contracts }) => {
		expect(contracts.map(getContractFunctionName)).toEqual(['balanceOf', 'claimDeposits', 'balanceOf'])
		expect(contracts[0]).toMatchObject({ address: repToken, args: [owner] })
		expect(contracts[1]).toMatchObject({ address: game, args: [[depositId]] })
		expect(contracts[2]).toMatchObject({ address: repToken, args: [owner] })
		if (consumed) throw new Error('Already claimed')
		return [wallet, [6n * rep], wallet + 6n * rep]
	})

	await withdrawForkedEscalationDeposits(client, question, game, [claim])
	await withdrawForkedEscalationDeposits(client, question, game, [claim], 900_000n)
	expect(gasLimits).toEqual([undefined, 900_000n])
	if (step?.validateBeforeSubmit === undefined) throw new Error('Missing inherited claim review check')
	expect(step.reviewTitle).toBe('Claim inherited reporting deposit')
	await step.validateBeforeSubmit()
	expect(step.readReviewRows?.()).toEqual([
		{ label: 'Claim payout', value: '6\u00a0REP' },
		{ label: 'Wallet REP', value: '12\u00a0REP → 18\u00a0REP' },
	])
	wallet = 20n * rep
	await step.validateBeforeSubmit()
	expect(step.readReviewRows?.()[1]?.value).toBe('20\u00a0REP → 26\u00a0REP')
	consumed = true
	await expect(step.validateBeforeSubmit()).rejects.toThrow('Already claimed')
})
