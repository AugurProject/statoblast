import { describe, expect, test } from 'bun:test'
import { statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as artifact } from '../../types/contractArtifact'
import { deployClaimLedger } from '../../testSupport/boundClones'
import { useIsolatedAnvilNode } from '../../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { setupTestAccounts } from '../../testSupport/simulator/utils/utilities'
import { createChildCollateralStateWithSourceFees, createCollateralStateWithFees } from './claimLedgerFees'

describe('Statoblast: finality at a fork child floor', () => {
	const { getAnvilWindowEthereum } = useIsolatedAnvilNode()

	test('an expired inherited deadline stays replaceable at the floor and is immutable one second later', async () => {
		const ethereum = getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		await ethereum.advanceTime(1_000_000n)
		const client = createWriteClient(ethereum, TEST_ADDRESSES[0])
		const address = await deployClaimLedger(client, client.account.address, 1n, 1)
		const ledger = { abi: artifact.abi, address }
		await createCollateralStateWithFees(client, address, 0)
		const [emptied, funded] = [1n, 2n]
		const deadline = 99
		const floor = 100
		// Only an emptied question reaches a child unfrozen after its deadline: sealing the parent freezes every funded claim.
		for (const question of [emptied, funded]) await writeContractAndWait(client, () => client.writeContract({ ...ledger, functionName: 'mint', args: [1n, question, 100n, 0] }))
		await writeContractAndWait(client, () => client.writeContract({ ...ledger, functionName: 'redeem', args: [1n, emptied, 100n, 0] }))
		await writeContractAndWait(client, () => client.writeContract({ ...ledger, functionName: 'scheduleFinality', args: [1n, emptied, deadline, 0, 0n] }))
		await writeContractAndWait(client, () => client.writeContract({ ...ledger, functionName: 'sealForFork', args: [1n, floor] }))
		await createChildCollateralStateWithSourceFees(client, address, 1n, 100n)

		const reschedule = (timestamp: number) => client.simulateContract({ ...ledger, functionName: 'scheduleFinality', args: [2n, emptied, timestamp + 10, timestamp, 0n], account: client.account })
		await reschedule(floor)
		await expect(reschedule(floor + 1)).rejects.toThrow('Final claim immutable')
	})
})
