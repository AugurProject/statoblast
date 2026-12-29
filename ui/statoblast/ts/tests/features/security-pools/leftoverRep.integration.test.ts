import { describe, expect, test } from 'bun:test'
import { loadSecurityPoolCapitalSnapshot, loadSecurityPoolForkSnapshot, loadSecurityPoolPriceSnapshot } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { readTakeoverTerms } from '@zoltar/ui-statoblast-shared/features/security-pools/hooks/useLiquidationTarget.js'
import { loadSecurityPoolReportTakeover } from '@zoltar/ui-statoblast-shared/protocol/securityPoolReportTakeover.js'
import { ReputationToken_ReputationToken as tokenArtifact, statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact } from '../../../../../../solidity/ts/types/contractArtifact'
import { createE2E, NO, YES } from '../../../../../../solidity/ts/tests/auditE2EHarness'
import { branchPriceReports } from '../../../../../../solidity/ts/tests/statoblast/securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from '../../../../../../solidity/ts/tests/statoblast/securityPoolFixture'
import { writeContractAndWait } from '../../../../../../solidity/ts/testSupport/simulator/utils/clients'
import { getRepTokenAddress } from '../../../../../../solidity/ts/testSupport/simulator/utils/contracts/zoltar'

describe('uncollected shares of a branch’s unsold REP against native security pool contracts', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n }, 20_000n)
	const e2e = createE2E(fixture)

	test('takeover quotes count the share that a takeover collects first', async () => {
		const genesis = fixture.base.genesisUniverse
		const owner = fixture.owner()
		const holder = e2e.account(1)
		await fixture.refreshPrice(fixture.base.questionId, unit, fixture.securityPool, 400n * unit)
		for (const [index, pledged, commitment] of [
			[0, 1_500n * unit, 600n * unit],
			[1, 220n * unit, 100n * unit],
			[2, 700n * unit, 300n * unit],
		] as const) {
			const client = e2e.account(index)
			if (index !== 0) await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(genesis), functionName: 'transfer', args: [client.account.address, pledged] }))
			await fixture.deposit(pledged, client)
			await fixture.authorize(commitment, client)
		}
		await fixture.mint(799n * unit, fixture.secondQuestionId, { sender: fixture.other() })
		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime + 1n)
		await e2e.forkOn(e2e.account(6), genesis, fixture.base.questionId)
		await e2e.choose(e2e.account(0), genesis, YES)
		await e2e.choose(holder, genesis, YES)
		await e2e.choose(e2e.account(2), genesis, NO)
		const child = await e2e.startAndActivateBranch(genesis, YES)
		const forked = await loadSecurityPoolForkSnapshot({ client: owner, securityPool: fixture.securityPool, owner: holder.account.address, universeId: genesis })
		expect(forked).toMatchObject({ fork: { chosenCommitment: 1_000n * unit, frozen: true, migrationPrepared: true }, branch: { chosenPledgedAttoRep: 1_720n * unit, ready: true } })

		const share = (700n * unit * 220n) / 1_720n
		await e2e.migrateWalletRep(owner, genesis, 5_000n * unit, [YES])
		await (await branchPriceReports(fixture, genesis, YES)).report((unit * 135n) / 100n, 90n * unit)
		const load = (address: `0x${string}`) => loadSecurityPoolCapitalSnapshot({ client: owner, securityPool: fixture.securityPool, owner: address, universeId: child })
		const [held, bidder] = await Promise.all([load(holder.account.address), load(owner.account.address)])
		const id = held.ownerAccount.positionId
		const rawPosition = await owner.readContract({ abi: indexArtifact.abi, address: held.commitmentIndex, functionName: 'accountOf', args: [id] })
		expect(rawPosition.rep).toBe(220n * unit)
		expect(await owner.readContract({ abi: indexArtifact.abi, address: held.commitmentIndex, functionName: 'isShort', args: [id] })).toBe(true)
		expect(held.positions[0]).toMatchObject({ rep: 220n * unit + share, liquidationStarted: 0n })
		// The takeover quote agrees with the account view: with its share the position is healthy.
		const terms = await readTakeoverTerms(owner, { ...bidder, collateral: { symbol: 'WETH', decimals: 18 } }, id, bidder.blockNumber)
		expect(terms.position).toMatchObject({ rep: 220n * unit + share, maxHealthyPrice: held.positions[0]?.maxHealthyPrice })
		expect(terms).toMatchObject({ started: 0n, liquidationTerms: [0n, 0n, 0n] })

		// A new report starts a liquidation only if it leaves the position short with its share.
		await fixture.base.mockWindow.advanceTime(7_201n)
		const price = await loadSecurityPoolPriceSnapshot({ client: owner, securityPool: fixture.securityPool, universeId: child, owner: owner.account.address })
		const project = (rep: bigint) => loadSecurityPoolReportTakeover(owner, price, held.underwriterLedger, id, { amountRawCollateral: 90n * unit, rep: 90n * rep })
		const healthy = await project((unit * 135n) / 100n)
		expect(healthy.position).toMatchObject({ rep: 220n * unit + share, liquidationStarted: 0n })
		const short = await project(2n * unit)
		expect(short.position.rep).toBe(220n * unit + share)
		expect(short.position.liquidationStarted).toBeGreaterThan(0n)
		expect(short.funder.rep).toBe(bidder.positions[0]?.rep ?? 0n)
	}, 300_000)
})
