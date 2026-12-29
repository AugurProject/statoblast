import { describe, expect, test } from 'bun:test'
import { act } from 'preact/test-utils'
import { renderIntoDocument } from '@zoltar/ui-core-shared/tests/testUtils/renderIntoDocument.js'
import { installDomTestLifecycle } from '@zoltar/ui-core-shared/tests/testUtils/domTestLifecycle.js'
import { waitFor } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { createFakeBackend } from '@zoltar/ui-core-shared/tests/testUtils/fakeBackend.js'
import { installActiveEnvironmentForTesting, resetActiveEnvironmentForTesting } from '@zoltar/ui-core-shared/lib/activeEnvironment.js'
import { SecurityPoolTakeover } from '@zoltar/ui-statoblast-shared/features/security-pools/components/SecurityPoolTakeover.js'
import { changedSinceReview } from '@zoltar/ui-statoblast-shared/copy/app.js'
import type { SecurityPoolTransaction } from '@zoltar/ui-statoblast-shared/protocol/securityPool.js'
import { ceilDiv } from '@zoltar/core-shared/math/bigint'
import { loadSecurityPoolCapitalSnapshot } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { useSecurityPoolFixture, unit } from '../../../../../../solidity/ts/tests/statoblast/securityPoolFixture'
import { writeContractAndWait } from '../../../../../../solidity/ts/testSupport/simulator/utils/clients'
import { getRepTokenAddress } from '../../../../../../solidity/ts/testSupport/simulator/utils/contracts/zoltar'
import { redeemCompleteSet } from '../../../../../../solidity/ts/testSupport/simulator/utils/contracts/questionLedger'
import { balanceOfShares } from '../../../../../../solidity/ts/testSupport/simulator/utils/contracts/statoblast'
import { ReputationToken_ReputationToken as token } from '../../../../../../solidity/ts/types/contractArtifact'

