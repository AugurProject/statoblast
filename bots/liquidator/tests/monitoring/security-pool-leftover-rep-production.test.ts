import { securityPoolUnderwriterLedgerAbi as capitalAbi, securityPoolCommitmentIndexAbi as indexAbi, erc20Abi } from '@zoltar/bot-shared/contracts/abi'
import { createPublicClient } from '@zoltar/bot-shared/ethereum'
import { custom } from '@zoltar/bot-shared/ethereum/rpc-transport'
import { mainnet } from '@zoltar/core-shared/evm/ethereum'
import { SECURITY_POOL_REPORT_TAKEOVER_BATCH_GAS, SECURITY_POOL_REPORT_TAKEOVER_WITH_SHARE_BATCH_GAS, securityPoolTakeoverSource } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { describe, expect, test } from 'bun:test'
import { createE2E, NO, YES } from '../../../../solidity/ts/tests/auditE2EHarness'
import { branchPriceReports } from '../../../../solidity/ts/tests/statoblast/securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from '../../../../solidity/ts/tests/statoblast/securityPoolFixture'
import { writeContractAndWait } from '../../../../solidity/ts/testSupport/simulator/utils/clients'
import { MAX_UINT256 } from '../../../../solidity/ts/testSupport/simulator/utils/constants'
import { getInfraContractAddresses } from '../../../../solidity/ts/testSupport/simulator/utils/contracts/deployStatoblast'
import { getRepTokenAddress, getZoltarAddress } from '../../../../solidity/ts/testSupport/simulator/utils/contracts/zoltar'
import { approveToken } from '../../../../solidity/ts/testSupport/simulator/utils/utilities'
import { reportCandidates } from '../../src/core/security-pool-report-strategy.ts'
import { securityPoolTakeoverPlan } from '../../src/core/security-pool-strategy.ts'
import { loadSecurityPoolObservation } from '../../src/monitoring/security-pool-monitor.ts'
import { loadReportConditions } from '../../src/monitoring/security-pool-report-conditions.ts'
import { securityPoolSettings } from '../support/security-pool-observation.ts'

