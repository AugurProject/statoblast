import { describe, expect, test } from 'bun:test'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { getInfraContractAddresses } from '../../testSupport/simulator/utils/contracts/deployStatoblast'
import { initiateQuestionLedgerFork } from '../../testSupport/simulator/utils/contracts/questionForker'
import { DAY } from '../../testSupport/simulator/utils/constants'
import { redeemCompleteSet } from '../../testSupport/simulator/utils/contracts/questionLedger'
import { balanceOfShares } from '../../testSupport/simulator/utils/contracts/statoblast'
import { ensureChild, forkUniverse, getRepTokenAddress, getUniverseData, getZoltarAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { approveToken, getChildUniverseId, overrideGenesisTheoreticalSupply } from '../../testSupport/simulator/utils/utilities'
import {
	statoblast_questions_QuestionLedger_QuestionLedger as ledgerArtifact,
	statoblast_questions_QuestionForker_QuestionForker as forkerArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as poolArtifact,
	statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as forkArtifact,
	Zoltar_Zoltar as zoltarArtifact,
	ReputationToken_ReputationToken as tokenArtifact,
} from '../../types/contractArtifact'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'

describe('Statoblast minimum theoretical REP supply', () => {
	const fixture = useSecurityPoolFixture()
	const minimum = 100n * unit
	const setSupply = (amount: bigint) => overrideGenesisTheoreticalSupply(fixture.base.mockWindow, fixture.owner(), getRepTokenAddress(fixture.base.genesisUniverse), amount)

	test('at the minimum a pool can open and mint, then a one-attoREP burn blocks new purchases without blocking redemption', async () => {
		const { genesisUniverse, questionId } = fixture.base
		const owner = fixture.owner()
		await fixture.prepare(50n * unit, 10n * unit)
		await setSupply(minimum)
		const pool = await fixture.deploySecurityPool()
		await fixture.register(questionId, pool)
		await fixture.mint(unit)
		const { questionLedger, shareToken } = fixture.poolFor(questionId)
		const capacity = () => owner.readContract({ abi: ledgerArtifact.abi, address: questionLedger, functionName: 'additionalMintCapacityRawCollateral' })
		expect(await capacity()).toBeGreaterThan(0n)
		await approveToken(owner, getRepTokenAddress(genesisUniverse), getZoltarAddress())
		await writeContractAndWait(owner, () => owner.writeContract({ abi: zoltarArtifact.abi, address: getZoltarAddress(), functionName: 'burnRep', args: [genesisUniverse, 1n] }))
		expect(await capacity()).toBe(0n)
		await expect(fixture.deploySecurityPool()).rejects.toThrow('REP supply below minimum')
		await expect(fixture.register(fixture.secondQuestionId, pool)).rejects.toThrow('REP supply below minimum')
		await fixture.register(questionId, pool)
		await expect(fixture.mint(unit)).rejects.toThrow('REP supply below minimum')
		const trader = fixture.other()
		const shares = () => balanceOfShares(owner, shareToken, genesisUniverse, trader.account.address)
		const [amount] = await shares()
		expect(amount).toBeGreaterThan(0n)
		await redeemCompleteSet(trader, questionLedger, amount)
		expect(await shares()).toEqual([0n, 0n, 0n])
	})

	for (const parentSupply of [100n * unit, 102n * unit]) {
		test(`a child of a ${parentSupply / unit} REP universe uses its own post-haircut supply before any tokens migrate`, async () => {
			const { genesisUniverse, questionId, questionData, mockWindow } = fixture.base
			const owner = fixture.owner()
			await setSupply(parentSupply)
			await mockWindow.setTime(questionData.endTime + 1n)
			await approveToken(owner, getRepTokenAddress(genesisUniverse), getZoltarAddress())
			await forkUniverse(owner, genesisUniverse, questionId)
			await ensureChild(owner, genesisUniverse, 1n)
			const child = getChildUniverseId(genesisUniverse, 1n)
			const supply = await owner.readContract({ abi: zoltarArtifact.abi, address: getZoltarAddress(), functionName: 'getUniverseTheoreticalSupplyAttoRep', args: [child] })
			expect(supply).toBe(parentSupply - parentSupply / 100n)
			expect(await owner.readContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(child), functionName: 'totalSupply' })).toBe(0n)
			const deploy = () => fixture.deploySecurityPool(undefined, undefined, { universeId: child })
			if (supply < minimum) await expect(deploy()).rejects.toThrow('REP supply below minimum')
			else await fixture.register(fixture.secondQuestionId, await deploy())

			// A child below the floor still inherits the existing ledger, but cannot take new purchases.
			const parent = fixture.poolFor(fixture.secondQuestionId).questionLedger
			await initiateQuestionLedgerFork(owner, parent)
			await mockWindow.setTime((await getUniverseData(owner, genesisUniverse)).forkTime + 63n * DAY)
			const pool = { abi: poolArtifact.abi, address: fixture.securityPool }
			const coordinator = await owner.readContract({ ...pool, functionName: 'forkController' })
			await writeContractAndWait(owner, () => owner.writeContract({ abi: forkArtifact.abi, address: coordinator, functionName: 'startBranch', args: [genesisUniverse, 1n] }))
			await writeContractAndWait(owner, () => owner.writeContract({ abi: forkArtifact.abi, address: coordinator, functionName: 'activateBranch', args: [child] }))
			await writeContractAndWait(owner, () => owner.writeContract({ abi: forkerArtifact.abi, address: getInfraContractAddresses().questionForker, functionName: 'materialize', args: [parent, child, false] }))
			const descendant = await owner.readContract({ ...pool, functionName: 'getQuestionLedger', args: [fixture.secondQuestionId, child] })
			const checkMint = () => owner.readContract({ abi: ledgerArtifact.abi, address: descendant, functionName: 'requireCompleteSetMintOpen' })
			if (supply < minimum) await expect(checkMint()).rejects.toThrow('REP supply below minimum')
			else await checkMint()
		})
	}
})
