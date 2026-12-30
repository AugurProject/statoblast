import { decodeSnapshot } from '../../src/dashboard/api-validation.ts'
import { afterEach, describe, expect, test } from 'bun:test'
import { dashboard, mainnetConfiguration, releaseDashboards, state, universe } from '../support/dashboard-page.ts'
import { waitFor } from '../../../shared/tests/support/wait-for.ts'

afterEach(releaseDashboards)

describe('universe approval and security pool selection', () => {
	test('prunes approved descendants when changing or clearing a truth path', async () => {
		const universes = [universe('1'), universe('2', '1', '1'), universe('3', '1', '2'), universe('4', '2', '1')]
		const siblingPage = await dashboard(mainnetConfiguration(['1', '2', '4']), state(undefined, [], { universes }))
		expect(siblingPage.window.document.querySelector('.ue-detail-title')?.textContent).toBe('Genesis universe')
		const sibling = siblingPage.window.document.querySelector('input[value="3"]')
		if (!(sibling instanceof siblingPage.window.HTMLInputElement)) throw new Error('Expected sibling truth control')
		sibling.click()
		await siblingPage.waitUntilComplete()
		await waitFor(() => siblingPage.approvedUniverseRequests.length > 0, 'the approved universes request')
		expect(siblingPage.approvedUniverseRequests.at(-1)?.sort()).toEqual(['1', '3'])

		const nonePage = await dashboard(mainnetConfiguration(['1', '2', '4']), state(undefined, [], { universes }))
		const none = nonePage.window.document.querySelector('input[value="2"]')
		if (!(none instanceof nonePage.window.HTMLInputElement)) throw new Error('Expected no-child truth control')
		none.click()
		await nonePage.waitUntilComplete()
		await waitFor(() => nonePage.approvedUniverseRequests.length > 0, 'the approved universes request')
		expect(nonePage.approvedUniverseRequests.at(-1)).toEqual(['1'])
	})

	test('switches a nested truth selection across the complete ancestor path', async () => {
		const universes = [universe('1'), universe('2', '1', '1'), universe('3', '1', '2'), universe('4', '2', '1'), universe('5', '3', '1')]
		const page = await dashboard(mainnetConfiguration(['1', '2', '4']), state(undefined, [], { universes }))
		const expand = page.window.document.querySelector('button[data-universe-focus="expand:3"]')
		if (!(expand instanceof page.window.HTMLButtonElement)) throw new Error('Expected branch expansion')
		expand.click()
		const destination = page.window.document.querySelector('input[value="5"]')
		if (!(destination instanceof page.window.HTMLInputElement)) throw new Error('Expected nested truth control')

		destination.click()
		await page.waitUntilComplete()
		await waitFor(() => page.approvedUniverseRequests.length > 0, 'the approved universes request')

		expect(page.approvedUniverseRequests.at(-1)?.sort()).toEqual(['1', '3', '5'])
	})

	test('serializes universe selection and pool support mutations', async () => {
		const universes = [universe('1'), universe('2', '1', '1'), universe('3', '1', '2')]
		const universePage = await dashboard(mainnetConfiguration(['1']), state(undefined, [], { universes }))
		universePage.suspendNextApprovedUniverseRequest()
		const firstUniverse = universePage.window.document.querySelector('input[value="2"]')
		const secondUniverse = universePage.window.document.querySelector('input[value="3"]')
		if (!(firstUniverse instanceof universePage.window.HTMLInputElement) || !(secondUniverse instanceof universePage.window.HTMLInputElement)) throw new Error('Expected universe controls')
		firstUniverse.click()
		await waitFor(() => universePage.approvedUniverseRequests.length === 1, 'the first approved universes request')
		const pendingSecondUniverse = universePage.window.document.querySelector('input[value="3"]')
		if (!(pendingSecondUniverse instanceof universePage.window.HTMLInputElement)) throw new Error('Expected pending universe control')
		expect(pendingSecondUniverse.disabled).toBe(true)
		secondUniverse.click()
		expect(universePage.approvedUniverseRequests).toHaveLength(1)
		universePage.releaseApprovedUniverseRequest()
		await universePage.waitUntilComplete()
		await Bun.sleep(1)
		expect(universePage.approvedUniverseRequests).toEqual([['1', '2']])

		const poolPage = await dashboard(mainnetConfiguration(), state())
		poolPage.suspendNextSelectedPoolRequest()
		const remove = poolPage.window.document.querySelector('#security-pool-selections button')
		const fields = poolPage.window.document.querySelector('#security-pool-selection-form fieldset')
		if (!(remove instanceof poolPage.window.HTMLButtonElement) || !(fields instanceof poolPage.window.HTMLFieldSetElement)) throw new Error('Expected security pool controls')
		remove.click()
		await waitFor(() => poolPage.supportedPoolRequests.length === 1, 'the pool support request')
		expect(fields.disabled).toBe(true)
		expect(poolPage.supportedPoolRequests).toHaveLength(1)
		poolPage.releaseSelectedPoolRequest()
		await poolPage.waitUntilComplete()
		expect(poolPage.supportedPoolRequests).toEqual([{ address: '0x1111111111111111111111111111111111111111', universeId: '0', supported: false, chainId: 1 }])
	})

	test('preserves security pool input focus and edits across polling', async () => {
		const page = await dashboard(mainnetConfiguration())
		const input = page.window.document.querySelector('#security-pool-selection-form input[name="address"]')
		if (!(input instanceof page.window.HTMLInputElement)) throw new Error('Expected security pool address input')
		input.value = '0x1234'
		input.focus()
		await page.refresh()
		expect(page.window.document.activeElement).toBe(input)
		expect(input.value).toBe('0x1234')
	})
})

