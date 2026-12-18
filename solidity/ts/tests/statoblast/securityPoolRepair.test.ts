import { describe, expect, test } from 'bun:test'
import {
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact,
	statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as forkArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as settlementArtifact,
	statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as claimLedgerArtifact,
	ReputationToken_ReputationToken as tokenArtifact,
} from '../../types/contractArtifact'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { BURN_ADDRESS, DAY } from '../../testSupport/simulator/utils/constants'
import { getRepTokenAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { addressString } from '../../testSupport/simulator/utils/bigint'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'
import { createE2E } from '../auditE2EHarness'
import { repairAuctionControls } from './securityPoolCollateralRepairAuctionFixture'

describe('Statoblast: underfunded settlement', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })

	// One minimum-size provider follows No, so the Yes child is short by less than one minimum lot.
	const startShortChild = async () => {
		const owner = fixture.owner()
		const other = fixture.other()
		await fixture.prepare()
		await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(fixture.base.genesisUniverse), functionName: 'transfer', args: [other.account.address, 5n * unit] }))
		await fixture.deposit(5n * unit, other)
		const minimum = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'minimumCommitmentRawCollateral' })
		await fixture.authorize(minimum, other)
		await fixture.mint(10n * unit, fixture.secondQuestionId)
		const { forks, forkTime } = await fixture.forkAndStartContestedYesBranch()
		const controls = await repairAuctionControls(fixture, { forks, parent: fixture.base.genesisUniverse, outcome: 1, deadline: forkTime + 63n * DAY })
		const auction = { abi: auctionArtifact.abi, address: controls.auction }
		const shortfall = await owner.readContract({ ...auction, functionName: 'shortfallRawCollateral' })
		expect(shortfall).toBeGreaterThan(0n)
		expect(shortfall).toBeLessThan(minimum)
		// The auction sells a single lot of the minimum commitment, larger than the shortfall.
		expect(await owner.readContract({ ...auction, functionName: 'targetLots' })).toBe(1n)
		expect(await owner.readContract({ ...auction, functionName: 'lotRawCollateral' })).toBe(minimum)
		await controls.report(unit)
		await controls.open()
		const settlement = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
		const claimLedger = { abi: claimLedgerArtifact.abi, address: await owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'claimLedger' }) }
		const totals = async () => {
			const collateralStateId = await owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'collateralStateIds', args: [controls.child] })
			const [cash, units] = await owner.readContract({ ...claimLedger, functionName: 'totals', args: [collateralStateId] })
			return { collateralStateId, cash, units }
		}
		const collateral = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralToken' })
		const burned = () => owner.readContract({ abi: tokenArtifact.abi, address: collateral, functionName: 'balanceOf', args: [addressString(BURN_ADDRESS)] })
		return { ...controls, auctionContract: auction, minimum, shortfall, totals, burned, claimLedger }
	}

	test('#1247 a shortfall below the minimum commitment sells one minimum lot, burns the excess and fully funds the child', async () => {
		const context = await startShortChild()
		const floor = await context.owner.readContract({ ...context.auctionContract, functionName: 'minimumCollateralAttoRepPerLot' })
		await context.bid(context.owner, 1n, floor)
		await context.closingQuote()
		const burnedBefore = await context.burned()
		await context.finalize()
		expect((await context.burned()) - burnedBefore).toBe(context.minimum - context.shortfall)
		const { collateralStateId, cash, units } = await context.totals()
		expect(cash).toBe(units)
		// Purchases reopen at par in the repaired child.
		expect(await context.owner.readContract({ ...context.claimLedger, functionName: 'quoteMint', args: [collateralStateId, fixture.secondQuestionId, unit] })).toBe(unit)
	})

	test('#1247 a one-lot auction nobody fills burns the unchosen REP and leaves the child short by less than the minimum', async () => {
		const context = await startShortChild()
		await context.closingQuote()
		await context.finalize()
		expect(await context.balance(context.forks)).toBe(0n)
		expect(await context.balance(context.auction)).toBe(0n)
		const { cash, units } = await context.totals()
		expect(units - cash).toBe(context.shortfall)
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
