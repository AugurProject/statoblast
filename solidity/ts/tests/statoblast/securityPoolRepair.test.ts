import { describe, expect, test } from 'bun:test'
import { zeroAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact,
	statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as forkArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as settlementArtifact,
	statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as claimLedgerArtifact,
	ReputationToken_ReputationToken as tokenArtifact,
} from '../../types/contractArtifact'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { DAY } from '../../testSupport/simulator/utils/constants'
import { getRepTokenAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'
import { createE2E } from '../auditE2EHarness'
import { repairAuctionControls } from './securityPoolCollateralRepairAuctionFixture'

describe('Statoblast: underfunded settlement', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })

	test('#1247 unchosen backing below the minimum commitment is burned without an auction, and the child stays underfunded by less than that minimum', async () => {
		const owner = fixture.owner()
		const other = fixture.other()
		await fixture.prepare()
		await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(fixture.base.genesisUniverse), functionName: 'transfer', args: [other.account.address, 5n * unit] }))
		await fixture.deposit(5n * unit, other)
		const minimum = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'minimumCommitmentRawCollateral' })
		await fixture.authorize(minimum, other)
		await fixture.mint(10n * unit, fixture.secondQuestionId)
		const { forks, forkTime, child } = await fixture.forkAndStartContestedYesBranch()
		expect(await owner.readContract({ abi: forkArtifact.abi, address: forks, functionName: 'repairAuctions', args: [child] })).toBe(zeroAddress)
		// The shortfall is below the minimum commitment, so no auction sells the backing that chose No: starting the branch burns it.
		const rep = { abi: tokenArtifact.abi, address: getRepTokenAddress(child) }
		const childRep = (holder: Address) => owner.readContract({ ...rep, functionName: 'balanceOf', args: [holder] })
		const capitalAddress = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'underwriterLedger', args: [child] })
		expect(await childRep(forks)).toBe(0n)
		expect(await owner.readContract({ ...rep, functionName: 'totalSupply' })).toBe((await childRep(capitalAddress)) + (await childRep(owner.account.address)))
		await fixture.base.mockWindow.setTime(forkTime + 63n * DAY)
		await writeContractAndWait(owner, () => owner.writeContract({ abi: forkArtifact.abi, address: forks, functionName: 'activateBranch', args: [child] }))
		const settlement = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
		const ledger = await owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'claimLedger' })
		const collateralStateId = await owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'collateralStateIds', args: [child] })
		const claimLedger = { abi: claimLedgerArtifact.abi, address: ledger }
		const [cash, units] = await owner.readContract({ ...claimLedger, functionName: 'totals', args: [collateralStateId] })
		const deficit = units - cash
		expect(deficit).toBeGreaterThan(0n)
		expect(deficit).toBeLessThan(minimum)
		expect(await childRep(settlement)).toBe(0n)
	})

	test('#2039 providers of an underfunded universe can exit while a winner holds out, and the holder keeps its proportional payout', async () => {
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
		// The other provider follows No, so the auction cannot raise the whole deficit.
		const { forks, forkTime } = await fixture.forkAndStartContestedYesBranch()
		const auction = await repairAuctionControls(fixture, { forks, parent: source, outcome: 1, deadline: forkTime + 63n * DAY })
		await auction.report(unit)
		await auction.open()
		await auction.closingQuote(unit)
		await auction.finalize()
		await auction.mock.advanceTime(1n)
		const { child } = auction
		const settlement = await e2e.settlement()
		const capital = { abi: capitalArtifact.abi, address: auction.capital }
		const demand = () => owner.readContract({ ...capital, functionName: 'demandRawCollateral' })
		// Activation reserved the fork question at the impaired rate, and finalizing it again changes nothing.
		const [, cash] = await e2e.collateralStateQuestionClaim(child, question)
		expect(cash).toBeGreaterThan(0n)
		expect(cash).toBeLessThan(100n * unit)
		expect(await demand()).toBe(0n)
		await writeContractAndWait(other, () => other.writeContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'finalizeQuestion', args: [child, question] }))
		expect(await demand()).toBe(0n)
		const { positionId } = await owner.readContract({ ...capital, functionName: 'ownerAccount', args: [owner.account.address] })
		const { rep } = await owner.readContract({ abi: indexArtifact.abi, address: auction.index, functionName: 'accountOf', args: [positionId] })
		const before = await e2e.rep(child, owner.account.address)
		await writeContractAndWait(owner, () => owner.writeContract({ ...capital, functionName: 'setCommitment', args: [0n] }))
		await writeContractAndWait(owner, () => owner.writeContract({ ...capital, functionName: 'withdrawPrincipal', args: [rep, owner.account.address] }))
		expect((await e2e.rep(child, owner.account.address)) - before).toBe(rep)
		const { pool } = await e2e.materialize(fixture.poolFor(question).questionLedger, child)
		await e2e.migrateShares(other, source, 1, [1], question)
		expect((await e2e.redeemShares(other, pool)).cash).toBe(cash)
	})
})