test('keeps a large universe registry compact and finds collapsed descendants with their lineage', async () => {
	const universes = [universe('0'), ...Array.from({ length: 5000 }, (_, index) => universe(String(index + 1), '0', String(index + 1))), universe('6000', '1', '2'), universe('6001', '5000', '1')]
	const page = await dashboard(mainnetConfiguration(['0']), state(undefined, [], { universes }))
	expect(page.window.document.querySelectorAll('.ue-row')).toHaveLength(60)
	const more = page.window.document.querySelector('.ue-more')
	if (!(more instanceof page.window.HTMLButtonElement)) throw new Error('Expected universe pagination')
	more.click()
	expect(page.window.document.querySelectorAll('.ue-row')).toHaveLength(120)
	const search = page.window.document.querySelector('.ue-search')
	if (!(search instanceof page.window.HTMLInputElement)) throw new Error('Expected universe search')
	search.value = '5000'
	search.dispatchEvent(new page.window.Event('input'))
	const distant = page.window.document.querySelector('.ue-node')
	if (!(distant instanceof page.window.HTMLButtonElement)) throw new Error('Expected distant parent')
	distant.click()
	const children = Array.from(page.window.document.querySelectorAll('.ue-parent-link')).find(button => button.textContent?.startsWith('View 1 child'))
	if (!(children instanceof page.window.HTMLButtonElement)) throw new Error('Expected child navigation')
	children.click()
	expect(page.window.document.querySelector('input[value="6001"]')).not.toBeNull()
	expect(page.window.document.querySelectorAll('.ue-row').length).toBeLessThanOrEqual(60)
	search.value = '6000'
	search.dispatchEvent(new page.window.Event('input'))
	expect(page.window.document.querySelectorAll('.ue-row')).toHaveLength(1)
	const inspect = page.window.document.querySelector('.ue-node')
	if (!(inspect instanceof page.window.HTMLButtonElement)) throw new Error('Expected matching universe')
	inspect.click()
	expect(page.window.document.querySelector('.ue-lineage')?.textContent).toBe('Genesis universe › Universe 0x1 › Universe 0x1770')
	const approval = page.window.document.querySelector('.ue-approve')
	if (!(approval instanceof page.window.HTMLInputElement)) throw new Error('Expected approval control')
	approval.click()
	await page.waitUntilComplete()
	await waitFor(() => page.approvedUniverseRequests.length > 0, 'the approved universes request')
	expect(page.approvedUniverseRequests.at(-1)).toEqual(['0', '1', '6000'])
})

test('rejects malformed numeric pool fields before they reach monitored pool rendering', () => {
	const valid = state()
	const pool = valid.pools[0]
	if (pool === undefined) throw new Error('Missing pool fixture')
	for (const badPool of [
		{ ...pool, multiplierBps: 'invalid' },
		{ ...pool, parent: 'invalid' },
		{ ...pool, botVault: { ...pool.botVault, healthBps: 'invalid' } },
	]) {
		expect(() => decodeSnapshot({ ...valid, pools: [badPool] })).toThrow('invalid state snapshot')
	}
})

test('adds exact security pool/universe scopes and preserves entered values after a failed save', async () => {
	const page = await dashboard(mainnetConfiguration(), state())
	const form = page.window.document.querySelector('#security-pool-selection-form')
	const address = page.window.document.querySelector('input[name="address"]')
	const universeId = page.window.document.querySelector('input[name="universeId"]')
	if (!(form instanceof page.window.HTMLFormElement) || !(address instanceof page.window.HTMLInputElement) || !(universeId instanceof page.window.HTMLInputElement)) throw new Error('Security pool form missing')
	address.value = '0x2222222222222222222222222222222222222222'
	universeId.value = '7'
	page.setSelectionFailure(true)
	form.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
	await page.waitUntilComplete()
	expect(address.value).toBe('0x2222222222222222222222222222222222222222')
	expect(universeId.value).toBe('7')
	expect(page.window.document.querySelector('#security-pool-selection-status')?.textContent).toContain('Could not save')
	page.setSelectionFailure(false)
	form.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
	await page.waitUntilComplete()
	expect(page.supportedPoolRequests.at(-1)).toEqual({ address: address.value, universeId: '7', supported: true, chainId: 1 })
	expect(page.window.document.querySelector('#security-pool-selections')?.textContent).toContain('universe 7')
})

test('shows independent wallet REP balances for distinct tokens without summing them', async () => {
	const page = await dashboard(mainnetConfiguration(), state(undefined, [], { walletRep: { '0x1111111111111111111111111111111111111111': '2', '0x2222222222222222222222222222222222222222': '3' } }))
	const labels = Array.from(page.window.document.querySelectorAll('#wallet-metrics dt'), node => node.textContent).filter(label => label?.startsWith('Wallet REP'))
	expect(labels).toEqual([expect.stringContaining('1111'), expect.stringContaining('2222')])
	const wallet = page.window.document.querySelector('#wallet-metrics')?.textContent
	expect(wallet).toContain('2 REP')
	expect(wallet).toContain('3 REP')
	expect(wallet).not.toContain('5 REP')
})
