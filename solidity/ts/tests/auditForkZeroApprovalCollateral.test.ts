import { describe, expect, test } from 'bun:test'
import { encodeDeployData, zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact, statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact, test_statoblast_CollateralTestToken_CollateralTestToken as tokenArtifact } from '../types/contractArtifact'
import { deployContract } from '../testSupport/deployContract'
import { writeContractAndWait } from '../testSupport/simulator/utils/clients'
import { MAX_UINT256 } from '../testSupport/simulator/utils/constants'
import { getRepTokenAddress } from '../testSupport/simulator/utils/contracts/zoltar'
import { openOracleSettle } from '../testSupport/simulator/utils/contracts/statoblast'
import { approveToken } from '../testSupport/simulator/utils/utilities'
import { createE2E, NO, YES } from './auditE2EHarness'
import { securityPoolEconomics, unit, useSecurityPoolFixture } from './statoblast/securityPoolFixture'

describe('fork activation with collateral that rejects zero approvals', () => {
	const fixture = useSecurityPoolFixture()

	test('#2159 branches that raise no auction money activate', async () => {
		const owner = fixture.owner()
		const universe = fixture.base.genesisUniverse
		const address = await deployContract(owner, encodeDeployData({ abi: tokenArtifact.abi, bytecode: `0x${tokenArtifact.evm.bytecode.object}`, args: [18] }))
		const token = { abi: tokenArtifact.abi, address }
		await writeContractAndWait(owner, () => owner.writeContract({ ...token, functionName: 'setRejectsZeroApproval', args: [true] }))
		await expect(owner.simulateContract({ ...token, functionName: 'approve', args: [fixture.securityPool, 0n], account: owner.account })).rejects.toThrow('Zero approval rejected')
		for (const holder of [owner, fixture.other()]) await writeContractAndWait(owner, () => owner.writeContract({ ...token, functionName: 'mint', args: [holder.account.address, 10_000n * unit] }))

		// No holding fee, so the branch cash below is exactly the collateral paid in.
		const securityPool = await fixture.deploySecurityPool(undefined, { ...securityPoolEconomics, annualFeeBps: 0n }, { collateralToken: address })
		await fixture.register(fixture.base.questionId, securityPool)
		await fixture.deposit(1_000n * unit, owner, securityPool)
		const feed = { abi: feedArtifact.abi, address: await owner.readContract({ abi: securityPoolArtifact.abi, address: securityPool, functionName: 'priceFeed', args: [universe] }) }
		await approveToken(owner, address, feed.address)
		await approveToken(owner, getRepTokenAddress(universe), feed.address)
		const bounty = await owner.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' })
		await writeContractAndWait(owner, () => owner.writeContract({ ...feed, functionName: 'requestSecurityPoolPrice', args: [unit, 100n * unit, bounty, MAX_UINT256], value: bounty }))
		const report = await owner.readContract({ ...feed, functionName: 'pendingReportId' })
		await fixture.base.mockWindow.advanceTime(481n)
		await openOracleSettle(owner, report)
		await fixture.authorize(200n * unit, owner, securityPool)
		await fixture.mint(100n * unit, fixture.base.questionId, { namespace: securityPool })

		const e2e = createE2E({ ...fixture, securityPool })
		await e2e.forkOn(owner, universe, await e2e.unrelatedQuestion('Unrelated fork'))
		await e2e.choose(owner, universe, YES)
		const coordinator = await e2e.coordinator()
		const custody = await e2e.settlement()
		const repairAuction = (child: bigint) => owner.readContract({ ...coordinator, functionName: 'repairAuctions', args: [child] })

		// The only underwriter chose Yes, so Yes is fully backed and has no auction. No has one, but nobody bids.
		const yes = await e2e.startBranch(universe, YES)
		const no = await e2e.startBranch(universe, NO)
		expect(await repairAuction(yes)).toBe(zeroAddress)
		expect(await repairAuction(no)).not.toBe(zeroAddress)

		for (const { outcome, child, cash } of [
			{ outcome: YES, child: yes, cash: 100n * unit },
			{ outcome: NO, child: no, cash: 0n },
		]) {
			await e2e.activateBranch(universe, outcome)
			expect(await owner.readContract({ ...coordinator, functionName: 'isReady', args: [child] })).toBe(true)
			expect((await e2e.collateralStateTotals(child))[0]).toBe(cash)
			expect(await owner.readContract({ ...token, functionName: 'allowance', args: [coordinator.address, custody] })).toBe(0n)
		}
		expect(await e2e.cash(custody)).toBe(100n * unit)
	})
})
