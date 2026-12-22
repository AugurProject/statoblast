import { describe, expect, test } from 'bun:test'
import { createWriteClient, writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { getERC20Balance } from '../../testSupport/simulator/utils/utilities'
import { capitalUnit as E, useCapitalTestFixture } from './securityPoolCapitalTestFixture'

async function importOwners(fixture: ReturnType<typeof useCapitalTestFixture>, count: number, alternating: boolean, demand: bigint) {
	const sender = fixture.client()
	await writeContractAndWait(sender, () => sender.writeContract({ ...fixture.harness, functionName: 'beginImport' }))
	for (let start = 0; start < count; start += 8) await writeContractAndWait(sender, () => sender.writeContract({ ...fixture.harness, functionName: 'importChoices', args: [BigInt(start), 8n, alternating] }))
	await writeContractAndWait(sender, () => sender.writeContract({ ...fixture.harness, functionName: 'finishImport', args: [demand] }))
}

async function fundHistoricalFees(fixture: ReturnType<typeof useCapitalTestFixture>, count: number, alternating: boolean) {
	const sender = fixture.client()
	// Historical lazy fees and healthy observations cross both batches,
	// including expired and still-vesting streams at measurement time.
	for (let epoch = 0; epoch < 6; epoch++) {
		// Keep position 2 eligible throughout history so this measures execution, not a locked request.
		const clusterBoundary = (alternating ? 4n : 2n) * E
		await fixture.price(epoch % 2 === 0 ? E : clusterBoundary)
		await writeContractAndWait(sender, () => sender.writeContract({ ...fixture.harness, functionName: 'fundFees', value: BigInt(count) * E }))
		await fixture.getAnvilWindowEthereum().advanceTime(18_000n)
	}
}

// These measure production Ledger composition: stream checkpoint, three index
// registries, reduction, and the Ledger's collateral rekey of the boundary.
// An eightfold population increase may grow logarithmic paths; it is not O(1).
describe('Statoblast: production capital reduction gas', () => {
	const fixture = useCapitalTestFixture()
	for (const alternating of [false, true]) {
		test(`${alternating ? 'alternating health' : 'clustered health'} at 64 and 512 owners retains bounded production transaction gas`, async () => {
			const ethereum = fixture.getAnvilWindowEthereum()
			const sender = fixture.client()
			const baseline = await ethereum.anvilSnapshot()
			const measurements: { owners: number; checkpoint: bigint; preview: bigint; targeted: bigint; claim: bigint }[] = []
			for (const count of [64, 512]) {
				if (count === 512) await ethereum.anvilRevert(baseline)
				await importOwners(fixture, count, alternating, BigInt(count) * 2n * E)
				await fundHistoricalFees(fixture, count, alternating)
				await fixture.price(2n * E)
				await ethereum.advanceTime(18_000n)
				const snapshot = await ethereum.anvilSnapshot()
				const checkpointHash = await writeContractAndWait(sender, () => sender.writeContract({ ...fixture.capital, functionName: 'checkpoint' }))
				const checkpoint = (await sender.waitForTransactionReceipt({ hash: checkpointHash })).gasUsed
				await ethereum.anvilRevert(snapshot)
				const before = await sender.readContract({ ...fixture.capital, functionName: 'totals' })
				const claimant = createWriteClient(ethereum, 0x1001n)
				await ethereum.impersonateAccount(claimant.account.address)
				await ethereum.setBalance(claimant.account.address, 10n * E)
				// Claim directly from the historical state. A keeper checkpoint or reduction
				// must not be a prerequisite for collecting accrued fees.
				const beforeClaim = await ethereum.anvilSnapshot()
				const collateral = await sender.readContract({ ...fixture.harness, functionName: 'collateralToken' })
				const balance = () => getERC20Balance(sender, collateral, claimant.account.address)
				const initial = await balance()
				const claimHash = await writeContractAndWait(claimant, () => claimant.writeContract({ ...fixture.capital, functionName: 'claimEarnings', args: [claimant.account.address], gas: 3_000_000n }))
				const claim = (await sender.getTransactionReceipt({ hash: claimHash })).gasUsed
				expect(await balance()).toBeGreaterThan(initial)
				await ethereum.anvilRevert(beforeClaim)
				const price = await sender.readContract({ ...fixture.capital, functionName: 'conservativePrice' })
				const demand = await sender.readContract({ ...fixture.capital, functionName: 'demandRawCollateral' })
				const preview = await sender.estimateContractGas({ ...fixture.commitments, functionName: 'previewReduction', args: [2n, price, demand] })
				const targetedHash = await writeContractAndWait(claimant, () => claimant.writeContract({ ...fixture.capital, functionName: 'tryExecuteReduction', args: [2n] }))
				const targeted = (await sender.waitForTransactionReceipt({ hash: targetedHash })).gasUsed
				const after = await sender.readContract({ ...fixture.capital, functionName: 'totals' })
				expect(before[1] - after[1]).toBe(10n * E)
				expect(after[0]).toBe(before[0])
				expect(await fixture.position(2n)).toMatchObject({ batch: 0n, commitment: 10n * E, targetCommitment: 0n })
				for (const gas of [checkpoint, preview, targeted, claim]) expect(gas).toBeLessThan(3_000_000n)
				measurements.push({ owners: count, checkpoint, preview, targeted, claim })
			}
			const small = measurements[0]
			const large = measurements[1]
			if (small === undefined || large === undefined) throw new Error('Missing production gas populations')
			for (const operation of ['checkpoint', 'preview', 'targeted', 'claim'] as const) expect(large[operation]).toBeLessThan(small[operation] * 3n + 250_000n)
			if (process.env['COMMITMENT_REPORT_GAS'] === '1') console.log({ productionLedgerGas: measurements, alternating })
		})
	}
})
