import { MAINNET_NETWORK_PROFILE } from '@zoltar/ui-core-shared/wallet/networkProfile.js'
import { describe, expect, test } from 'bun:test'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { renderIntoDocument } from '@zoltar/ui-core-shared/tests/testUtils/renderIntoDocument.js'
import { installDomTestLifecycle } from '@zoltar/ui-core-shared/tests/testUtils/domTestLifecycle.js'
import { waitFor } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { createFakeBackend } from '@zoltar/ui-core-shared/tests/testUtils/fakeBackend.js'
import { installActiveEnvironmentForTesting, resetActiveEnvironmentForTesting } from '@zoltar/ui-core-shared/lib/activeEnvironment.js'
import { unscopedTransaction } from '@zoltar/ui-core-shared/transactions/transactionScope.js'
import { SecurityPoolPriceReport } from '@zoltar/ui-statoblast-shared/features/security-pools/components/SecurityPoolPriceReport.js'
import { accountPriceTarget, type SecurityPoolPriceParameters } from '@zoltar/ui-statoblast-shared/features/security-pools/hooks/useSecurityPoolPrice.js'
import { changedSinceReview } from '@zoltar/ui-statoblast-shared/copy/app.js'
import * as copy from '@zoltar/ui-statoblast-shared/copy/securityPoolReportTakeover.js'
import * as priceCopy from '@zoltar/ui-statoblast-shared/copy/securityPoolPrice.js'
import type { SecurityPoolTransaction } from '@zoltar/ui-statoblast-shared/protocol/securityPool.js'
import { formatEther } from '@zoltar/core-shared/evm/ethereum'
import { buildSecurityPoolPriceRequest, loadSecurityPoolCapitalSnapshot, loadSecurityPoolPriceSnapshot } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { useSecurityPoolFixture, unit } from '../../../../../../solidity/ts/tests/statoblast/securityPoolFixture'
import { writeContractAndWait } from '../../../../../../solidity/ts/testSupport/simulator/utils/clients'
import { approveToken } from '../../../../../../solidity/ts/testSupport/simulator/utils/utilities'
import { getRepTokenAddress } from '../../../../../../solidity/ts/testSupport/simulator/utils/contracts/zoltar'
import { openOracleSettle, openOracleSettleWithGasPrice, wrapWeth } from '../../../../../../solidity/ts/testSupport/simulator/utils/contracts/statoblast'
import {
	statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as ledgerArtifact,
} from '../../../../../../solidity/ts/types/contractArtifact'

/** A tenth of the fixture's 1.01 WETH minimum report at 4 REP per WETH, which is below 2% of the 400 REP pledge. */
const cappedReporterFee = (404n * unit) / 1000n
const receiverLiquidating = 'A liquidating position cannot receive a takeover.'
const lifecycle = installDomTestLifecycle({ afterTest: resetActiveEnvironmentForTesting })

