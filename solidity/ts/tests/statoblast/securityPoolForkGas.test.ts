import { shareOutcome } from '@zoltar/statoblast-shared/statoblast/shareToken'
import { MAX_UINT256 } from '../../testSupport/simulator/utils/constants'
import { writeForkChoice } from '../../testSupport/capitalLens'
import { describe, expect, test } from 'bun:test'
import type { Hash } from '@zoltar/core-shared/evm/ethereum'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { getChildUniverseId } from '../../testSupport/simulator/utils/utilities'
import {
	statoblast_questions_QuestionLedger_QuestionLedger as ledger,
	statoblast_securityPool_SecurityPool_SecurityPool as root,
	statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as claimLedgerArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as custody,
	statoblast_tokens_ShareToken_ShareToken as shares,
} from '../../types/contractArtifact'
import { createE2E, YES } from '../forkLifecycleHarness'
import { collateralBalance } from './burnEvidence'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'

// Send with explicit limits so storage refunds cannot hide an unaffordable transaction.
// Compare the same generation across populations to isolate unrelated question work.
describe('Security pool fork and exit gas', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	const chain = createE2E(fixture)
	const measure = async (questions: number) => {
		const { base, securityPool } = fixture
		const owner = fixture.owner()
		const trader = fixture.other()
		const controller = await chain.coordinator()
		const parent = fixture.poolFor(base.questionId)
		await fixture.prepare()
		await fixture.mint(3n * unit)
		const siblings = await fixture.registerNewQuestions(Array.from({ length: questions - 1 }, (_, index) => ({ ...base.questionData, title: `Funded sibling ${index + 1}` })))
		await fixture.mintEach(unit, siblings)
		const gas = async (hash: Promise<Hash>) => (await owner.getTransactionReceipt({ hash: await hash })).gasUsed
		const samples = []
		let source = base.genesisUniverse
		// In this zero-fee, single-child path the entire active balance moves
		// to the next collateral state. Every ancestor retains its historical quote but
		// has no assignable funds. Check actual token custody outside gas samples.
		const settlement = { abi: custody.abi, address: await owner.readContract({ abi: root.abi, address: securityPool, functionName: 'collateralCustody' }) }
		const claimLedger = { abi: claimLedgerArtifact.abi, address: await owner.readContract({ ...settlement, functionName: 'claimLedger' }) }
		// The purchase fees stay in custody for the first universe's underwriters until they claim them.
		const purchaseFees = BigInt(questions) * (await owner.readContract({ abi: root.abi, address: securityPool, functionName: 'minimumPurchaseFeeRawCollateral' }))
		const feesOwedIn = (universe: bigint) => (universe === base.genesisUniverse ? purchaseFees : 0n)
		const assertBacking = async (active: bigint, expected: bigint) => {
			const [id, available, owed] = await owner.readContract({ ...settlement, functionName: 'universes', args: [active] })
			const [cash, , escrow, , sealed] = await owner.readContract({ ...claimLedger, functionName: 'totals', args: [id] })
			expect(sealed).toBe(false)
			expect(available + escrow).toBe(0n)
			expect(owed).toBe(feesOwedIn(active))
			expect(cash).toBe(expected)
			expect(await collateralBalance(owner, securityPool, settlement.address)).toBe(expected + purchaseFees)
		}
		let remaining = BigInt(questions + 2) * unit
		await assertBacking(source, remaining)
		let pool = parent.questionLedger
		// A separate wallet supplies the next two native forks, leaving all
		// pool backing and the trader's claim intact.
		const threshold = await owner.readContract({ ...chain.zoltar(), functionName: 'getForkThresholdAttoRep', args: [source] })
		await base.mockWindow.setTime(base.questionData.endTime + 1n)
		for (let generation = 0; generation < 3; generation++) {
			await chain.forkOn(chain.account(generation === 0 ? 6 : 5), source, await chain.unrelatedQuestion(`Gas generation ${generation}`))
			const child = getChildUniverseId(source, YES)
			const choose = await gas(writeContractAndWait(owner, () => writeForkChoice(owner, controller.address, source, BigInt(YES), 4_300_000n)))
			if (generation < 2) await chain.migrateWalletRep(chain.account(5), source, BigInt(2 - generation) * threshold, [YES])
			const schedule = await owner.readContract({ ...controller, functionName: 'getForkSchedule', args: [source] })
			await base.mockWindow.setTime(schedule.choiceDeadline)
			const start = await gas(writeContractAndWait(owner, () => owner.writeContract({ ...controller, functionName: 'startBranch', args: [source, BigInt(YES)], gas: 650_000n })))
			await base.mockWindow.setTime(schedule.activationDeadline)
			const activate = await gas(writeContractAndWait(owner, () => owner.writeContract({ ...controller, functionName: 'activateBranch', args: [child], gas: 2_000_000n })))
			const [sourceCollateralStateId, available, owed] = await owner.readContract({ ...settlement, functionName: 'universes', args: [source] })
			const [historicalCash, , , , sealed] = await owner.readContract({ ...claimLedger, functionName: 'totals', args: [sourceCollateralStateId] })
			expect(sealed).toBe(true)
			expect(historicalCash).toBe(remaining)
			expect(available).toBe(0n)
			expect(owed).toBe(feesOwedIn(source))
			await assertBacking(child, remaining)
			const materialize = await gas(writeContractAndWait(trader, () => trader.writeContract({ ...chain.forker(), functionName: 'materialize', args: [pool, child, true], gas: 3_000_000n })))
			pool = await chain.poolOf(base.questionId, child)
			let migrate = 0n
			for (const outcome of [0n, 1n, 2n]) {
				const used = await gas(writeContractAndWait(trader, () => trader.writeContract({ abi: shares.abi, address: parent.shareToken, functionName: 'migrate', args: [source, shareOutcome(outcome), [BigInt(YES)]], gas: 500_000n })))
				if (used > migrate) migrate = used
			}
			const cash = () => collateralBalance(owner, securityPool, trader.account.address)
			const before = await cash()
			const redeem = await gas(writeContractAndWait(trader, () => trader.writeContract({ abi: ledger.abi, address: pool, functionName: 'redeemCompleteSet', args: [unit, 0n, MAX_UINT256], gas: 3_000_000n })))
			expect((await cash()) - before).toBe(unit)
			remaining -= unit
			await assertBacking(child, remaining)
			samples.push({ choose, start, activate, materialize, migrate, redeem })
			source = child
		}
		if (process.env['COMMITMENT_REPORT_GAS'] === '1') console.log({ questions, samples })
		return samples
	}

	test('one holder can migrate and redeem through three forks with 1, 64 or 128 funded questions', async () => {
		const baseline = await fixture.base.mockWindow.anvilSnapshot()
		const small = await measure(1)
		await fixture.base.mockWindow.anvilRevert(baseline)
		const second = await fixture.base.mockWindow.anvilSnapshot()
		const medium = await measure(64)
		await fixture.base.mockWindow.anvilRevert(second)
		const large = await measure(128)
		for (const [generation, sample] of large.entries()) {
			const reference = small[generation]
			const midpoint = medium[generation]
			if (!reference || !midpoint) throw new Error('Missing fork gas baseline')
			for (const step of ['choose', 'start', 'activate', 'materialize', 'migrate', 'redeem'] as const) {
				// Materialization and redemption update persistent question trees, while
				// the shared branch operations copy roots without visiting each question.
				const indexed = step === 'materialize' || step === 'redeem'
				const label = `generation ${generation + 1} ${step}`
				const allowance = indexed ? 850_000n : 200_000n
				expect(midpoint[step], label).toBeLessThan(reference[step] + allowance)
				expect(sample[step], label).toBeLessThan(reference[step] + allowance)
				expect(sample[step], label).toBeLessThan(midpoint[step] + (indexed ? 300_000n : 75_000n))
			}
		}
	})
})
