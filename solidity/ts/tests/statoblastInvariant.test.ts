import { MAX_UINT256 } from '../testSupport/simulator/utils/constants'
import { describe, expect, test } from 'bun:test'
import { balanceOfShares, outcomeShareSupply } from '../testSupport/simulator/utils/contracts/statoblast'
import { getRepTokenAddress } from '../testSupport/simulator/utils/contracts/zoltar'
import { getERC20Balance } from '../testSupport/simulator/utils/utilities'
import { writeContractAndWait } from '../testSupport/simulator/utils/clients'
import {
	statoblast_questions_QuestionLedger_QuestionLedger as poolArtifact,
	statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as claimLedgerArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as settlementArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
} from '../types/contractArtifact'
import { auditFuzzSeeds, seededBelow } from './auditFuzzBudget'
import { collateralBalance } from './statoblast/burnEvidence'
import { unit, useSecurityPoolFixture } from './statoblast/securityPoolFixture'
import { settlementOf } from '../testSupport/securityPoolModules'

// Fee-stream, liquidation, reduction-tree, fork, and auction invariants have their
// own model/consumer suites. This flat cash/share model exercises their common
// question boundary without reproducing the implementation's claim ledger.
describe('Security pool cross-question conservation model', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n, minimumPurchaseFeeRawCollateral: 0n })
	test('two questions share the last unit of underwriting capacity', async () => {
		await fixture.prepare(1_000n * unit, unit)
		const buyer = fixture.other()
		const capacity = async () => buyer.readContract({ ...(await settlementOf(buyer, fixture.securityPool)), functionName: 'availableMintCapacity', args: [fixture.base.genesisUniverse] })
		await fixture.mint(unit - 1n, fixture.base.questionId)
		expect(await capacity()).toBe(1n)
		await fixture.mint(1n, fixture.secondQuestionId)
		expect(await capacity()).toBe(0n)
		for (const id of [fixture.base.questionId, fixture.secondQuestionId]) {
			await expect(fixture.mint(1n, id)).rejects.toThrow('Purchase exceeds healthy capacity')
			const outstanding = id === fixture.base.questionId ? unit - 1n : 1n
			expect(await balanceOfShares(buyer, fixture.poolFor(id).shareToken, fixture.base.genesisUniverse, buyer.account.address)).toEqual([outstanding, outstanding, outstanding])
		}
		const second = fixture.poolFor(fixture.secondQuestionId)
		await writeContractAndWait(buyer, () => buyer.writeContract({ abi: poolArtifact.abi, address: second.questionLedger, functionName: 'redeemCompleteSet', args: [1n, 0n, MAX_UINT256] }))
		expect(await capacity()).toBe(1n)
		await fixture.mint(1n, fixture.base.questionId)
		expect(await capacity()).toBe(0n)
	})
	// The payer, share holder and eventual redeemer need not be the same account.
	for (const seed of auditFuzzSeeds([31, 73, 127])) {
		test(`two wallets conserve collateral through cross-funded purchases and partial exits (seed ${seed})`, async () => {
			await fixture.prepare()
			const below = seededBelow(seed)
			const wallets = [fixture.owner(), fixture.other()] as const
			const questions = [fixture.base.questionId, fixture.secondQuestionId] as const
			const actors = await Promise.all(
				wallets.map(async client => ({
					client,
					cash: await collateralBalance(client, fixture.securityPool, client.account.address),
					holdings: new Map(questions.map(id => [id, 0n])),
				})),
			)
			const settlement = await settlementOf(fixture.owner(), fixture.securityPool)
			const verify = async (step: number) => {
				let outstanding = 0n
				for (const { client, cash, holdings } of actors) {
					const address = client.account.address
					const context = `seed ${seed}, step ${step}, wallet ${address}`
					expect(await collateralBalance(client, fixture.securityPool, address), context).toBe(cash)
					for (const [id, amount] of holdings) {
						expect(await balanceOfShares(client, fixture.poolFor(id).shareToken, fixture.base.genesisUniverse, address), context).toEqual([amount, amount, amount])
						outstanding += amount
					}
				}
				expect(await collateralBalance(fixture.owner(), fixture.securityPool, settlement.address)).toBe(outstanding)
				expect(await fixture.owner().readContract({ ...settlement, functionName: 'availableMintCapacity', args: [fixture.base.genesisUniverse] })).toBe(200n * unit - outstanding)
			}
			const redeem = async (actor: (typeof actors)[number], id: bigint, amount: bigint) => {
				const client = actor.client
				await writeContractAndWait(client, () => client.writeContract({ abi: poolArtifact.abi, address: fixture.poolFor(id).questionLedger, functionName: 'redeemCompleteSet', args: [amount, 0n, MAX_UINT256] }))
				actor.holdings.set(id, (actor.holdings.get(id) ?? 0n) - amount)
				actor.cash += amount
			}
			for (let step = 0; step < 16; step++) {
				await fixture.base.mockWindow.setTime((await fixture.base.mockWindow.getTime()) + 1n + below(30n))
				const id = questions[below(2n) === 0n ? 0 : 1]
				const actor = actors[Number(below(2n))]
				const recipient = actors[Number(below(2n))]
				if (actor === undefined || recipient === undefined) throw new Error('Missing model wallet')
				const available = actor.holdings.get(id) ?? 0n
				if (available > 0n && below(2n) === 0n) await redeem(actor, id, below(3n) === 0n ? available : 1n + below(available))
				else {
					const capacity = await fixture.owner().readContract({ ...settlement, functionName: 'availableMintCapacity', args: [fixture.base.genesisUniverse] })
					const boundary = step === 0 ? capacity + 1n : capacity
					const amount = step < 2 ? boundary : 1n + below(3n * unit)
					if (amount > capacity) {
						await expect(fixture.mint(amount, id, { sender: actor.client, recipient: recipient.client.account.address })).rejects.toThrow('Purchase exceeds healthy capacity')
						await verify(step)
						continue
					}
					await fixture.mint(amount, id, { sender: actor.client, recipient: recipient.client.account.address })
					actor.cash -= amount
					recipient.holdings.set(id, (recipient.holdings.get(id) ?? 0n) + amount)
				}
				await verify(step)
			}
			for (const actor of actors) for (const [id, amount] of actor.holdings) if (amount > 0n) await redeem(actor, id, amount)
			await verify(16)
		})
	}

	const seeds = [0x51a2e5n, 0x1164n, 0xc0ffeen]
	for (const initialSeed of seeds) {
		test(`mint, partial return, and final exit preserve cash and isolate donations (seed ${initialSeed})`, async () => {
			await fixture.prepare(1_000n * unit, 200n * unit)
			const owner = fixture.owner()
			const trader = fixture.other()
			const settlement = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
			const claimLedger = await owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'claimLedger' })
			const collateralStateId = await owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'collateralStateIds', args: [fixture.base.genesisUniverse] })
			const questions = [fixture.base.questionId, fixture.secondQuestionId].map(id => ({ id, ...fixture.poolFor(id), cash: 0n }))
			const forcedSurplus = 17n * unit + 3n
			await fixture.base.mockWindow.setBalance(settlement, (await owner.getBalance({ address: settlement })) + forcedSurplus)
			for (const question of questions) await fixture.base.mockWindow.setBalance(question.questionLedger, forcedSurplus)
			let seed = initialSeed
			const random = (max: bigint) => {
				seed = (seed * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n)
				return seed % max
			}
			const verify = async () => {
				let cash = 0n
				for (const question of questions) {
					const snapshot = await owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'snapshotQuestion', args: [question.questionLedger] })
					expect(snapshot.questionCash).toBe(question.cash)
					expect(snapshot.outcomeSupplyAttoShares).toBe(question.cash)
					const supplies = await Promise.all([0, 1, 2].map(outcome => outcomeShareSupply(owner, question.shareToken, fixture.base.genesisUniverse, outcome)))
					expect(supplies).toEqual([question.cash, question.cash, question.cash])
					expect(await balanceOfShares(owner, question.shareToken, fixture.base.genesisUniverse, trader.account.address)).toEqual([question.cash, question.cash, question.cash])
					expect(await owner.getBalance({ address: question.questionLedger })).toBe(forcedSurplus)
					expect(await getERC20Balance(owner, getRepTokenAddress(fixture.base.genesisUniverse), question.questionLedger)).toBe(0n)
					cash += question.cash
				}
				expect(await owner.getBalance({ address: settlement })).toBe(forcedSurplus)
				expect((await owner.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'totals', args: [collateralStateId] }))[0]).toBe(cash)
				expect(await collateralBalance(owner, fixture.securityPool, settlement)).toBe(cash)
				expect(await owner.readContract({ abi: capitalArtifact.abi, address: fixture.underwriterLedger, functionName: 'demandRawCollateral' })).toBe(cash)
				expect(await owner.readContract({ ...(await settlementOf(owner, fixture.securityPool)), functionName: 'availableMintCapacity', args: [fixture.base.genesisUniverse] })).toBe(200n * unit - cash)
				expect(await getERC20Balance(owner, getRepTokenAddress(fixture.base.genesisUniverse), fixture.underwriterLedger)).toBe(1_000n * unit)
			}
			for (let step = 0; step < 16; step++) {
				const question = questions[Number(random(2n))]
				if (question === undefined) throw new Error('Model question missing')
				if (question.cash !== 0n && random(3n) === 0n) {
					const amount = random(question.cash) + 1n
					const before = await collateralBalance(trader, fixture.securityPool, trader.account.address)
					const hash = await writeContractAndWait(trader, () => trader.writeContract({ abi: poolArtifact.abi, address: question.questionLedger, functionName: 'redeemCompleteSet', args: [amount, 0n, MAX_UINT256] }))
					const receipt = await trader.waitForTransactionReceipt({ hash })
					expect(receipt.status).toBe('success')
					expect(await collateralBalance(trader, fixture.securityPool, trader.account.address)).toBe(before + amount)
					question.cash -= amount
				} else {
					const amount = step === 0 ? 1n : random(3n * unit) + 1n
					await fixture.mint(amount, question.id, { sender: trader })
					question.cash += amount
				}
				await verify()
			}
			for (const question of questions) {
				if (question.cash !== 0n) await writeContractAndWait(trader, () => trader.writeContract({ abi: poolArtifact.abi, address: question.questionLedger, functionName: 'redeemCompleteSet', args: [question.cash, 0n, MAX_UINT256] }))
				question.cash = 0n
				await verify()
			}
			await writeContractAndWait(owner, () => owner.writeContract({ abi: capitalArtifact.abi, address: fixture.underwriterLedger, functionName: 'setCommitment', args: [0n] }))
			const repBefore = await getERC20Balance(owner, getRepTokenAddress(fixture.base.genesisUniverse), owner.account.address)
			await writeContractAndWait(owner, () => owner.writeContract({ abi: capitalArtifact.abi, address: fixture.underwriterLedger, functionName: 'withdrawPrincipal', args: [1_000n * unit, owner.account.address] }))
			expect(await getERC20Balance(owner, getRepTokenAddress(fixture.base.genesisUniverse), owner.account.address)).toBe(repBefore + 1_000n * unit)
			expect(await getERC20Balance(owner, getRepTokenAddress(fixture.base.genesisUniverse), fixture.underwriterLedger)).toBe(0n)
			expect(await owner.getBalance({ address: settlement })).toBe(forcedSurplus)
		})
	}
})
