import { readCapitalPoolState } from '../../testSupport/capitalLens'
import { MAX_UINT256 } from '../../testSupport/simulator/utils/constants'
import { describe, expect, test } from 'bun:test'
import { zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { loadSecurityPoolForkSnapshot } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { getChildUniverseId } from '../../testSupport/simulator/utils/utilities'
import { createE2E, YES, NO, WEEK } from '../auditE2EHarness'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'

describe('Security pool fork schedules and incoming branch stages', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	const chain = createE2E(fixture)
	test('source gates and the pinned client agree at both exclusive cutoffs, including delayed and empty siblings', async () => {
		await fixture.prepare()
		await fixture.mint()
		const owner = fixture.owner()
		const root = fixture.base.genesisUniverse
		const coordinator = await chain.coordinator()
		const schedule = (id: bigint) => owner.readContract({ ...coordinator, functionName: 'getForkSchedule', args: [id] })
		const status = (id: bigint) => owner.readContract({ ...coordinator, functionName: 'getBranchStatus', args: [id] })
		const expectStage = async (id: bigint, stage: bigint) => {
			const branch = await owner.readContract({ ...coordinator, functionName: 'branches', args: [id] })
			const clock = await owner.readContract({ ...coordinator, functionName: 'clocks', args: [id] })
			expect((await status(id)).stage).toBe(stage)
			expect(branch.prepared).toBe(id !== root && stage >= 1n)
			expect(branch.started).toBe(id !== root && stage >= 2n)
			expect(clock.ready).toBe(stage === 3n)
		}
		const yes = getChildUniverseId(root, YES)
		const no = getChildUniverseId(root, NO)
		const snapshot = () => loadSecurityPoolForkSnapshot({ client: owner, securityPool: fixture.securityPool, owner: owner.account.address, universeId: root, outcomeIndex: BigInt(YES) })
		const poolState = () => readCapitalPoolState(owner, fixture.underwriterLedger)
		expect(await poolState()).toMatchObject({ forkTime: 0n, forkChoiceDeadline: 0n, forkPricingDeadline: 0n, forkRecapitalizationDeadline: 0n })
		expect(await schedule(root)).toMatchObject({ phase: 1n, forkTime: 0n, choiceDeadline: 0n, pricingDeadline: 0n, activationDeadline: 0n })
		expect(await status(root)).toMatchObject({ stage: 3n, reportingOpen: true })
		expect(await status(yes)).toMatchObject({ stage: 0n, reportingOpen: false })
		await expectStage(root, 3n)
		await expectStage(yes, 0n)
		const forkTime = await chain.forkOn(chain.account(6), root, await chain.unrelatedQuestion('Fork lifecycle'))
		const choice = forkTime + 7n * WEEK
		const pricing = choice + WEEK
		const activation = pricing + WEEK
		expect(await schedule(root)).toMatchObject({ phase: 2n, forkTime, choiceDeadline: choice, pricingDeadline: pricing, activationDeadline: activation })
		expect((await snapshot()).branch?.stage).toBe('unprepared')
		await chain.choose(owner, root, YES)
		await expectStage(yes, 1n)
		const prepared = await status(yes)
		expect(prepared).toMatchObject({ stage: 1n, parent: root, outcome: 1n, chosenPledgedAttoRep: 1000n * unit, chosenCommitment: 200n * unit, parentCash: 10n * unit, repairAuction: zeroAddress, reportingOpen: false })
		await chain.mock().setTime(choice - 1n)
		expect((await snapshot()).phase).toBe('choosing')
		await expect(owner.simulateContract({ ...coordinator, functionName: 'startBranch', args: [root, 1n] })).rejects.toThrow('Fork branch pricing still open')
		await chain.mock().setTime(choice)
		expect(await poolState()).toMatchObject({ forkTime, forkChoiceDeadline: choice, forkPricingDeadline: pricing, forkRecapitalizationDeadline: activation })
		expect((await snapshot()).phase).toBe('pricing')
		await expect(owner.simulateContract({ ...coordinator, functionName: 'choose', args: [root, 1n, 0n, 0n, MAX_UINT256] })).rejects.toThrow('Fork choice window closed')
		await chain.mock().setTime(pricing - 1n)
		await expect(owner.simulateContract({ ...coordinator, functionName: 'startBranch', args: [root, 1n] })).rejects.toThrow('Fork branch pricing still open')
		await chain.mock().setTime(pricing)
		expect((await snapshot()).phase).toBe('recapitalizing')
		await chain.startBranch(root, YES)
		await expectStage(yes, 2n)
		await chain.startBranch(root, NO)
		expect((await status(no)).repairAuction).not.toBe(zeroAddress)
		await chain.mock().setTime(activation - 1n)
		expect((await snapshot()).branch).toMatchObject({ stage: 'started', reportingOpen: true, ready: false })
		await expect(owner.simulateContract({ ...coordinator, functionName: 'activateBranch', args: [yes] })).rejects.toThrow('Fork activation window still open')
		await chain.mock().setTime(activation)
		expect(await poolState()).toMatchObject({ forkTime, forkChoiceDeadline: choice, forkPricingDeadline: pricing, forkRecapitalizationDeadline: activation })
		expect(await snapshot()).toMatchObject({ phase: 'finalizable', branch: { stage: 'started', reportingOpen: false } })
		await chain.activateBranch(root, YES)
		await expectStage(yes, 3n)
		const active = await status(yes)
		expect(active).toMatchObject({ ...prepared, stage: 3n, activatedAt: await chain.activationTime(yes), reportingOpen: true })
		expect((await schedule(yes)).phase).toBe(1n)
		expect((await status(no)).stage).toBe(2n)
		await chain.mock().advanceTime(WEEK)
		await chain.activateBranch(root, NO)
		expect(await status(no)).toMatchObject({ stage: 3n, parentCash: 0n, chosenPledgedAttoRep: 0n, reportingOpen: true })
		expect((await schedule(root)).phase).toBe(5n)
		await writeContractAndWait(owner, () => owner.writeContract({ ...coordinator, functionName: 'activateBranch', args: [yes] }))
		expect(await status(yes)).toEqual(active)
	})
})
