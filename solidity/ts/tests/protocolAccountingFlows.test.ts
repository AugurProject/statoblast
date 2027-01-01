import { getShareTokenSupplyAttoShares } from '../testSupport/simulator/utils/contracts/questionLedger'
import { describe, expect, test } from 'bun:test'
import { encodeDeployData } from '@zoltar/core-shared/evm/ethereum'
import { readOwnerCollateral } from '../testSupport/capitalLens'
import { deployContract } from '../testSupport/deployContract'
import { writeContractAndWait } from '../testSupport/simulator/utils/clients'
import { getInfraContractAddresses } from '../testSupport/simulator/utils/contracts/deployStatoblast'
import { balanceOfShares } from '../testSupport/simulator/utils/contracts/statoblast'
import { liquidationProgress, takeoverRequest } from '../testSupport/simulator/utils/contracts/takeover'
import { MAX_UINT256, DAY } from '../testSupport/simulator/utils/constants'
import {
	statoblast_securityPool_capital_SecurityPoolCapitalFeeStreams_SecurityPoolCapitalFeeStreams as streams,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capital,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as settlement,
	statoblast_questions_QuestionLedger_QuestionLedger as ledger,
	statoblast_tokens_ShareToken_ShareToken as share,
	trading_TwoWayConstantProductFactory_TwoWayConstantProductFactory as factoryArtifact,
	trading_TwoWayConstantProductPair_TwoWayConstantProductPair as pairArtifact,
} from '../types/contractArtifact'
import { auditFuzzSeeds } from './auditFuzzBudget'
import { createE2E } from './forkLifecycleHarness'
import { accountingModel } from './protocolAccountingModel'
import { tradingModel } from './protocolTradingModel'
import { unit, useSecurityPoolFixture } from './statoblast/securityPoolFixture'
import { readLedgerPrice } from '../testSupport/ledgerPrices'

describe('Accounting across liquidation fills', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n, minimumPurchaseFeeRawCollateral: 0n })
	const chain = createE2E(fixture)
	test('partial reward, rejected receiver and full settlement after expiry preserve both ledgers', async () => {
		const owner = fixture.owner()
		const receiver = fixture.other()
		const { genesisUniverse: root, questionId: q, mockWindow } = fixture.base
		const address = fixture.underwriterLedger
		const host = { abi: capital.abi, address }
		const model = accountingModel(root, 0n)
		await fixture.prepare(400n * unit, 100n * unit)
		model.underwrite(owner.account.address, 400n * unit, 100n * unit)
		await fixture.mint(100n * unit)
		model.mint(q, 100n * unit)
		await fixture.refreshPrice(q, 4n * unit)
		const { positionId } = await owner.readContract({ ...host, functionName: 'ownerAccount', args: [owner.account.address] })
		const start = BigInt(await owner.readContract({ ...host, functionName: 'liquidationStarted', args: [positionId] }))
		const commitmentIndex = await owner.readContract({ ...host, functionName: 'commitmentIndex' })
		const price = await readLedgerPrice(owner, host.address, 'conservative')
		const fill = model.liquidation(owner.account.address, price, 20000n, unit)
		const take = (amount: bigint, limit: bigint) => writeContractAndWait(receiver, async () => receiver.sendTransaction(await takeoverRequest(receiver, address, positionId, amount, 0n, limit)))
		await mockWindow.setTime(start + 900n)
		expect(await owner.readContract({ ...host, functionName: 'isPriceValid' })).toBe(false)
		expect(() => fill(receiver.account.address, 20n * unit, 900n, 0n)).toThrow('Insufficient backing')
		await expect(take(20n * unit, 0n)).rejects.toThrow('Receiver collateral insufficient')
		expect(await chain.rep(root, address)).toBe(model.capital(root).rep)
		const deposit = 3000n * unit
		await fixture.deposit(deposit, receiver)
		const wallet = await chain.rep(root, receiver.account.address)
		for (const [elapsed, amount, idle] of [
			[1500n, 20n * unit, deposit],
			[3601n, 20n * unit, 0n],
			[7200n, 60n * unit, 0n],
		] as const) {
			await mockWindow.setTime(start + elapsed)
			expect(await owner.readContract({ ...host, functionName: 'isPriceValid' })).toBe(false)
			await take(amount, idle)
			const age = (await owner.getBlock()).timestamp - start
			const expected = fill(receiver.account.address, amount, age, idle)
			const paid = (await readOwnerCollateral(owner, address, receiver.account.address))[0] - deposit
			expect(paid).toBeGreaterThanOrEqual(0n)
			expect(paid).toBeLessThanOrEqual((400n * unit * (age < 7200n ? age : 7200n)) / 7200n)
			expect(expected.commitment).toBe(amount)
			for (const provider of [owner, receiver]) {
				const holder = provider.account.address
				const position = model.position(root, holder)
				expect((await readOwnerCollateral(owner, address, holder)).slice(0, 2)).toEqual([position.rep, position.commitment])
			}
			if (model.position(root, owner.account.address).commitment) expect((await liquidationProgress(owner, commitmentIndex, positionId)).paidAttoRep).toBe(expected.paid)
			expect(await chain.rep(root, address)).toBe(model.capital(root).rep)
			expect(await chain.rep(root, receiver.account.address)).toBe(wallet)
			const held = model.custody()
			expect(await chain.cash(await chain.settlement())).toBe(held.settlement + held.fees)
			expect(await owner.readContract({ ...host, functionName: 'demandRawCollateral' })).toBe(model.cash(root))
		}
		expect(model.position(root, receiver.account.address).rep).toBe(3400n * unit)
	})
})

