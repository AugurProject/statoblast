import { describe, expect, test } from 'bun:test'
import { ReputationToken_ReputationToken as tokenArtifact, statoblast_securityPool_settlement_SecurityPoolSettlement_SecurityPoolSettlement as settlementArtifact, statoblast_securityPool_capital_SecurityPoolCapitalLedger_SecurityPoolCapitalLedger as capitalArtifact } from '../types/contractArtifact'
import { wrapWeth } from '../testSupport/simulator/utils/contracts/statoblast'
import { writeContractAndWait } from '../testSupport/simulator/utils/clients'
import { DAY, MAX_UINT256 } from '../testSupport/simulator/utils/constants'
import { getRepTokenAddress } from '../testSupport/simulator/utils/contracts/zoltar'
import { approveToken } from '../testSupport/simulator/utils/utilities'
import { BRANCH_GAS, createE2E } from './auditE2EHarness'
import { unit, useSecurityPoolFixture } from './statoblast/securityPoolFixture'
import { getQuestionId } from '@zoltar/zoltar-shared/questions/questionId'
import { createQuestion, makeQuestion } from '../testSupport/simulator/utils/contracts/zoltarQuestionData'

describe('holding fee budget', () => {
	const fixture = useSecurityPoolFixture({ minimumOutcomeRate: (8n * unit) / 10n })
	test('materializing during runoff preserves provider income after a full repair', async () => {
		const e2e = createE2E(fixture)
		const owner = fixture.owner()
		const passive = fixture.other()
		const trader = e2e.account(2)
		const sponsor = e2e.account(3)
		const U0 = fixture.base.genesisUniverse
		const q = fixture.secondQuestionId
		for (const each of [trader, sponsor]) await wrapWeth(each, 1_000n * unit)
		await fixture.prepare()
		await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(U0), functionName: 'transfer', args: [passive.account.address, 1_000n * unit] }))
		await fixture.deposit(1_000n * unit, passive)
		await fixture.authorize(200n * unit, passive)
		await fixture.mint(100n * unit, q, { sender: trader })
		await fixture.forkAndStartYesBranch()
		const child = await e2e.finalizeBranch(U0, 1)
		const settlement = { abi: settlementArtifact.abi, address: await e2e.settlement() }
		const materialize = () => e2e.materialize(fixture.poolFor(q).questionLedger, child, trader)
		const topUp = async () => {
			await approveToken(sponsor, await e2e.collateral(), settlement.address)
			await writeContractAndWait(sponsor, () => sponsor.writeContract({ ...settlement, functionName: 'topUp', args: [child, MAX_UINT256], gas: BRANCH_GAS }))
		}
		await materialize()
		await topUp()
		const ledger = await e2e.collateralLedger()
		expect(await owner.readContract({ ...ledger, functionName: 'isCashFunded', args: [await e2e.collateralStateId(child)] })).toBe(true)
		const now = await fixture.base.mockWindow.getTime()
		const capital = { abi: capitalArtifact.abi, address: await e2e.capital(child) }
		await fixture.base.mockWindow.setTime(now + 365n * DAY)
		const before = await e2e.cash(owner.account.address)
		await writeContractAndWait(owner, () => owner.writeContract({ ...capital, functionName: 'claimEarnings', args: [owner.account.address], gas: BRANCH_GAS }))
		const income = (await e2e.cash(owner.account.address)) - before

		expect(income).toBeGreaterThan(9n * unit)
	})
	test('a purchase cannot extend an exhausted question without a holding fee', async () => {
		await fixture.prepare()
		const now = await fixture.base.mockWindow.getTime()
		const data = makeQuestion('Long dated question', now + 1200n * DAY)
		await createQuestion(fixture.owner(), data, fixture.base.outcomes)
		const q = getQuestionId(data, fixture.base.outcomes)
		await fixture.register(q)
		await fixture.mint(unit, q)
		await fixture.base.mockWindow.setTime(now + 800n * DAY)
		await fixture.refreshPrice()
		await expect(fixture.mint(100n * unit, q)).rejects.toThrow('Holding fee budget exhausted')
	})
})
