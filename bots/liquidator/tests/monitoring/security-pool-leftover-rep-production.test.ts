import { erc20Abi } from '@zoltar/bot-shared/contracts/abi'
import { createPublicClient } from '@zoltar/bot-shared/ethereum'
import { custom } from '@zoltar/bot-shared/ethereum/rpc-transport'
import { mainnet } from '@zoltar/core-shared/evm/ethereum'
import { describe, expect, test } from 'bun:test'
import { createE2E, NO, YES } from '../../../../solidity/ts/tests/forkLifecycleHarness'
import { branchPriceReports } from '../../../../solidity/ts/tests/statoblast/securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from '../../../../solidity/ts/tests/statoblast/securityPoolFixture'
import { writeContractAndWait } from '../../../../solidity/ts/testSupport/simulator/utils/clients'
import { getInfraContractAddresses } from '../../../../solidity/ts/testSupport/simulator/utils/contracts/deployStatoblast'
import { getRepTokenAddress, getZoltarAddress } from '../../../../solidity/ts/testSupport/simulator/utils/contracts/zoltar'
import { reportCandidates } from '../../src/core/security-pool-report-strategy.ts'
import { securityPoolTakeoverPlan } from '../../src/core/security-pool-strategy.ts'
import { loadSecurityPoolObservation } from '../../src/monitoring/security-pool-monitor.ts'
import { securityPoolSettings } from '../support/security-pool-observation.ts'

describe('leftover REP of a fork branch', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n }, 20_000n)
	const e2e = createE2E(fixture)

	test('a position that is backed only with its share is no takeover target until the price rises', async () => {
		// Two owners choose Yes and share the 700 REP of a third by commitment. The second gets 100 of it on top of its 220.
		const genesis = fixture.base.genesisUniverse
		const owner = fixture.owner()
		await fixture.refreshPrice(fixture.base.questionId, unit, fixture.securityPool, 400n * unit)
		for (const [index, [pledged, commitment]] of (
			[
				[1_500n, 600n],
				[220n, 100n],
				[700n, 300n],
			] as const
		).entries()) {
			const client = e2e.account(index)
			if (index !== 0) await writeContractAndWait(owner, () => owner.writeContract({ abi: erc20Abi, address: getRepTokenAddress(genesis), functionName: 'transfer', args: [client.account.address, pledged * unit] }))
			await fixture.deposit(pledged * unit, client)
			await fixture.authorize(commitment * unit, client)
		}
		await fixture.mint(799n * unit, fixture.secondQuestionId, { sender: fixture.other() })
		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime + 1n)
		await e2e.forkOn(e2e.account(6), genesis, fixture.base.questionId)
		for (const [index, choice] of [YES, YES, NO].entries()) await e2e.choose(e2e.account(index), genesis, choice)
		const child = await e2e.startAndActivateBranch(genesis, YES)
		await e2e.migrateWalletRep(owner, genesis, 5_000n * unit, [YES])
		await (await branchPriceReports(fixture, genesis, YES)).report((unit * 135n) / 100n, 90n * unit)

		const reader = createPublicClient({ chain: mainnet, transport: custom(fixture.base.mockWindow) })
		const settings = securityPoolSettings()
		settings.deployment.securityPoolFactory = getInfraContractAddresses().securityPoolFactory
		settings.deployment.zoltar = getZoltarAddress()
		settings.deployment.multicall3 = getInfraContractAddresses().multicall3
		settings.securityPoolPolicy.targetHealthFactorBps = 10_000n
		const scope = { address: fixture.securityPool, universeId: child, nextPositionId: 1n, sweepEnd: 0n }
		settings.selectedSecurityPools = [scope]
		settings.approvedUniverses = [child]
		const observation = await loadSecurityPoolObservation(reader, settings, e2e.account(5).account.address, scope, await reader.getBlockNumber())
		const position = observation.positions.find(candidate => candidate.owner === e2e.account(1).account.address)
		if (position === undefined) throw new Error('Position missing')
		expect(position).toMatchObject({ rep: 320n * unit, commitment: 100n * unit, liquidationStarted: 0n, liquidationEpoch: 0n })
		expect(observation.snapshot).toMatchObject({ totalPledgedAttoRep: 2_420n * unit, healthyCommitmentRawCollateral: 700n * unit })
		expect(securityPoolTakeoverPlan(observation, position, settings, 0n, true).plan).toBeUndefined()
		expect(reportCandidates(observation, (unit * 3n) / 2n).map(({ id }) => id)).not.toContain(position.id)
		expect(reportCandidates(observation, 3n * unit).map(({ id }) => id)).toContain(position.id)
	}, 300_000)
})