for (const annualBps of [1n, 375n, 2300n, 10000n])
	describe(`Trading and settlement at ${annualBps} annual basis points`, () => {
		const minimum = unit / 1000n
		const fixture = useSecurityPoolFixture({ annualFeeBps: annualBps, minimumPurchaseFeeRawCollateral: minimum })
		const chain = createE2E(fixture)
		for (const initialSeed of auditFuzzSeeds([Number(annualBps)]))
			test(`interleaved operations, fee checkpoints and stale-price redemptions (seed ${initialSeed})`, async () => {
				const owner = fixture.owner()
				const trader = fixture.other()
				const actors = [trader, chain.account(3)] as const
				const { genesisUniverse: root, questionId: q, mockWindow, questionData } = fixture.base
				const { questionLedger, shareToken } = fixture.poolFor(q)
				const host = { abi: capital.abi, address: fixture.underwriterLedger }
				const model = accountingModel(root, minimum, { annualBps, purchasePeriod: DAY })
				const amm = tradingModel(30n)
				await fixture.prepare()
				const streamAddress = await owner.readContract({ ...host, functionName: 'feeStreams' })
				const otherQuestion = fixture.secondQuestionId
				const initial = await chain.cash(trader.account.address)
				const engine = await chain.settlement()
				const deadline = questionData.endTime
				const factory = { abi: factoryArtifact.abi, address: await deployContract(owner, encodeDeployData({ abi: factoryArtifact.abi, bytecode: `0x${factoryArtifact.evm.bytecode.object}`, args: [getInfraContractAddresses().securityPoolFactory, 30n] })) }
				await writeContractAndWait(owner, () => owner.writeContract({ ...factory, functionName: 'createPair', args: [questionLedger] }))
				const pair = { abi: pairArtifact.abi, address: await owner.readContract({ ...factory, functionName: 'getPair', args: [questionLedger] }) }
				const until = BigInt(await owner.readContract({ ...host, functionName: 'priceValidUntil' }))
				let previous = (await owner.getBlock()).timestamp
				const sync = async () => {
					const now = (await owner.getBlock()).timestamp
					model.accrue(now - previous)
					previous = now
				}
				// Purchases and owner checkpoints release vested purchase fees. Redemptions leave them for the next one.
				let released = previous
				const verifyCash = async () => {
					const expected = model.custody()
					expect(await owner.readContract({ abi: streams.abi, address: streamAddress, functionName: 'outstandingRawCollateral', args: [0] })).toBe(model.unvested(released))
					expect((await chain.collateralStateTotals(root))[0]).toBe(model.cash(root))
					expect(await owner.readContract({ ...host, functionName: 'demandRawCollateral' })).toBe(model.cash(root))
					expect((await owner.readContract({ abi: settlement.abi, address: engine, functionName: 'universes', args: [root] }))[2]).toBe(model.holdingFees() + expected.fees)
					expect(await chain.cash(engine)).toBe(expected.settlement + expected.fees)
					expect(await chain.cash(host.address)).toBe(0n)
					expect((await chain.cash(trader.account.address)) - initial).toBe(expected.traderDelta)
				}
				let previousProduct = 0n
				const verifyTrades = async (swap = false) => {
					const { yes, no } = amm.reserves
					const reserves = await owner.readContract({ ...pair, functionName: 'getReserves' })
					expect(reserves).toEqual([yes, no])
					const product = reserves[0] * reserves[1]
					if (swap) expect(product).toBeGreaterThanOrEqual(previousProduct)
					previousProduct = product
					expect(await owner.readContract({ ...pair, functionName: 'totalSupply' })).toBe(amm.supply())
					let yesTotal = yes
					let noTotal = no
					let invalidTotal = 0n
					let lpTotal = 1000n
					for (const sender of actors) {
						const holder = sender.account.address
						const balance = amm.balance(holder)
						expect(await balanceOfShares(owner, shareToken, root, holder)).toEqual([balance.invalid, balance.yes, balance.no])
						expect(await owner.readContract({ ...pair, functionName: 'balanceOf', args: [holder] })).toBe(balance.lp)
						yesTotal += balance.yes
						noTotal += balance.no
						invalidTotal += balance.invalid
						lpTotal += balance.lp
					}
					expect(lpTotal).toBe(amm.supply())
					const supply = model.shares(root, q)
					expect([yesTotal, noTotal, invalidTotal]).toEqual([supply, supply, supply])
					expect(await getShareTokenSupplyAttoShares(owner, questionLedger)).toBe(supply)
				}
				const mint = async (recipient: typeof trader, amount: bigint) => {
					await fixture.mint(amount, q, { recipient: recipient.account.address })
					await sync()
					released = previous
					amm.mint(recipient.account.address, model.mint(q, amount, released))
					await verifyCash()
				}
				const redeem = async (amount: bigint) => {
					await writeContractAndWait(trader, () => trader.writeContract({ abi: ledger.abi, address: questionLedger, functionName: 'redeemCompleteSet', args: [amount, 0n, MAX_UINT256] }))
					await sync()
					amm.redeem(trader.account.address, amount)
					model.redeem(root, q, amount)
					await verifyCash()
					await verifyTrades()
				}
				for (const actor of actors) {
					await writeContractAndWait(actor, () => actor.writeContract({ abi: share.abi, address: shareToken, functionName: 'setApprovalForAll', args: [pair.address, true] }))
					await mint(actor, 40n * unit)
					await mockWindow.advanceTime(31n)
				}
				// A second independent fee stream shares the same cash collateral state and fractional carry.
				await fixture.mint(7n * unit + 11n, otherQuestion)
				await sync()
				released = previous
				model.mint(otherQuestion, 7n * unit + 11n, released)
				await verifyCash()
				await writeContractAndWait(trader, () => trader.writeContract({ ...pair, functionName: 'initialize', args: [10n * unit, 10n * unit, 1n, trader.account.address, deadline] }))
				amm.apply(trader.account.address, { kind: 'add', amount: 10n * unit })
				await verifyTrades()
				let seed = BigInt(initialSeed)
				const draw = (max: bigint) => {
					seed = (seed * 48271n) % 2147483647n
					return seed % max
				}
				for (let step = 0; step < 24; step++) {
					const actor = draw(2n) ? actors[0] : actors[1]
					const holder = actor.account.address
					const smaller = amm.reserves.yes < amm.reserves.no ? amm.reserves.yes : amm.reserves.no
					const amount = draw(smaller / 50n) + 1n
					const yesForNo = draw(2n) === 1n
					const kind = draw(5n)
					const lp = amm.balance(holder).lp
					if (kind === 0n || (kind === 1n && lp === 0n)) {
						await writeContractAndWait(actor, () => actor.writeContract({ ...pair, functionName: 'addLiquidity', args: [amount, amount, 1n, holder, deadline] }))
						amm.apply(holder, { kind: 'add', amount })
					} else if (kind === 1n) {
						const removed = lp / 3n
						await writeContractAndWait(actor, () => actor.writeContract({ ...pair, functionName: 'removeLiquidity', args: [removed, 0n, 0n, holder, deadline] }))
						amm.apply(holder, { kind: 'remove', amount: removed })
					} else if (kind === 2n) {
						await writeContractAndWait(actor, () => actor.writeContract({ ...pair, functionName: 'swapExactOutput', args: [yesForNo, amount, 20n * unit, holder, deadline] }))
						amm.apply(holder, { kind: 'output', yesForNo, amount })
					} else {
						await writeContractAndWait(actor, () => actor.writeContract({ ...pair, functionName: 'swapExactInput', args: [yesForNo, amount, 1n, holder, deadline] }))
						amm.apply(holder, { kind: 'input', yesForNo, amount })
					}
					await verifyTrades(kind >= 2n)
					if (step === 10) await redeem(unit + 3n)
					if (step === 15) {
						await expect(actor.simulateContract({ ...pair, functionName: 'swapExactOutput', args: [yesForNo, amount, 0n, holder, deadline] })).rejects.toThrow('Swap slippage')
						await verifyTrades()
					}
					if (step % 6 === 5) {
						await mockWindow.advanceTime(20n + draw(60n))
						await mint(actor, unit)
						await verifyTrades()
					}
				}
				const checkpoint = async () => {
					await writeContractAndWait(owner, () => owner.writeContract({ ...host, functionName: 'checkpoint' }))
					await sync()
					released = previous
					await verifyCash()
				}
				await mockWindow.setTime(until + 5n)
				await checkpoint()
				const feesAtExpiry = model.holdingFees()
				expect(feesAtExpiry).toBeGreaterThan(0n)
				await mockWindow.advanceTime(200n)
				await checkpoint()
				expect(model.holdingFees()).toBeGreaterThan(feesAtExpiry)
				await redeem(3n * unit + 7n)
				await writeContractAndWait(trader, () => trader.writeContract({ abi: ledger.abi, address: fixture.poolFor(otherQuestion).questionLedger, functionName: 'redeemCompleteSet', args: [7n * unit + 11n, 0n, MAX_UINT256] }))
				await sync()
				model.redeem(root, otherQuestion, 7n * unit + 11n)
				await verifyCash()
				await mockWindow.advanceTime(DAY)
				await checkpoint()
				expect(model.unvested((await owner.getBlock()).timestamp)).toBe(0n)
			})
	})
