import { afterEach, describe, expect, test } from 'bun:test'
import example from '../../config/operator.example.json'
import { control, dashboard, mainnetConfiguration, releaseDashboards, state } from '../support/dashboard-page.ts'
import { waitFor } from '../../../shared/tests/support/wait-for.ts'

afterEach(releaseDashboards)

describe('liquidation policy and market forms', () => {
	test('rejects an invalid liquidation limit before opening the strategy review', async () => {
		const saved = mainnetConfiguration()
		saved.strategy = { ...example.strategy }
		const page = await dashboard(saved, state())
		const form = page.window.document.getElementById('strategy-form')
		const minimum = page.window.document.querySelector('#strategy-form input[name="maximumPrincipalRep"]')
		if (!(form instanceof page.window.HTMLFormElement) || !(minimum instanceof page.window.HTMLInputElement)) throw new Error('Expected strategy controls')
		minimum.value = '26'
		form.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
		await waitFor(() => page.window.document.getElementById('strategy-status')?.textContent?.includes('Security pool principal limit') === true, 'the principal limit rejection')
		expect(page.window.document.querySelector('.operator-confirm-dialog')).toBeNull()
		expect(page.window.document.getElementById('strategy-status')?.textContent).toContain('Security pool principal limit exceeds total security pool principal limit')
	})

	test('strategy review includes units for ETH, REP, and bps changes', async () => {
		const saved = mainnetConfiguration()
		saved.strategy = { ...example.strategy }
		const page = await dashboard(saved, state())
		const form = page.window.document.getElementById('strategy-form')
		if (!(form instanceof page.window.HTMLFormElement)) throw new Error('Expected strategy form')
		for (const [name, value] of [
			['maximumGasCostEth', '0.03'],
			['walletReserveRep', '120'],
			['targetHealthFactorBps', '13000'],
		] as const) {
			const input = form.querySelector(`[name="${name}"]`)
			if (!(input instanceof page.window.HTMLInputElement)) throw new Error(`Expected ${name} input`)
			input.value = value
		}
		form.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
		const review = await page.confirmationReview()
		expect(review?.textContent).toContain('0.02 ETH→0.03 ETH')
		expect(review?.textContent).toContain('100 REP→120 REP')
		expect(review?.textContent).toContain('15000 bps→13000 bps')
		expect(review?.textContent).not.toContain('decimal places')
	})

	test('saves the reviewed security pool limits in the executor policy', async () => {
		const page = await dashboard(mainnetConfiguration(), state())
		const form = page.window.document.getElementById('strategy-form')
		if (!(form instanceof page.window.HTMLFormElement)) throw new Error('Missing strategy form')
		for (const [name, value] of Object.entries({ maximumPrincipalRep: '5', maximumTotalPrincipalRep: '10', maximumCommitmentCollateral: '2', maximumOwnFundingRep: '3' })) {
			const input = form.querySelector(`[name="${name}"]`)
			if (!(input instanceof page.window.HTMLInputElement)) throw new Error(`Missing ${name}`)
			input.value = value
		}
		const enabled = form.querySelector('[name="allowFundedTakeovers"]')
		if (!(enabled instanceof page.window.HTMLInputElement)) throw new Error('Missing opt-in')
		enabled.checked = true
		form.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
		await page.confirmOperatorAction()
		await waitFor(() => page.strategyRequests.length > 0, 'the strategy request')
		expect(page.strategyRequests).toEqual([expect.objectContaining({ securityPoolPolicy: expect.objectContaining({ allowFundedTakeovers: true, maximumPrincipalRep: '5', maximumTotalPrincipalRep: '10', maximumCommitmentCollateral: '2', maximumOwnFundingRep: '3' }) })])
	})

	test('reviews and saves the takeover income horizon in seconds', async () => {
		const page = await dashboard(mainnetConfiguration(), state())
		const form = page.window.document.getElementById('strategy-form')
		const input = form?.querySelector('[name="takeoverIncomeHorizonSeconds"]')
		if (!(form instanceof page.window.HTMLFormElement) || !(input instanceof page.window.HTMLInputElement)) throw new Error('Missing takeover income horizon field')
		expect([input.value, input.closest('label')?.textContent]).toEqual(['0', expect.stringContaining('0 excludes future fees')])
		input.value = '86400'
		form.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
		const review = await page.confirmationReview()
		expect(review?.textContent).toContain('Takeover income horizon')
		expect(review?.textContent).toContain('0 seconds→86400 seconds')
		await page.confirmOperatorAction()
		await waitFor(() => page.strategyRequests.length > 0, 'the strategy request')
		expect(page.strategyRequests).toEqual([expect.objectContaining({ securityPoolPolicy: expect.objectContaining({ takeoverIncomeHorizonSeconds: 86_400 }) })])
	})

	test('keeps saved policy settings that the policy form does not edit', async () => {
		const saved = mainnetConfiguration()
		saved.securityPoolPolicy = { ...saved.securityPoolPolicy, takeoverIncomeHorizonSeconds: 86_400 }
		const page = await dashboard(saved, state())
		const form = page.window.document.getElementById('strategy-form')
		const input = form?.querySelector('[name="minimumNetRewardEth"]')
		if (!(form instanceof page.window.HTMLFormElement) || !(input instanceof page.window.HTMLInputElement)) throw new Error('Expected strategy controls')
		input.value = '0.123'
		form.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
		const review = await page.confirmationReview()
		expect(review?.textContent).not.toContain('horizon')
		expect(review?.textContent).not.toContain('Enabled')
		await page.confirmOperatorAction()
		await waitFor(() => page.strategyRequests.length > 0, 'the strategy request')
		expect(page.strategyRequests).toEqual([expect.objectContaining({ securityPoolPolicy: expect.objectContaining({ minimumNetRewardEth: '0.123', takeoverIncomeHorizonSeconds: 86_400 }) })])
	})

	test('rejects an amount with more than 18 decimal places before opening strategy review', async () => {
		const saved = mainnetConfiguration()
		saved.strategy = { ...example.strategy }
		const page = await dashboard(saved, state())
		const form = page.window.document.getElementById('strategy-form')
		const input = form?.querySelector('[name="maximumGasCostEth"]')
		if (!(form instanceof page.window.HTMLFormElement) || !(input instanceof page.window.HTMLInputElement)) throw new Error('Expected strategy controls')
		input.value = '0.0000000000000000001'
		form.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
		await waitFor(() => page.window.document.getElementById('strategy-status')?.textContent?.includes('at most 18 places') === true, 'the decimal places rejection')
		expect(page.window.document.querySelector('.operator-confirm-dialog')).toBeNull()
		expect(page.window.document.getElementById('strategy-status')?.textContent).toContain('Maximum gas cost (ETH) must be a non-negative decimal with at most 18 places')
	})

	test('market review omits canonical root identity restored by the server', async () => {
		const saved = mainnetConfiguration()
		saved.centralizedMarkets = { ...example.centralizedMarkets, assetAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', assetChainId: 1 }
		const page = await dashboard(saved, state())
		const form = page.window.document.getElementById('market-configuration-form')
		if (!(form instanceof page.window.HTMLFormElement)) throw new Error('Expected market configuration form')
		form.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
		const review = await page.confirmationReview()
		expect(review).not.toBeNull()
		expect(review?.textContent).not.toContain('assetAddress')
		expect(review?.textContent).not.toContain('assetChainId')
	})

	test('saves a REP/ETH source without an ETH market', async () => {
		const saved = mainnetConfiguration()
		saved.centralizedMarkets = { ...example.centralizedMarkets, sources: [{ exchangeId: 'kraken', repMarket: 'REP/ETH', ethMarket: null }] }
		const page = await dashboard(saved, state())
		const form = page.window.document.getElementById('market-configuration-form')
		const minimumSources = page.window.document.querySelector('#market-configuration-editor input[type="number"][min="1"][max="100"]')
		if (!(form instanceof page.window.HTMLFormElement) || !(minimumSources instanceof page.window.HTMLInputElement)) throw new Error('Expected market configuration controls')
		minimumSources.value = '1'
		minimumSources.dispatchEvent(new page.window.Event('input', { bubbles: true }))
		const save = form.querySelector('button[type="submit"]')
		if (!(save instanceof page.window.HTMLButtonElement)) throw new Error('Expected market save button')
		await waitFor(() => !save.disabled, 'the market save button to unlock')
		expect(form.checkValidity()).toBe(true)
		expect(save.disabled).toBe(false)
		save.click()
		await page.confirmOperatorAction()
		await waitFor(() => page.marketConfigurationRequests.length > 0, 'the market configuration request')
		expect(page.marketConfigurationRequests).toHaveLength(1)
		expect(page.marketConfigurationRequests[0]).toMatchObject({ root: { sources: [{ exchangeId: 'kraken', repMarket: 'REP/ETH', ethMarket: null }] } })
	})

	test('enables saving when removing a source is the only change', async () => {
		const saved = mainnetConfiguration()
		saved.centralizedMarkets = { ...example.centralizedMarkets, sources: [{ exchangeId: 'kraken', repMarket: 'REP/ETH', ethMarket: null }] }
		const page = await dashboard(saved, state())
		const form = page.window.document.getElementById('market-configuration-form')
		const remove = page.window.document.querySelector('#market-configuration-editor section:first-child .market-editor-row button')
		if (!(form instanceof page.window.HTMLFormElement) || !(remove instanceof page.window.HTMLButtonElement)) throw new Error('Expected source removal controls')
		const save = form.querySelector('button[type="submit"]')
		if (!(save instanceof page.window.HTMLButtonElement)) throw new Error('Expected market save button')
		expect(save.disabled).toBe(true)
		remove.click()
		await waitFor(() => !save.disabled, 'the market save button to unlock')
		expect(save.disabled).toBe(false)
		save.click()
		await page.confirmOperatorAction()
		await waitFor(() => page.marketConfigurationRequests.length > 0, 'the market configuration request')
		expect(page.marketConfigurationRequests).toHaveLength(1)
		expect(page.marketConfigurationRequests[0]).toMatchObject({ root: { sources: [] } })
	})

	test('locks the strategy form through its review so it cannot be sent twice', async () => {
		const saved = mainnetConfiguration()
		saved.strategy = { ...example.strategy }
		const page = await dashboard(saved, state())
		const form = control(page, '#strategy-form', page.window.HTMLFormElement)
		const fields = control(page, '#strategy-fields', page.window.HTMLFieldSetElement)
		const reserve = control(page, '#strategy-form input[name="walletReserveRep"]', page.window.HTMLInputElement)
		reserve.value = '120'
		reserve.dispatchEvent(new page.window.Event('input', { bubbles: true }))
		form.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
		await page.confirmationReview()
		await page.refresh()
		expect(fields.disabled).toBe(true)
		await page.confirmOperatorAction()
		await page.waitUntilComplete()
		await waitFor(() => page.window.document.getElementById('strategy-status')?.textContent === 'Saved', 'the strategy save')
		expect(page.strategyRequests).toHaveLength(1)
		expect(page.strategyRequests[0]).toMatchObject({ walletReserveRep: '120' })
		expect(fields.disabled).toBe(false)
		expect(page.window.document.getElementById('strategy-status')?.textContent).toBe('Saved')
	})
})
