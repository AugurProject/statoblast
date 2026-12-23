import { describe, expect, test } from 'bun:test'
import { encodeAbiParameters, keccak256 } from '@zoltar/core-shared/evm/ethereum'
import { ReputationToken_ReputationToken as tokenArtifact, statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact, statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact } from '../../types/contractArtifact'
import { wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { DAY } from '../../testSupport/simulator/utils/constants'
import { getRepTokenAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { getChildUniverseId } from '../../testSupport/simulator/utils/utilities'
import { createE2E, NO, YES } from '../auditE2EHarness'
import { repairAuctionControls } from './securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'

const COMMITMENT = 200n * unit
const CLAIMS = 300n * unit

// Two equal, fully backed providers with a 2x multiplier. The attacker holds every No share and chooses No; Yes is true.
describe('Economics of a false branch choice', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	const e2e = createE2E(fixture)
	const source = () => fixture.base.genesisUniverse
	const branch = (outcome: number) => getChildUniverseId(source(), outcome)
	const shareId = (outcome: number) => BigInt(keccak256(encodeAbiParameters([{ type: 'uint256' }, { type: 'uint8' }], [source(), outcome])))

	/** `price` is attoREP per collateral at the fork, from a price of 1 when the providers committed. */
	const run = async (price: bigint) => {
		const honest = fixture.owner()
		const attacker = fixture.other()
		const victim = e2e.account(2)
		await wrapWeth(honest, 1_000n * unit)
		await fixture.prepare(2_500n * unit, COMMITMENT)
		const capital = { abi: capitalArtifact.abi, address: fixture.underwriterLedger }
		const pledge = await honest.readContract({ ...capital, functionName: 'requiredRep', args: [COMMITMENT, 10_000n] })
		await writeContractAndWait(honest, () => honest.writeContract({ ...capital, functionName: 'withdrawPrincipal', args: [2_500n * unit - pledge, honest.account.address] }))
		await writeContractAndWait(honest, () => honest.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(source()), functionName: 'transfer', args: [attacker.account.address, pledge] }))
		await fixture.deposit(pledge, attacker)
		await fixture.authorize(COMMITMENT, attacker)
		const mock = fixture.base.mockWindow
		await mock.setTime(fixture.base.questionData.endTime - 10_800n)
		await fixture.refreshPrice()
		await fixture.mint(CLAIMS, fixture.base.questionId, { sender: attacker })
		for (const outcome of [0, YES]) {
			const amount = await e2e.shareBalance(attacker.account.address, source(), outcome)
			await writeContractAndWait(attacker, () => attacker.writeContract({ ...e2e.shares(), functionName: 'safeTransferFrom', args: [attacker.account.address, victim.account.address, shareId(outcome), amount, '0x'] }))
		}
		await fixture.refreshPrice(fixture.base.questionId, price)
		const { forks, forkTime } = await fixture.forkAndStartContestedYesBranch()
		await e2e.startBranch(source(), NO)
		const deadline = forkTime + 63n * DAY
		const auction = await repairAuctionControls(fixture, { forks, parent: source(), outcome: YES, deadline })
		await auction.report(price)
		await auction.open()
		const read = (functionName: 'targetLots' | 'minimumCollateralAttoRepPerLot') => honest.readContract({ abi: auctionArtifact.abi, address: auction.auction, functionName })
		await auction.bid(honest, await read('targetLots'), await read('minimumCollateralAttoRepPerLot'))
		await mock.setTime(deadline - 1_000n)
		await auction.report(price)
		await auction.finalize()
		await e2e.activateBranch(source(), NO)
		const question = fixture.poolFor(fixture.base.questionId).questionLedger
		const [yes, no] = [await e2e.materialize(question, branch(YES)), await e2e.materialize(question, branch(NO))]
		await e2e.migrateShares(victim, source(), YES, [YES])
		await e2e.migrateShares(attacker, source(), NO, [NO])
		const holders = (await e2e.redeemShares(victim, yes.pool)).cash
		return { holders, attackerNet: (await e2e.redeemShares(attacker, no.pool)).cash - (pledge * unit) / price }
	}

	test('with unchanged REP the auction makes holders whole and the false choice loses', async () => {
		const { holders, attackerNet } = await run(unit)
		expect(holders).toBeGreaterThanOrEqual(CLAIMS - 1_000n)
		expect(attackerNet).toBeLessThan(0n)
	})

	test('with REP down 50% the false choice still loses, but the auction cannot raise the whole shortfall', async () => {
		const { holders, attackerNet } = await run(2n * unit)
		expect(holders).toBeGreaterThan(245n * unit)
		expect(holders).toBeLessThan(255n * unit)
		expect(attackerNet).toBeLessThan(0n)
	})

	// The known limit of the design: REP worth less than the collateral cannot protect holders at a fork.
	test('with REP down 80% the false choice pays and holders lose', async () => {
		const { holders, attackerNet } = await run(5n * unit)
		expect(holders).toBeGreaterThan(185n * unit)
		expect(holders).toBeLessThan(195n * unit)
		expect(attackerNet).toBeGreaterThan(0n)
	})
})
