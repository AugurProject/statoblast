import { describe, expect, test } from 'bun:test'
import { parseAbi } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact, ReputationToken_ReputationToken as tokenArtifact } from '../../types/contractArtifact'
import { settlementOf } from '../../testSupport/securityPoolModules'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { approveToken } from '../../testSupport/simulator/utils/utilities'
import { createE2E } from '../auditE2EHarness'
import { prepareSecurityPoolCollateralRepairAuction } from './securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'

const removedDonationAbi = parseAbi(['function topUp(uint256 universeId,uint256 maximumCash) returns (uint256)'])

describe('Statoblast: collateral sent to an underfunded child', () => {
	const fixture = useSecurityPoolFixture()
	const e2e = createE2E(fixture)
	const capitalAt = (address: `0x${string}`) => ({ abi: capitalArtifact.abi, address })

	test('#2073 nobody can raise the demand of an underfunded child by sending it collateral', async () => {
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture, 10n * unit, fixture.secondQuestionId)
		const { owner, other } = context
		await context.report()
		await context.open()
		await context.closingQuote()
		await context.finalize()
		const capital = capitalAt(context.capital)
		const settlement = await settlementOf(owner, fixture.securityPool)
		const ledger = await e2e.claimLedger()
		const stateId = await e2e.collateralStateId(context.child)
		await writeContractAndWait(owner, () => owner.writeContract({ ...capital, functionName: 'checkpoint', args: [] }))
		const state = async () => ({
			demand: await owner.readContract({ ...capital, functionName: 'demandRawCollateral' }),
			cash: (await e2e.collateralStateTotals(context.child))[0],
			funded: await owner.readContract({ ...ledger, functionName: 'isCashFunded', args: [stateId] }),
			mintCapacity: await owner.readContract({ ...settlement, functionName: 'availableMintCapacity', args: [context.child] }),
			payout: await owner.readContract({ ...ledger, functionName: 'redemptionValueAtCheckpoint', args: [stateId, fixture.secondQuestionId, 10n * unit] }),
		})
		const before = await state()
		expect(before.funded).toBe(false)
		expect(before.demand).toBe(before.cash)
		const collateral = await e2e.collateral()
		await approveToken(other, collateral, settlement.address)
		await expect(writeContractAndWait(other, () => other.writeContract({ abi: removedDonationAbi, address: settlement.address, functionName: 'topUp', args: [context.child, 10n * unit] }))).rejects.toThrow()
		for (const recipient of [settlement.address, context.capital, ledger.address]) await writeContractAndWait(other, () => other.writeContract({ abi: tokenArtifact.abi, address: collateral, functionName: 'transfer', args: [recipient, 10n * unit] }))
		await writeContractAndWait(owner, () => owner.writeContract({ ...capital, functionName: 'checkpoint', args: [] }))
		await writeContractAndWait(owner, () => owner.writeContract({ ...settlement, functionName: 'finalizeQuestion', args: [context.child, fixture.secondQuestionId] }))
		expect(await state()).toEqual(before)
	})
})