const lifecycle = installDomTestLifecycle({ afterTest: resetActiveEnvironmentForTesting })
describe('manual takeover against native security pool contracts', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	for (const scenario of ['expired', 'success', 'changed-price', 'rejected-bounds'] as const)
		test(`manual takeover applies pledged takeover rewards atomically through ${scenario}`, async () => {
			await fixture.prepare()
			await fixture.mint(200n * unit)
			const owner = fixture.owner()
			const keeper = fixture.other()
			await writeContractAndWait(owner, () => owner.writeContract({ abi: token.abi, address: getRepTokenAddress(fixture.base.genesisUniverse), functionName: 'transfer', args: [keeper.account.address, 1000n * unit] }))
			await fixture.deposit(1000n * unit, keeper)
			await fixture.refreshPrice(fixture.base.questionId, 3n * unit)
			const distressed = await loadSecurityPoolCapitalSnapshot({ client: keeper, owner: owner.account.address, securityPool: fixture.securityPool })
			const initialSource = distressed.positions[0]
			if (initialSource === undefined) throw new Error('Missing distressed position')
			expect(initialSource.liquidationStarted).toBeGreaterThan(0n)
			// Let the triggering quote expire without renewal while the auction reaches full terms.
			await fixture.base.mockWindow.advanceTime(7201n)
			if (scenario !== 'expired') await fixture.refreshPrice(fixture.base.questionId, 3n * unit)
			const snapshot = { ...(await loadSecurityPoolCapitalSnapshot({ client: keeper, owner: keeper.account.address, securityPool: fixture.securityPool })), collateral: { symbol: 'WETH', decimals: 18 } }
			const original = await loadSecurityPoolCapitalSnapshot({ client: keeper, owner: owner.account.address, securityPool: fixture.securityPool })
			const source = original.positions[0]
			if (source === undefined) throw new Error('Missing distressed position')
			expect(source.liquidationStarted).toBe(initialSource.liquidationStarted)
			expect(source.liquidationTerms).toEqual(initialSource.liquidationTerms)
			expect(source.liquidationElapsed).toBeGreaterThanOrEqual(7200n)
			expect(snapshot.priceValid).toBe(scenario !== 'expired')
			expect(snapshot.timestamp >= snapshot.priceValidUntil).toBe(scenario === 'expired')
			const backend = { ...createFakeBackend({ accountAddress: keeper.account.address }), createReadClient: () => keeper }
			installActiveEnvironmentForTesting(backend)
			let submitted = false
			let failure: unknown
			const actions = {
				ownerReason: undefined,
				scope: [],
				busy: undefined,
				runSecurityPoolAction: async (_action: string, _label: string, build: () => SecurityPoolTransaction | Promise<SecurityPoolTransaction>) => {
					try {
						const request = await build()
						if (scenario === 'changed-price') await fixture.refreshPrice(fixture.base.questionId, 4n * unit)
						await request.validateBeforeSubmit?.()
						await writeContractAndWait(keeper, () => keeper.sendTransaction({ ...request, gas: 8_000_000n }))
						submitted = true
					} catch (error) {
						failure = error
					}
				},
			}
			const view = await renderIntoDocument(<SecurityPoolTakeover positionId={source.id} model={{ snapshot }} actions={actions} />)
			lifecycle.trackRendered(view)
			const fields = view.container.querySelectorAll('input')
			for (const [index, value] of [source.id.toString(), '200', '1000', scenario === 'rejected-bounds' ? '999' : '2000', '200'].entries()) {
				const field = fields[index]
				if (field === undefined) throw new Error('Missing takeover bound')
				await act(() => {
					field.value = value
					field.dispatchEvent(new Event('input', { bubbles: true }))
				})
			}
			const button = [...view.container.querySelectorAll('button')].find(candidate => candidate.textContent === 'Take over position')
			if (button === undefined) throw new Error('Missing takeover action')
			if (scenario === 'rejected-bounds') {
				await waitFor(() => expect(view.container.textContent).toContain('The resulting pledged REP exceeds your limit.'))
				expect(button.disabled).toBe(true)
			} else await waitFor(() => expect(button.disabled).toBe(false))
			expect(snapshot.ownerCommitmentRawCollateral).toBe(0n)
			await act(() => {
				button.click()
			})
			if (scenario !== 'success' && scenario !== 'expired') {
				if (scenario === 'changed-price') {
					await waitFor(() => expect(failure).toBeDefined(), { timeout: 30_000 })
					expect(String(failure)).toContain(changedSinceReview)
				} else expect(failure).toBeUndefined()
				expect(submitted).toBe(false)
				const after = await loadSecurityPoolCapitalSnapshot({ client: keeper, owner: keeper.account.address, securityPool: fixture.securityPool })
				const sourceAfter = await loadSecurityPoolCapitalSnapshot({ client: keeper, owner: owner.account.address, securityPool: fixture.securityPool })
				expect(after.ownerPrincipalAttoRep).toBe(snapshot.ownerPrincipalAttoRep)
				expect(after.ownerCommitmentRawCollateral).toBe(snapshot.ownerCommitmentRawCollateral)
				expect(sourceAfter.ownerPrincipalAttoRep).toBe(original.ownerPrincipalAttoRep)
				expect(sourceAfter.ownerCommitmentRawCollateral).toBe(original.ownerCommitmentRawCollateral)
				return
			}
			await waitFor(
				() => {
					if (failure !== undefined) throw failure
					expect(submitted).toBe(true)
				},
				{ timeout: 30_000 },
			)
			const acquired = await loadSecurityPoolCapitalSnapshot({ client: keeper, owner: keeper.account.address, securityPool: fixture.securityPool })
			expect(acquired.ownerCommitmentRawCollateral).toBeGreaterThan(0n)
			const required = ceilDiv(ceilDiv(source.commitment * original.conservativePrice, unit) * original.securityMultiplierBps, 10_000n)
			const reward = 2n * (required - source.rep)
			const supported = ((((source.rep - reward) * 10_000n) / original.securityMultiplierBps) * unit) / original.conservativePrice
			expect(acquired.ownerCommitmentRawCollateral).toBe(source.commitment - supported)
			const retained = await loadSecurityPoolCapitalSnapshot({ client: keeper, owner: owner.account.address, securityPool: fixture.securityPool })
			expect(retained.ownerPrincipalAttoRep).toBe(original.ownerPrincipalAttoRep - reward)
			expect(retained.ownerPrincipalAttoRep).toBeGreaterThan(0n)
			expect(retained.ownerCommitmentRawCollateral + acquired.ownerCommitmentRawCollateral).toBe(original.ownerCommitmentRawCollateral)
			expect(acquired.ownerPrincipalAttoRep).toBe(snapshot.ownerPrincipalAttoRep + reward)
		}, 300_000)
	test('#2072 takes over a position whose pending reduction the takeover itself fulfils', async () => {
		await fixture.prepare()
		await fixture.mint(190n * unit)
		const owner = fixture.owner()
		const keeper = fixture.other()
		// Only 10 is spare, so the rest of the reduction to 150 stays pending.
		await fixture.authorize(150n * unit)
		const pool = fixture.poolFor(fixture.base.questionId)
		const [invalidShares] = await balanceOfShares(keeper, pool.shareToken, fixture.base.genesisUniverse, keeper.account.address)
		await redeemCompleteSet(keeper, pool.questionLedger, (invalidShares * 45n) / 190n)
		await writeContractAndWait(owner, () => owner.writeContract({ abi: token.abi, address: getRepTokenAddress(fixture.base.genesisUniverse), functionName: 'transfer', args: [keeper.account.address, 3000n * unit] }))
		await fixture.deposit(3000n * unit, keeper)
		await fixture.refreshPrice(fixture.base.questionId, 5n * unit)
		await fixture.base.mockWindow.advanceTime(1800n)
		const snapshot = { ...(await loadSecurityPoolCapitalSnapshot({ client: keeper, owner: keeper.account.address, securityPool: fixture.securityPool })), collateral: { symbol: 'WETH', decimals: 18 } }
		const source = (await loadSecurityPoolCapitalSnapshot({ client: keeper, owner: owner.account.address, securityPool: fixture.securityPool })).positions[0]
		if (source === undefined) throw new Error('Missing distressed position')
		expect(source.queued).toBe(true)
		installActiveEnvironmentForTesting({ ...createFakeBackend({ accountAddress: keeper.account.address }), createReadClient: () => keeper })
		let submitted = false
		let failure: unknown
		const actions = {
			ownerReason: undefined,
			scope: [],
			busy: undefined,
			runSecurityPoolAction: async (_action: string, _label: string, build: () => SecurityPoolTransaction | Promise<SecurityPoolTransaction>) => {
				try {
					const request = await build()
					await request.validateBeforeSubmit?.()
					// A retried review re-reads the target and must sign the same released batch.
					const data = await request.refreshReviewData?.()
					expect(data).toBe(request.data)
					await writeContractAndWait(keeper, () => keeper.sendTransaction({ ...request, gas: 8_000_000n }))
					submitted = true
				} catch (error) {
					failure = error
				}
			},
		}
		const view = await renderIntoDocument(<SecurityPoolTakeover positionId={source.id} model={{ snapshot }} actions={actions} />)
		lifecycle.trackRendered(view)
		const fields = view.container.querySelectorAll('input')
		for (const [index, value] of [source.id.toString(), '200', '3000', '5000', '300'].entries()) {
			const field = fields[index]
			if (field === undefined) throw new Error('Missing takeover bound')
			await act(() => {
				field.value = value
				field.dispatchEvent(new Event('input', { bubbles: true }))
			})
		}
		const button = [...view.container.querySelectorAll('button')].find(candidate => candidate.textContent === 'Take over position')
		if (button === undefined) throw new Error('Missing takeover action')
		await waitFor(() => expect(button.disabled).toBe(false))
		await act(() => button.click())
		await waitFor(
			() => {
				if (failure !== undefined) throw failure
				expect(submitted).toBe(true)
			},
			{ timeout: 30_000 },
		)
		const acquired = await loadSecurityPoolCapitalSnapshot({ client: keeper, owner: keeper.account.address, securityPool: fixture.securityPool })
		expect(acquired.ownerCommitmentRawCollateral).toBeGreaterThan(0n)
		expect(acquired.ownerPrincipalAttoRep).toBeGreaterThan(snapshot.ownerPrincipalAttoRep)
		expect(acquired.positions[0]?.queued).toBe(false)
	}, 300_000)
})