describe('a price report with an attached takeover against native security pool contracts', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	const load = (owner: `0x${string}`) => loadSecurityPoolCapitalSnapshot({ client: fixture.other(), owner, securityPool: fixture.securityPool })
	/** The sponsor can start from its own position, after setting each of these commitments in turn. */
	async function setup(deposit: bigint, commitments: readonly bigint[] = []) {
		await fixture.prepare(400n * unit, 100n * unit)
		await fixture.mint(100n * unit)
		await fixture.base.mockWindow.advanceTime(7201n)
		const sponsor = fixture.other()
		await fixture.deposit(deposit, sponsor)
		if (commitments.length > 0) {
			await fixture.refreshPrice()
			for (const commitment of commitments) await fixture.authorize(commitment, sponsor)
			await fixture.base.mockWindow.advanceTime(7201n)
		}
		const address = await sponsor.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'priceFeed', args: [fixture.base.genesisUniverse] })
		const feed = { abi: feedArtifact.abi, address }
		await wrapWeth(sponsor, 200n * unit)
		await approveToken(sponsor, await sponsor.readContract({ ...feed, functionName: 'weth' }), address)
		await approveToken(sponsor, await sponsor.readContract({ ...feed, functionName: 'reputationToken' }), address)
		installActiveEnvironmentForTesting({ ...createFakeBackend({ accountAddress: sponsor.account.address, profile: { ...MAINNET_NETWORK_PROFILE, genesisRepTokenAddress: getRepTokenAddress(fixture.base.genesisUniverse) } }), createReadClient: () => sponsor })
		const outcome: { submitted: number; failure: unknown; beforeSubmit: () => Promise<void>; gasPrice?: bigint; last?: SecurityPoolTransaction } = { submitted: 0, failure: undefined, beforeSubmit: async () => undefined }
		const actions: SecurityPoolPriceParameters['actions'] = {
			scope: unscopedTransaction,
			busy: undefined,
			ownerReason: undefined,
			runSecurityPoolAction: async (_action, _label, build, _refresh, onSuccess) => {
				try {
					const request = await build()
					outcome.last = request
					await outcome.beforeSubmit()
					await request.validateBeforeSubmit?.()
					const hash = await writeContractAndWait(sponsor, () => sponsor.sendTransaction({ to: request.to, data: request.data, value: request.value ?? 0n, gas: 12_000_000n, ...(outcome.gasPrice === undefined ? {} : { gasPrice: outcome.gasPrice }) }))
					await onSuccess?.({ hash, receipt: await sponsor.waitForTransactionReceipt({ hash }) })
					outcome.submitted++
				} catch (error) {
					outcome.failure = error
				}
			},
		}
		const report = async () => <SecurityPoolPriceReport scope='universe' target={accountPriceTarget({ ...(await load(sponsor.account.address)), importing: false })} actions={actions} bidder={sponsor.account.address} />
		const view = lifecycle.trackRendered(await renderIntoDocument(await report()))
		const type = async (label: string, value: string) => {
			const input = [...view.container.querySelectorAll('input')].find(candidate => candidate.labels?.[0]?.textContent?.includes(label))
			if (input === undefined) throw new Error(`Missing ${label}`)
			await act(() => {
				input.value = value
				input.dispatchEvent(new Event('input', { bubbles: true }))
			})
			return input
		}
		const button = (label: string) => {
			const found = [...view.container.querySelectorAll('button')].find(candidate => candidate.textContent === label)
			if (found === undefined) throw new Error(`Missing ${label}`)
			return found
		}
		const click = async (label: string) => {
			const { submitted } = outcome
			await waitFor(() => expect(button(label).disabled).toBe(false), { timeout: 20_000 })
			await act(() => button(label).click())
			await waitFor(() => expect(outcome.submitted > submitted || outcome.failure !== undefined).toBe(true), { timeout: 60_000 })
		}
		const attach = async (price: string) => {
			await type('REP price (REP per', price)
			const checkbox = view.container.querySelector<HTMLInputElement>('input[type="checkbox"]')
			if (checkbox === null) throw new Error('Missing attach choice')
			await act(() => checkbox.click())
			const target = (await load(fixture.owner().account.address)).positions[0]
			if (target === undefined) throw new Error('Missing target position')
			await type(copy.position, target.id.toString())
		}
		const renderReport = async () => {
			const next = await report()
			await act(() => render(next, view.container))
		}
		const advance = async () => {
			await fixture.base.mockWindow.advanceTime(481n)
			await renderReport()
		}
		return { renderReport, sponsor, outcome, view, type, button, click, attach, advance }
	}

	test.each(['2.2', '4'])('runs at settlement and earns the quoted reporter fee at a price of %s', async price => {
		const { sponsor, outcome, view, click, attach, advance } = await setup(3_000n * unit)
		await attach(price)
		await click(copy.request)
		if (outcome.failure !== undefined) throw outcome.failure
		expect(outcome.last?.reviewDescription).toContain('the report still counts')
		// The choice belongs to the submitted report, so the next one starts without a takeover.
		await waitFor(() => expect(view.container.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(false))
		expect(view.container.textContent).toContain(copy.waiting)
		const before = await load(sponsor.account.address)
		const sourceBefore = await load(fixture.owner().account.address)
		await advance()
		await click(priceCopy.settle)
		if (outcome.failure !== undefined) throw outcome.failure
		await waitFor(() => expect(view.container.textContent).toContain(copy.succeeded))
		const after = await load(sponsor.account.address)
		const reward = after.ownerPrincipalAttoRep - before.ownerPrincipalAttoRep
		expect(reward).toBeGreaterThan(0n)
		if (price === '4') expect(reward).toBe(cappedReporterFee)
		expect(outcome.submitted).toBe(2)
		expect(after.ownerCommitmentRawCollateral).toBeGreaterThan(0n)
		const source = await load(fixture.owner().account.address)
		expect(source.ownerPrincipalAttoRep).toBe(sourceBefore.ownerPrincipalAttoRep - reward)
		expect(source.ownerCommitmentRawCollateral + after.ownerCommitmentRawCollateral).toBe(100n * unit)
	}, 300_000)

	test('uses the REP released by the reporter’s own finished exit', async () => {
		const { sponsor, outcome, click, attach, advance } = await setup(3_000n * unit, [50n * unit, 0n])
		const ledger = { abi: ledgerArtifact.abi, address: await fixture.capitalFor() }
		const account = await sponsor.readContract({ ...ledger, functionName: 'ownerAccount', args: [sponsor.account.address] })
		// The exit has finished, but nothing has credited its REP back yet.
		expect(account.freeAttoRep).toBeLessThan(3_000n * unit)
		expect(account.positionId).toBeGreaterThan(0n)
		await attach('4')
		await click(copy.request)
		if (outcome.failure !== undefined) throw outcome.failure
		await advance()
		await click(priceCopy.settle)
		if (outcome.failure !== undefined) throw outcome.failure
		const after = await load(sponsor.account.address)
		expect(after.ownerCommitmentRawCollateral).toBeGreaterThan(0n)
		expect(after.ownerPrincipalAttoRep).toBe(3_000n * unit + cappedReporterFee)
	}, 300_000)

	test('refuses a price that would also liquidate the reporter’s own position', async () => {
		// Healthy at the accepted price of 1, but not at the reported price.
		const { view, button, attach } = await setup(300n * unit, [100n * unit])
		await attach('4')
		await waitFor(() => expect(view.container.querySelector('.statoblast-report-takeover')?.textContent).toContain(receiverLiquidating), { timeout: 20_000 })
		expect(button(copy.request).disabled).toBe(true)
	}, 300_000)

	test('shows the exact reporter fee and explains a deposit that is too small', async () => {
		const { view, button, attach, type } = await setup(10n * unit)
		await attach('4')
		await waitFor(() => expect(view.container.textContent).toContain('more REP in the Capital tab first'), { timeout: 20_000 })
		const row = [...view.container.querySelectorAll('.statoblast-report-takeover dl > div')].find(candidate => candidate.querySelector('dt')?.textContent === copy.reporterFee)
		expect(row?.textContent).toContain(formatEther(cappedReporterFee))
		// A floor above the quote is reported on its own field.
		const floor = await type(copy.minimumReward, '9')
		await waitFor(() => expect(floor.getAttribute('aria-invalid')).toBe('true'))
		await type(copy.minimumReward, '')
		expect(button(copy.request).disabled).toBe(true)
	}, 300_000)

	test('keeps the estimate on screen while a new block reloads the pool, without allowing a stale one to be sent', async () => {
		const { sponsor, view, button, attach, type, renderReport } = await setup(3_000n * unit)
		const preview = () => view.container.querySelector('.statoblast-report-takeover dl')?.textContent
		await attach('4')
		await waitFor(() => expect(button(copy.request).disabled).toBe(false), { timeout: 20_000 })
		const shown = preview()
		expect(shown).toBeDefined()
		await fixture.base.mockWindow.advanceTime(12n)
		await writeContractAndWait(sponsor, () => sponsor.sendTransaction({ to: sponsor.account.address, value: 0n }))
		await renderReport()
		expect(preview()).toBe(shown)
		expect(button(copy.request).disabled).toBe(true)
		expect(view.container.querySelector('.statoblast-report-takeover')?.textContent).toContain(copy.updating)
		await waitFor(() => expect(button(copy.request).disabled).toBe(false), { timeout: 20_000 })
		// An unusable report amount is explained as such, and clears the estimate it no longer supports.
		await type('Report collateral', 'x')
		await waitFor(() => expect(view.container.querySelector('.statoblast-report-takeover')?.textContent).toContain(priceCopy.collateralInvalid))
		expect(preview()).toBeUndefined()
	}, 300_000)

	test('refuses a price that leaves the position healthy, and refuses to send when the reviewed state changed', async () => {
		const { sponsor, outcome, view, type, button, click, attach } = await setup(3_000n * unit)
		await attach('1')
		await waitFor(() => expect(view.container.textContent).toContain(copy.noLiquidation), { timeout: 20_000 })
		expect(button(copy.request).disabled).toBe(true)
		await type('REP price (REP per', '4')
		outcome.beforeSubmit = async () => {
			await fixture.deposit(5n * unit, sponsor)
		}
		await click(copy.request)
		expect(String(outcome.failure)).toContain(changedSinceReview)
		expect(outcome.submitted).toBe(0)
	}, 300_000)

	/** The pool owner opens a report outside this app, and its ID is returned. */
	const openRivalReport = async () => {
		const owner = fixture.owner()
		const address = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'priceFeed', args: [fixture.base.genesisUniverse] })
		await wrapWeth(owner, 10n * unit)
		await approveToken(owner, await owner.readContract({ abi: feedArtifact.abi, address, functionName: 'weth' }), address)
		await approveToken(owner, getRepTokenAddress(fixture.base.genesisUniverse), address)
		const rival = await loadSecurityPoolPriceSnapshot({ client: owner, securityPool: fixture.securityPool, owner: owner.account.address, universeId: fixture.base.genesisUniverse })
		await writeContractAndWait(owner, () => owner.sendTransaction({ ...buildSecurityPoolPriceRequest(rival, 4n * unit, 10n * unit), gas: 12_000_000n }))
		return (await loadSecurityPoolPriceSnapshot({ client: owner, securityPool: fixture.securityPool, owner: owner.account.address, universeId: fixture.base.genesisUniverse })).observation?.pendingReportId ?? 0n
	}

	test('opens no second report until the pending one is completed, even after its price expires', async () => {
		const { outcome, view, button, click, attach, renderReport } = await setup(3_000n * unit)
		await attach('4')
		await click(copy.request)
		if (outcome.failure !== undefined) throw outcome.failure
		await attach('4')
		await waitFor(() => expect(view.container.textContent).toContain('is still pending'), { timeout: 20_000 })
		expect(button(copy.request).disabled).toBe(true)
		await fixture.base.mockWindow.advanceTime(20_000n)
		await renderReport()
		await waitFor(() => expect(button(priceCopy.settle).disabled).toBe(false), { timeout: 20_000 })
		expect(button(copy.request).disabled).toBe(true)
		await click(priceCopy.settle)
		if (outcome.failure !== undefined) throw outcome.failure
		await waitFor(() => expect(button(copy.request).disabled).toBe(false), { timeout: 20_000 })
		expect(view.container.textContent).not.toContain('is still pending')
		// The panel follows the feed's one pending report, not the one this app opened earlier.
		const rival = await openRivalReport()
		expect(rival).toBeGreaterThan(0n)
		await renderReport()
		await waitFor(() => expect(view.container.textContent).toContain(priceCopy.reportPendingNotice(rival)), { timeout: 20_000 })
		await waitFor(() => expect(view.container.textContent).toContain(priceCopy.settleReportStep(rival)), { timeout: 20_000 })
		expect(button(copy.request).disabled).toBe(true)
	}, 300_000)

	test('refuses to send when another report opens after the review', async () => {
		const { outcome, click, attach } = await setup(3_000n * unit)
		await attach('4')
		outcome.beforeSubmit = async () => {
			await openRivalReport()
		}
		await click(copy.request)
		expect(String(outcome.failure)).toContain('is still pending')
		expect(outcome.submitted).toBe(0)
	}, 300_000)

	test('asks for recovery when a settlement above the fee limit did not run the takeover', async () => {
		const { sponsor, outcome, view, click, attach, renderReport } = await setup(3_000n * unit)
		await attach('4')
		await click(copy.request)
		if (outcome.failure !== undefined) throw outcome.failure
		const feed = await sponsor.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'priceFeed', args: [fixture.base.genesisUniverse] })
		const report = await sponsor.readContract({ abi: feedArtifact.abi, address: feed, functionName: 'pendingReportId' })
		await fixture.base.mockWindow.advanceTime(481n)
		const [, ceiling] = await sponsor.readContract({ abi: feedArtifact.abi, address: feed, functionName: 'reportCandidates', args: [report] })
		const fee = ceiling + 1n
		await fixture.base.mockWindow.request({ method: 'anvil_setNextBlockBaseFeePerGas', params: [`0x${fee.toString(16)}`] })
		await openOracleSettleWithGasPrice(fixture.owner(), report, 2n * fee)
		outcome.gasPrice = ceiling
		const lowerBaseFee = () => fixture.base.mockWindow.request({ method: 'anvil_setNextBlockBaseFeePerGas', params: [`0x${ceiling.toString(16)}`] })
		await lowerBaseFee()
		await fixture.base.mockWindow.request({ method: 'evm_mine', params: [] })
		await renderReport()
		await waitFor(() => expect(view.container.textContent).toContain(copy.recover), { timeout: 20_000 })
		outcome.beforeSubmit = async () => {
			await lowerBaseFee()
		}
		await click(priceCopy.recover)
		if (outcome.failure !== undefined) throw outcome.failure
		await waitFor(() => expect(view.container.textContent).toContain(copy.succeeded), { timeout: 20_000 })
	}, 300_000)

	test('points to the Capital tab after someone else settles the report', async () => {
		const { outcome, view, click, attach, renderReport } = await setup(3_000n * unit)
		await attach('4')
		await click(copy.request)
		if (outcome.failure !== undefined) throw outcome.failure
		await waitFor(() => expect(view.container.textContent).toContain(copy.waiting), { timeout: 20_000 })
		const settler = fixture.owner()
		const feed = await settler.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'priceFeed', args: [fixture.base.genesisUniverse] })
		const report = await settler.readContract({ abi: feedArtifact.abi, address: feed, functionName: 'pendingReportId' })
		await fixture.base.mockWindow.advanceTime(481n)
		await openOracleSettle(settler, report)
		await renderReport()
		await waitFor(() => expect(view.container.textContent).toContain(copy.settled), { timeout: 20_000 })
		expect(view.container.textContent).not.toContain(copy.waiting)
	}, 300_000)

	test('reports a failed takeover without hiding that the price settled', async () => {
		const { sponsor, outcome, view, click, attach, advance } = await setup(3_000n * unit)
		await attach('4')
		await click(copy.request)
		if (outcome.failure !== undefined) throw outcome.failure
		// The sponsor no longer holds the REP that the position needs.
		await writeContractAndWait(sponsor, () => sponsor.writeContract({ abi: ledgerArtifact.abi, address: fixture.underwriterLedger, functionName: 'withdrawPrincipal', args: [2_900n * unit, sponsor.account.address] }))
		await advance()
		await click(priceCopy.settle)
		if (outcome.failure !== undefined) throw outcome.failure
		await waitFor(() => expect(view.container.textContent).toContain(copy.failed))
		expect((await load(sponsor.account.address)).ownerCommitmentRawCollateral).toBe(0n)
	}, 300_000)
})
