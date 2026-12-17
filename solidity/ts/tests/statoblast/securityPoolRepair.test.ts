import { currentCommitment } from '../../testSupport/capitalLens'
import { describe, expect, test } from 'bun:test'
import { parseAbi, zeroAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_capital_SecurityPoolCapitalLedger_SecurityPoolCapitalLedger as capitalArtifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact,
	statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact,
	statoblast_questions_QuestionForker_QuestionForker as forkerArtifact,
	statoblast_factories_SecurityPoolFactory_SecurityPoolFactory as factoryArtifact,
	statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as forkArtifact,
	statoblast_securityPool_settlement_SecurityPoolSettlement_SecurityPoolSettlement as settlementArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralLedger_SecurityPoolCollateralLedger as collateralLedgerArtifact,
	statoblast_questions_QuestionLedger_QuestionLedger as poolArtifact,
	statoblast_escalation_EscalationGame_EscalationGame as gameArtifact,
	statoblast_tokens_ShareToken_ShareToken as shareArtifact,
	ReputationToken_ReputationToken as tokenArtifact,
} from '../../types/contractArtifact'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { MAX_UINT256, DAY } from '../../testSupport/simulator/utils/constants'
import { addRepToMigrationBalance, splitMigrationRep, getRepTokenAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { createQuestion, makeQuestion } from '../../testSupport/simulator/utils/contracts/zoltarQuestionData'
import { getQuestionId } from '@zoltar/zoltar-shared/questions/questionId'
import { getInfraContractAddresses } from '../../testSupport/simulator/utils/contracts/deployStatoblast'
import { openOracleSettle, wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { approveToken } from '../../testSupport/simulator/utils/utilities'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'
import { createE2E } from '../auditE2EHarness'
import { repairAuctionControls } from './securityPoolCollateralRepairAuctionFixture'
import { collateralBalance } from './burnEvidence'
import { settlementOf } from '../../testSupport/securityPoolModules'

const repairAbi = parseAbi(['function topUp(uint248 universeId,uint256 maximumCashAttoEth) returns (uint256)'])
describe('Statoblast: permissionless settlement repair', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })

	test('#1330 a donor cannot impose funded demand above the child providers commitment', async () => {
		const owner = fixture.owner()
		const other = fixture.other()
		await fixture.prepare(1_000n * unit, 200n * unit)
		await fixture.deposit(1_000n * unit, other)
		await fixture.authorize(200n * unit, other)
		await fixture.mint(300n * unit, fixture.secondQuestionId)
		const { forks, forkTime, child } = await fixture.forkAndStartYesBranch()
		await fixture.base.mockWindow.setTime(forkTime + 63n * DAY)
		await writeContractAndWait(owner, () => owner.writeContract({ abi: forkArtifact.abi, address: forks, functionName: 'finalizeBranch', args: [child] }))
		const root = { abi: securityPoolArtifact.abi, address: fixture.securityPool }
		const settlement = await owner.readContract({ ...root, functionName: 'settlement' })
		const capital = await owner.readContract({ ...root, functionName: 'capitalLedger', args: [child] })
		const exposure = await owner.readContract({ ...root, functionName: 'oracleExposure', args: [child] })
		const demand = await owner.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'demandAttoEth' })
		const collateral = await owner.readContract({ ...root, functionName: 'collateralToken' })
		await approveToken(owner, collateral, settlement)
		const before = await collateralBalance(owner, fixture.securityPool, owner.account.address)
		await expect(writeContractAndWait(owner, () => owner.writeContract({ abi: repairAbi, address: settlement, functionName: 'topUp', args: [child, 300n * unit] }))).rejects.toThrow('Repair exceeds underwriting commitment')
		expect(await collateralBalance(owner, fixture.securityPool, owner.account.address)).toBe(before)
		expect(await owner.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'demandAttoEth' })).toBe(demand)
		expect(await owner.readContract({ ...root, functionName: 'oracleExposure', args: [child] })).toBe(exposure)
	})

	test('#1247 a minimum non-chooser cannot leave a supported child permanently in runoff', async () => {
		const owner = fixture.owner()
		const other = fixture.other()
		const freshQuestion = makeQuestion('A fresh question in the repaired branch', fixture.secondEndTime)
		const freshQuestionId = getQuestionId(freshQuestion, fixture.base.outcomes)
		await createQuestion(owner, freshQuestion, fixture.base.outcomes)
		await fixture.register(freshQuestionId)
		await fixture.prepare()
		await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(fixture.base.genesisUniverse), functionName: 'transfer', args: [other.account.address, 5n * unit] }))
		await fixture.deposit(5n * unit, other)
		const minimum = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'minimumCommitmentAttoEth' })
		await fixture.authorize(minimum, other)
		await fixture.mint(10n * unit, fixture.secondQuestionId)
		const { forks, forkTime, child } = await fixture.forkAndStartYesBranch()
		expect(await owner.readContract({ abi: forkArtifact.abi, address: forks, functionName: 'repairAuctions', args: [child] })).toBe(zeroAddress)
		// The shortfall is below the minimum commitment, so no auction sells the unchosen backing: starting the branch burns it.
		const rep = { abi: tokenArtifact.abi, address: getRepTokenAddress(child) }
		const childRep = (holder: Address) => owner.readContract({ ...rep, functionName: 'balanceOf', args: [holder] })
		const capitalAddress = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'capitalLedger', args: [child] })
		expect(await childRep(forks)).toBe(0n)
		expect(await owner.readContract({ ...rep, functionName: 'totalSupply' })).toBe((await childRep(capitalAddress)) + (await childRep(owner.account.address)))
		await fixture.base.mockWindow.setTime(forkTime + 63n * DAY)
		await writeContractAndWait(owner, () => owner.writeContract({ abi: forkArtifact.abi, address: forks, functionName: 'finalizeBranch', args: [child] }))
		const settlement = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'settlement' })
		const ledger = await owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'collateralLedger' })
		const collateralStateId = await owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'collateralStateIds', args: [child] })
		const collateralLedger = { abi: collateralLedgerArtifact.abi, address: ledger }
		const [cash, units] = await owner.readContract({ ...collateralLedger, functionName: 'totals', args: [collateralStateId] })
		const deficit = units - cash
		expect(deficit).toBeGreaterThan(0n)
		expect(deficit).toBeLessThan(minimum)
		expect(await childRep(settlement)).toBe(0n)
		const supply = await owner.readContract({ ...rep, functionName: 'totalSupply' })
		const custody = await collateralBalance(owner, fixture.securityPool, settlement)
		const donor = await collateralBalance(owner, fixture.securityPool, other.account.address)
		const collateral = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralToken' })
		await approveToken(other, collateral, settlement)
		await expect(other.writeContract({ abi: repairAbi, address: settlement, functionName: 'topUp', args: [child, deficit - 1n] })).rejects.toThrow('Settlement deficit exceeds maximum')
		// A larger maximum still pulls exactly the live deficit.
		const { result: pulled } = await other.simulateContract({ abi: repairAbi, address: settlement, functionName: 'topUp', args: [child, deficit + unit] })
		expect(pulled).toBe(deficit)
		await writeContractAndWait(other, () => other.writeContract({ abi: repairAbi, address: settlement, functionName: 'topUp', args: [child, deficit + unit] }))
		await expect(other.writeContract({ abi: repairAbi, address: settlement, functionName: 'topUp', args: [child, unit] })).rejects.toThrow('No settlement deficit')
		expect(await collateralBalance(owner, fixture.securityPool, settlement)).toBe(custody + deficit)
		expect(await collateralBalance(owner, fixture.securityPool, other.account.address)).toBe(donor - deficit)
		expect(await owner.readContract({ ...rep, functionName: 'totalSupply' })).toBe(supply)
		const capital = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'capitalLedger', args: [child] })
		await expect(owner.writeContract({ abi: parseAbi(['function recordSettlementRepair(uint256)']), address: capital, functionName: 'recordSettlementRepair', args: [units + 1n] })).rejects.toThrow('Only canonical settlement')
		expect(await owner.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'demandAttoEth' })).toBe(units)
		expect(await owner.readContract({ ...collateralLedger, functionName: 'quoteMint', args: [collateralStateId, fixture.secondQuestionId, unit] })).toBe(unit)
		const infrastructure = getInfraContractAddresses()
		const forker = { abi: forkerArtifact.abi, address: infrastructure.questionForker }
		for (const questionId of [fixture.secondQuestionId, freshQuestionId]) await writeContractAndWait(owner, () => owner.writeContract({ ...forker, functionName: 'materialize', args: [fixture.poolFor(questionId).questionLedger, child, true] }))
		await writeContractAndWait(owner, () => owner.writeContract({ abi: factoryArtifact.abi, address: infrastructure.securityPoolFactory, functionName: 'ensurePriceFeed', args: [fixture.securityPool, child] }))
		const feed = { abi: feedArtifact.abi, address: await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'priceFeed', args: [child] }) }
		await addRepToMigrationBalance(owner, fixture.base.genesisUniverse, 100n * unit)
		await splitMigrationRep(owner, fixture.base.genesisUniverse, 100n * unit, [1])
		await wrapWeth(owner, 100n * unit)
		await approveToken(owner, collateral, feed.address)
		await approveToken(owner, rep.address, feed.address)
		const bounty = await owner.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' })
		await writeContractAndWait(owner, () => owner.writeContract({ ...feed, functionName: 'requestSecurityPoolPrice', args: [unit, 10n * unit, bounty], value: bounty }))
		const reportId = await owner.readContract({ ...feed, functionName: 'pendingReportId' })
		await fixture.base.mockWindow.advanceTime(481n)
		await openOracleSettle(owner, reportId)
		const services = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'settlement' })
		await approveToken(owner, collateral, services)
		const ownerRep = () => owner.readContract({ ...rep, functionName: 'balanceOf', args: [owner.account.address] })
		const beforeRep = await ownerRep()
		expect(await owner.readContract({ ...rep, functionName: 'allowance', args: [owner.account.address, settlement] })).toBe(0n)
		const buy = async (questionId: bigint) => {
			const fee = await owner.readContract({ ...(await settlementOf(owner, fixture.securityPool)), functionName: 'purchaseQuote', args: [child, questionId, unit] })
			return writeContractAndWait(owner, () => owner.writeContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'createCompleteSet', args: [child, questionId, unit, owner.account.address, unit, fee] }))
		}
		// Inherited and fresh questions both mint against collateral alone; no REP is approved or pulled.
		for (const questionId of [fixture.secondQuestionId, freshQuestionId]) {
			const [cashBefore] = await owner.readContract({ ...collateralLedger, functionName: 'totals', args: [collateralStateId] })
			await buy(questionId)
			expect((await owner.readContract({ ...collateralLedger, functionName: 'totals', args: [collateralStateId] }))[0]).toBe(cashBefore + unit)
			expect(await ownerRep()).toBe(beforeRep)
		}
		expect(await childRep(settlement)).toBe(0n)
	})

	test.each([
		{ additionalCount: 0, smallClaim: false, allMature: true },
		{ additionalCount: 0, smallClaim: true, allMature: false },
		{ additionalCount: 0, smallClaim: false, allMature: false },
		{ additionalCount: 4, smallClaim: false, allMature: false },
	])('#2003 repair synchronizes demand with unpaid live claims %o', async ({ additionalCount, smallClaim, allMature }) => {
		const matureAmount = smallClaim ? unit / 100n : 10n * unit
		const owner = fixture.owner()
		const donor = fixture.other()
		const genesis = fixture.base.genesisUniverse
		const additional: bigint[] = []
		for (let index = 1; index <= additionalCount; index++) {
			const data = makeQuestion(`Repair deadline ${index}`, fixture.base.questionData.endTime + BigInt(index) * DAY)
			const id = getQuestionId(data, fixture.base.outcomes)
			await createQuestion(owner, data, fixture.base.outcomes)
			await fixture.register(id)
			additional.push(id)
		}
		await fixture.prepare()
		await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(genesis), functionName: 'transfer', args: [donor.account.address, 5n * unit] }))
		await fixture.deposit(5n * unit, donor)
		const minimum = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'minimumCommitmentAttoEth' })
		await fixture.authorize(minimum, donor)
		await fixture.mint(matureAmount, fixture.base.questionId)
		if (!allMature) await fixture.mint(10n * unit, fixture.secondQuestionId)
		for (const id of additional) await fixture.mint(unit, id)
		const { forks, forkTime, child } = await fixture.forkAndStartYesBranch()
		await fixture.base.mockWindow.setTime(forkTime + 63n * DAY)
		await writeContractAndWait(owner, () => owner.writeContract({ abi: forkArtifact.abi, address: forks, functionName: 'finalizeBranch', args: [child] }))
		let cutoff = forkTime + 67n * DAY
		if (additional.length !== 0) {
			await addRepToMigrationBalance(owner, genesis, 1000n * unit)
			await splitMigrationRep(owner, genesis, 1000n * unit, [1])
			const forker = { abi: forkerArtifact.abi, address: getInfraContractAddresses().questionForker }
			for (const [index, questionId] of additional.entries()) {
				await writeContractAndWait(owner, () => owner.writeContract({ ...forker, functionName: 'materialize', args: [fixture.poolFor(questionId).questionLedger, child, true] }))
				const address = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'getQuestionLedger', args: [questionId, child] })
				const pool = { abi: poolArtifact.abi, address }
				await approveToken(owner, getRepTokenAddress(child), address)
				// Report the last claim just before the cutoff, leaving its
				// deadline on the live side of the repair.
				const last = index === additional.length - 1
				if (last) await fixture.base.mockWindow.setTime(cutoff - 60n)
				const reportHash = await writeContractAndWait(owner, () => owner.writeContract({ ...pool, functionName: 'depositWalletRepToEscalationGame', args: [1, 100n * unit] }))
				if (index === 0) {
					const childReportGas = (await owner.getTransactionReceipt({ hash: reportHash })).gasUsed
					if (process.env['COMMITMENT_REPORT_GAS'] === '1') console.log({ childReportGas })
					expect(childReportGas).toBeLessThan(10_000_000n)
				}
				const game = await owner.readContract({ ...pool, functionName: 'escalationGame' })
				const deadline = await owner.readContract({ abi: gameArtifact.abi, address: game, functionName: 'getEscalationGameEndDate' })
				if (last) expect(deadline).toBeGreaterThan(cutoff)
				else if (cutoff <= deadline) cutoff = deadline + 1n
			}
		}
		await fixture.base.mockWindow.setTime(cutoff)

		const settlement = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'settlement' })
		const ledger = await owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'collateralLedger' })
		const collateralStateId = await owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'collateralStateIds', args: [child] })
		const collateralLedger = { abi: collateralLedgerArtifact.abi, address: ledger }
		const finalState = () => owner.readContract({ ...collateralLedger, functionName: 'question', args: [collateralStateId, fixture.base.questionId] })
		const quote = (question: bigint) => owner.readContract({ ...collateralLedger, functionName: 'redemptionValueAtCheckpoint', args: [collateralStateId, question, question === fixture.base.questionId ? matureAmount : 10n * unit] })
		const capital = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'capitalLedger', args: [child] })
		const demand = () => owner.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'demandAttoEth' })
		const [priorCash] = await owner.readContract({ ...collateralLedger, functionName: 'totals', args: [collateralStateId] })
		expect(await demand()).toBe(priorCash)
		const priorDeficit = (await owner.readContract({ ...collateralLedger, functionName: 'requiredCash', args: [collateralStateId] })) - priorCash
		const [finalPayout] = await quote(fixture.base.questionId)
		const finalizedFirst = additionalCount > 0 || allMature
		if (finalizedFirst) {
			await writeContractAndWait(owner, () => owner.writeContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'finalizeQuestion', args: [child, fixture.base.questionId] }))
			// The mature claim stops needing underwriting at once and still shares the donation below.
			const [liveCash] = await owner.readContract({ ...collateralLedger, functionName: 'totals', args: [collateralStateId] })
			expect(liveCash).toBe(priorCash - finalPayout)
			expect(await demand()).toBe(liveCash)
			expect((await quote(fixture.base.questionId))[0]).toBe(finalPayout)
		}
		expect((await finalState())[1] === 0n).toBe(!finalizedFirst)
		expect(priorDeficit).toBeGreaterThan(0n)

		const collateral = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralToken' })
		await approveToken(donor, collateral, settlement)
		const payerBefore = await collateralBalance(donor, fixture.securityPool, donor.account.address)
		const hash = await writeContractAndWait(donor, () => donor.writeContract({ abi: repairAbi, address: settlement, functionName: 'topUp', args: [child, priorDeficit] }))
		const repairGas = (await donor.getTransactionReceipt({ hash })).gasUsed
		if (process.env['COMMITMENT_REPORT_GAS'] === '1') console.log({ additionalCount, repairGas })
		expect(repairGas).toBeLessThan(1_000_000n)
		for (const [index, id] of additional.entries()) {
			const [, frozenId] = await owner.readContract({ ...collateralLedger, functionName: 'question', args: [collateralStateId, id] })
			expect(frozenId === 0n).toBe(index === additional.length - 1)
		}
		const donated = payerBefore - (await collateralBalance(donor, fixture.securityPool, donor.account.address))
		expect(donated).toBeGreaterThan(0n)
		expect(donated).toBe(priorDeficit)
		expect((await finalState())[1]).not.toBe(0n)
		expect(finalPayout).toBeLessThan(matureAmount)
		expect((await quote(fixture.base.questionId))[0]).toBe(matureAmount)
		const [live] = await owner.readContract({ ...collateralLedger, functionName: 'totals', args: [collateralStateId] })
		expect(await demand()).toBe(live)
		if (allMature) {
			expect(priorCash).toBeGreaterThan(0n)
			expect(live).toBe(0n)
		} else {
			if (smallClaim) expect(live).toBeGreaterThan(priorCash)
			else expect(live).toBeLessThan(priorCash)
			expect((await quote(fixture.secondQuestionId))[0]).toBe(10n * unit)
		}
	})

	test('#2039 providers of an underfunded universe can exit while a winner holds out, and the holder stays repairable', async () => {
		const owner = fixture.owner()
		const other = fixture.other()
		const source = fixture.base.genesisUniverse
		const question = fixture.base.questionId
		const e2e = createE2E(fixture)
		await fixture.prepare()
		await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(source), functionName: 'transfer', args: [other.account.address, 1_000n * unit] }))
		await fixture.deposit(1_000n * unit, other)
		await fixture.authorize(200n * unit, other)
		await fixture.mint(100n * unit, question)
		// Only the first provider follows the branch, so the auction cannot raise the whole deficit.
		const { forks, forkTime } = await fixture.forkAndStartYesBranch()
		const auction = await repairAuctionControls(fixture, { forks, parent: source, outcome: 1, deadline: forkTime + 63n * DAY })
		await auction.report(unit)
		await auction.open()
		await auction.closingQuote(unit)
		await auction.finalize()
		await auction.mock.advanceTime(1n)
		const { child } = auction
		const settlement = await e2e.settlement()
		const capital = { abi: capitalArtifact.abi, address: auction.capital }
		const demand = () => owner.readContract({ ...capital, functionName: 'demandAttoEth' })
		const [cash, units] = await e2e.collateralStateTotals(child)
		expect(cash).toBeLessThan(units)
		expect(await demand()).toBe(cash)
		await writeContractAndWait(other, () => other.writeContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'finalizeQuestion', args: [child, question] }))
		expect(await demand()).toBe(0n)
		const { positionId } = await owner.readContract({ ...capital, functionName: 'ownerAccount', args: [owner.account.address] })
		const { rep } = await owner.readContract({ abi: indexArtifact.abi, address: auction.index, functionName: 'accountOf', args: [positionId] })
		const before = await e2e.rep(child, owner.account.address)
		await writeContractAndWait(owner, async () => owner.writeContract({ ...capital, functionName: 'setCommitment', args: [await currentCommitment(owner, capital.address), 0n] }))
		await writeContractAndWait(owner, () => owner.writeContract({ ...capital, functionName: 'withdrawPrincipal', args: [rep, owner.account.address] }))
		expect((await e2e.rep(child, owner.account.address)) - before).toBe(rep)
		// The donation needs no commitment, because only claims already final receive it.
		await approveToken(owner, await e2e.collateral(), settlement)
		await writeContractAndWait(owner, () => owner.writeContract({ abi: repairAbi, address: settlement, functionName: 'topUp', args: [child, units - cash] }))
		expect(await demand()).toBe(0n)
		const { pool } = await e2e.materialize(fixture.poolFor(question).questionLedger, child)
		await e2e.migrateShares(other, source, 1, [1], question)
		expect((await e2e.redeemShares(other, pool)).cash).toBe(100n * unit)
	})

	test('#1321 a redemption that moves the deficit before inclusion does not revert a bounded repair', async () => {
		const owner = fixture.owner()
		const other = fixture.other()
		const genesis = fixture.base.genesisUniverse
		await fixture.prepare()
		await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(genesis), functionName: 'transfer', args: [other.account.address, 5n * unit] }))
		await fixture.deposit(5n * unit, other)
		const minimum = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'minimumCommitmentAttoEth' })
		await fixture.authorize(minimum, other)
		await fixture.mint(10n * unit, fixture.secondQuestionId)
		const { forks, forkTime, child } = await fixture.forkAndStartYesBranch()
		await fixture.base.mockWindow.setTime(forkTime + 63n * DAY)
		await writeContractAndWait(owner, () => owner.writeContract({ abi: forkArtifact.abi, address: forks, functionName: 'finalizeBranch', args: [child] }))
		const settlement = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'settlement' })
		const ledger = await owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'collateralLedger' })
		const collateralStateId = await owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'collateralStateIds', args: [child] })
		const collateralLedger = { abi: collateralLedgerArtifact.abi, address: ledger }
		const deficit = async () => {
			const [cash] = await owner.readContract({ ...collateralLedger, functionName: 'totals', args: [collateralStateId] })
			return (await owner.readContract({ ...collateralLedger, functionName: 'requiredCash', args: [collateralStateId] })) - cash
		}
		const quoted = await deficit()
		expect(quoted).toBeGreaterThan(0n)
		// A share holder materializes the question in the child, migrates and redeems dust before the donor's transaction.
		const forker = { abi: forkerArtifact.abi, address: getInfraContractAddresses().questionForker }
		const source = fixture.poolFor(fixture.secondQuestionId)
		await writeContractAndWait(other, () => other.writeContract({ ...forker, functionName: 'materialize', args: [source.questionLedger, child, true] }))
		const childPool = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'getQuestionLedger', args: [fixture.secondQuestionId, child] })
		for (const outcome of [0n, 1n, 2n]) await writeContractAndWait(other, () => other.writeContract({ abi: shareArtifact.abi, address: source.shareToken, functionName: 'migrate', args: [genesis * 256n + outcome, [1n]] }))
		const collateral = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralToken' })
		await approveToken(owner, collateral, settlement)
		await writeContractAndWait(other, () => other.writeContract({ abi: poolArtifact.abi, address: childPool, functionName: 'redeemCompleteSet', args: [1_000n, 0n, MAX_UINT256] }))
		const live = await deficit()
		expect(live).toBeLessThan(quoted)
		// The donor signed the stale quote as its maximum; the settlement pulls the live deficit.
		const donor = await collateralBalance(owner, fixture.securityPool, owner.account.address)
		const custody = await collateralBalance(owner, fixture.securityPool, settlement)
		await writeContractAndWait(owner, () => owner.writeContract({ abi: repairAbi, address: settlement, functionName: 'topUp', args: [child, quoted] }))
		expect(await collateralBalance(owner, fixture.securityPool, owner.account.address)).toBe(donor - live)
		expect(await collateralBalance(owner, fixture.securityPool, settlement)).toBe(custody + live)
		expect(await owner.readContract({ ...collateralLedger, functionName: 'isCashFunded', args: [collateralStateId] })).toBe(true)
		expect(await deficit()).toBe(0n)
	})
})
