import { readRepairAuctionPositions } from '../../../../solidity/ts/testSupport/capitalLens'
import { describe, expect, test } from 'bun:test'
import { securityPoolUnderwriterLedgerAbi as capitalAbi, erc20Abi } from '@zoltar/bot-shared/contracts/abi'
import { useSecurityPoolFixture, unit } from '../../../../solidity/ts/tests/statoblast/securityPoolFixture'
import { createWriteClient, writeContractAndWait } from '../../../../solidity/ts/testSupport/simulator/utils/clients'
import { loadSecurityPoolObservation } from '../../src/monitoring/security-pool-monitor.ts'
import { securityPoolTarget } from '../../src/monitoring/security-pool-auction.ts'
import { executeUnusedSecurityPoolFunding, unusedSecurityPoolFunding } from '../../src/execution/security-pool-unused-funding.ts'
import { loadDurableState } from '../../src/state/operator-state.ts'
import { executeSecurityPoolTakeover } from '../../src/execution/security-pool-executor.ts'
import { distressedSecondWinner, repairAuctionKeeper, repairAuctionTerms, prepareKeeperCollateralRepairAuction } from '../support/collateral-repair-auction.ts'
import { serveMockChainRpc } from '../support/mock-chain-rpc.ts'

describe('security pool abandoned funding integration', () => {
	// 1,971 bps makes per-second fees on whole ETH exact (year * 10,000 / 1,971 = 160,000,000),
	// preserving multiple equal lots while retaining profitable holding-fee income.
	const fixture = useSecurityPoolFixture({ annualFeeBps: 1971n })
	test.each(['recovery', 'competing keeper'])('a restarted keeper returns only its journaled funding after %s', async reason => {
		const context = await prepareKeeperCollateralRepairAuction(fixture, { liveClaimsOnly: true })
		await context.report()
		await context.open()
		const terms = await repairAuctionTerms(context)
		await context.bid(context.owner, 1n)
		const second = await context.bid(context.other, terms.lotCount - 1n)
		await context.closingQuote()
		await context.finalize()
		const keeperOperator = repairAuctionKeeper(fixture, context)
		const { account, reader, scope, settings, wallet } = keeperOperator
		await context.mock.setBalance(account.address, 100n * unit)
		settings.securityPoolPolicy.minimumNetRewardAttoEth = 0n
		const { pool, state, stop } = await serveMockChainRpc(context.mock, settings, account.address, scope)
		try {
			const { keeper, next, winner } = await distressedSecondWinner(context, keeperOperator, second.id)
			for (let step = 0; step < 2; step++) {
				const before = state.activities.filter(activity => activity.status === 'confirmed').length
				await executeSecurityPoolTakeover(wallet, settings, state, pool, next, securityPoolTarget(winner), async () => true)
				expect(state.activities.filter(activity => activity.status === 'confirmed')).toHaveLength(before + 1)
				const [after] = await readRepairAuctionPositions(reader, context.capital, [second.id])
				expect(after?.claimed).toBe(false)
			}
			const funded = await loadSecurityPoolObservation(reader, settings, account.address, scope, await reader.getBlockNumber())
			const journal = unusedSecurityPoolFunding(state, funded)
			expect(journal.amount).toBeGreaterThan(0n)
			const restored = await loadDurableState(settings.runtime.stateFile, settings.network.chainId)
			state.securityPoolFunding = restored.securityPoolFunding
			expect(unusedSecurityPoolFunding(state, funded)).toEqual(journal)
			await expect(executeUnusedSecurityPoolFunding(wallet, settings, state, pool, funded, async () => true)).rejects.toThrow('still viable')
			if (reason === 'recovery') {
				await context.report(unit)
			} else {
				const competitor = createWriteClient(context.mock, 0xabcdef012345n)
				const receiver = competitor.account.address
				await context.mock.impersonateAccount(receiver)
				await context.mock.setBalance(receiver, 10n * unit)
				const funding = 40n * unit
				await writeContractAndWait(context.owner, () => context.owner.writeContract({ address: context.token, abi: erc20Abi, functionName: 'transfer', args: [receiver, funding] }))
				await writeContractAndWait(competitor, () => competitor.writeContract({ address: context.token, abi: erc20Abi, functionName: 'approve', args: [context.capital, funding] }))
				const ledger = { address: context.capital, abi: capitalAbi }
				await writeContractAndWait(competitor, () => competitor.writeContract({ ...ledger, functionName: 'deposit', args: [funding] }))
				const commitment = (terms.lotCount - 1n) * terms.collateralPerLot
				const [lots] = await readRepairAuctionPositions(reader, context.capital, [second.id])
				if (lots === undefined) throw new Error('Repair auction position missing')
				const bounds = {
					maximumOwnerPrincipal: funding + lots.principal,
					maximumOwnerCommitment: commitment,
					expectedTargetHealthFactorBps: 10_000n,
					expectedAcceptedPriceEpoch: await reader.readContract({ ...ledger, functionName: 'acceptedPriceEpoch' }),
					liquidationEpoch: 0n,
				}
				await writeContractAndWait(competitor, () => competitor.writeContract({ ...ledger, functionName: 'takeOverRepairAuctionBid', args: [second.id, commitment, 0n, funding, bounds] }))
			}
			// Unrelated manual deposits are not part of the operator's funding journal.
			await writeContractAndWait(context.owner, () => context.owner.writeContract({ address: context.token, abi: erc20Abi, functionName: 'transfer', args: [account.address, 5n * unit] }))
			await writeContractAndWait(keeper, () => keeper.writeContract({ address: context.token, abi: erc20Abi, functionName: 'approve', args: [context.capital, 5n * unit] }))
			await writeContractAndWait(keeper, () => keeper.writeContract({ address: context.capital, abi: capitalAbi, functionName: 'deposit', args: [5n * unit] }))
			const walletBefore = await context.balance(account.address)
			expect(await executeUnusedSecurityPoolFunding(wallet, settings, state, pool, funded, async () => true)).toBe(true)
			expect(await context.balance(account.address)).toBe(walletBefore + journal.amount)
			const returned = await loadSecurityPoolObservation(reader, settings, account.address, scope, await reader.getBlockNumber())
			expect(unusedSecurityPoolFunding(state, returned).amount).toBe(0n)
			expect(returned.snapshot.ownerPrincipalAttoRep).toBe(5n * unit)
			expect((await readRepairAuctionPositions(reader, context.capital, [second.id]))[0]?.claimed).toBe(reason === 'competing keeper')
			const persisted = await loadDurableState(settings.runtime.stateFile, settings.network.chainId)
			expect(persisted.securityPoolFunding).toEqual({})
			expect(await executeUnusedSecurityPoolFunding(wallet, settings, state, pool, returned, async () => true)).toBe(false)
		} finally {
			await stop()
		}
	})
})