describe('uncollected leftover REP of a fork branch', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n }, 20_000n)
	const e2e = createE2E(fixture)

	/** Two owners choose Yes and share the 700 REP of a third, which nobody buys. The second holds 220 REP for 100 commitment, about 310 REP with its share. */
	async function shortBranch(price: bigint) {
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
		await (await branchPriceReports(fixture, genesis, YES)).report(price, 90n * unit)
		await fixture.base.mockWindow.advanceTime(3_600n)

		const ledger = { abi: capitalAbi, address: await e2e.capital(child) } as const
		const holder = e2e.account(1)
		const keeper = e2e.account(5)
		const reader = createPublicClient({ chain: mainnet, transport: custom(fixture.base.mockWindow) })
		const settings = securityPoolSettings()
		settings.deployment.securityPoolFactory = getInfraContractAddresses().securityPoolFactory
		settings.deployment.zoltar = getZoltarAddress()
		settings.deployment.multicall3 = getInfraContractAddresses().multicall3
		const scope = { address: fixture.securityPool, universeId: child, nextPositionId: 1n, sweepEnd: 0n }
		settings.selectedSecurityPools = [scope]
		settings.approvedUniverses = [child]
		const observe = async (wallet = keeper) => {
			const observation = await loadSecurityPoolObservation(reader, settings, wallet.account.address, scope, await reader.getBlockNumber())
			const position = observation.positions.find(candidate => candidate.owner === holder.account.address)
			if (position === undefined) throw new Error('Position missing')
			return { observation, position }
		}
		const indexed = async (id: bigint) => {
			const address = await reader.readContract({ ...ledger, functionName: 'commitmentIndex' })
			const [account, terms] = await Promise.all([reader.readContract({ address, abi: indexAbi, functionName: 'accountOf', args: [id] }), reader.readContract({ address, abi: indexAbi, functionName: 'liquidationTerms', args: [id] })])
			return { account, terms }
		}
		const collect = () => writeContractAndWait(owner, () => owner.writeContract({ ...ledger, functionName: 'collectLeftoverRep', args: [holder.account.address] }))
		return { child, owner, holder, keeper, reader, ledger, settings, observe, indexed, collect }
	}

	const share = (700n * unit * 220n) / 1_720n

	test('a position that only looks short is no takeover or report target', async () => {
		const { observe, indexed, collect, settings } = await shortBranch((unit * 135n) / 100n)
		const { observation, position } = await observe()
		const stored = await indexed(position.id)
		expect(stored.account.rep).toBe(220n * unit)
		expect(stored.terms[7]).toBeGreaterThan(0n)
		expect(position).toMatchObject({ rep: 220n * unit + share, uncollectedAttoRep: share, liquidationStarted: 0n, liquidationEpoch: 0n, backedByUncollectedRep: true })
		settings.securityPoolPolicy.targetHealthFactorBps = 10_000n
		expect(securityPoolTakeoverPlan(observation, position, settings, 0n, true).plan).toBeUndefined()
		// A report cannot start a liquidation that the index already counts as open.
		expect(reportCandidates(observation, 3n * unit).map(({ id }) => id)).not.toContain(position.id)
		await collect()
		const collected = await observe()
		expect(collected.position).toMatchObject({ rep: position.rep, liquidationStarted: 0n })
		expect(collected.position.uncollectedAttoRep).toBeUndefined()
		expect(collected.observation.snapshot.healthyCommitmentRawCollateral).toBe(position.poolHealthyRawCollateral ?? 0n)
		expect(reportCandidates(collected.observation, 3n * unit).map(({ id }) => id)).toContain(position.id)
	})

	test('a report reserves gas to collect the share of the wallet that funds its takeover', async () => {
		const { holder, reader, settings, observe, collect } = await shortBranch(2n * unit)
		const conditions = async () => {
			const loaded = await loadReportConditions(reader, (await observe(holder)).observation, settings.deployment.multicall3, 2n * unit)
			if (loaded.status !== 'open') throw new Error(`Report is ${loaded.status}`)
			return loaded
		}
		const before = await conditions()
		expect(before.takeoverBatchGas).toBe(SECURITY_POOL_REPORT_TAKEOVER_WITH_SHARE_BATCH_GAS)
		await collect()
		const after = await conditions()
		expect(after.takeoverBatchGas).toBe(SECURITY_POOL_REPORT_TAKEOVER_BATCH_GAS)
		expect(before.funding.bounty).toBeGreaterThan(after.funding.bounty)
	})

	test('a short position is quoted on the terms its takeover gets', async () => {
		const { child, owner, holder, keeper, reader, ledger, observe, indexed, collect } = await shortBranch(2n * unit)
		const token = getRepTokenAddress(child)
		await writeContractAndWait(owner, () => owner.writeContract({ abi: erc20Abi, address: token, functionName: 'transfer', args: [keeper.account.address, 1_000n * unit] }))
		await approveToken(keeper, token, ledger.address)
		await writeContractAndWait(keeper, () => keeper.writeContract({ ...ledger, functionName: 'deposit', args: [1_000n * unit] }))
		const { observation, position } = await observe()
		expect(position).toMatchObject({ rep: 220n * unit + share, uncollectedAttoRep: share, backedByUncollectedRep: false })
		expect(position.liquidationStarted).toBeGreaterThan(0n)
		const stored = await indexed(position.id)
		const quote = securityPoolTakeoverSource(observation.snapshot, position, keeper.account.address)
		const indexOnly = securityPoolTakeoverSource(observation.snapshot, { ...position, rep: stored.account.rep, liquidationTerms: [stored.terms[0], stored.terms[1], stored.terms[2]] }, keeper.account.address)
		const takeOver = (terms: typeof quote) =>
			reader.simulateContract({
				...ledger,
				account: keeper.account.address,
				functionName: 'takeOverWithBounds',
				args: [
					position.id,
					terms.maximumTakeoverCommitment,
					terms.maximumTakeoverReward,
					1_000n * unit,
					{ maximumOwnerPrincipal: MAX_UINT256, maximumOwnerCommitment: MAX_UINT256, expectedTargetHealthFactorBps: 10_000n, expectedAcceptedPriceEpoch: observation.acceptedPriceEpoch, liquidationEpoch: position.liquidationEpoch },
				],
			})
		expect(quote.maximumTakeoverReward).toBeGreaterThan(0n)
		await expect(takeOver(quote)).resolves.toBeDefined()
		// Without the share the reward looks larger than the ledger pays.
		expect(indexOnly.maximumTakeoverReward).toBeGreaterThan(quote.maximumTakeoverReward)
		await expect(takeOver(indexOnly)).rejects.toThrow('Takeover reward below minimum')
		await collect()
		const collected = await observe()
		expect(collected.position).toMatchObject({ owner: holder.account.address, rep: position.rep, commitment: position.commitment, maxHealthyPrice: position.maxHealthyPrice, liquidationTerms: position.liquidationTerms, liquidationEpoch: position.liquidationEpoch })
		expect(collected.observation.snapshot.healthyCommitmentRawCollateral).toBe(position.poolHealthyRawCollateral ?? 0n)
	})
})
