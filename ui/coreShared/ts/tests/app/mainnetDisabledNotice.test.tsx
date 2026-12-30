import { expect, test } from 'bun:test'
import { zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { MainnetDisabledNotice } from '../../app/components/MainnetDisabledNotice.js'
import { HeaderToolbar } from '../../components/HeaderToolbar.js'
import { AppHeaderShell } from '../../app/components/AppHeaderShell.js'
import { installActiveEnvironmentForTesting, resetActiveEnvironmentForTesting } from '../../lib/activeEnvironment.js'
import { createFakeBackend, createFakeSimulationProfile } from '../testUtils/fakeBackend.js'
import { installDomTestLifecycle } from '../testUtils/domTestLifecycle.js'
import { renderIntoDocument } from '../testUtils/renderIntoDocument.js'
import { fireEvent, waitFor, within } from '../testUtils/queries.js'

const { trackRendered } = installDomTestLifecycle({ afterTest: () => resetActiveEnvironmentForTesting() })

test('notice only shows the notice for a connected mainnet wallet and follows wallet events', async () => {
	let chainId = '0x1'
	let connected = false
	let refreshAccounts: () => void = () => undefined
	let refreshChain: () => void = () => undefined
	const backend = createFakeBackend()
	backend.getAccounts = async () => (connected ? [zeroAddress] : [])
	backend.getChainId = async () => chainId
	backend.subscribeAccountsChanged = handler => {
		refreshAccounts = handler
		return () => {
			refreshAccounts = () => undefined
		}
	}
	backend.subscribeChainChanged = handler => {
		refreshChain = handler
		return () => {
			refreshChain = () => undefined
		}
	}
	installActiveEnvironmentForTesting(backend)
	const rendered = trackRendered(await renderIntoDocument(<AppHeaderShell renderOverview={({ navigation, settingsMenu }) => <HeaderToolbar brand='App' controls={<MainnetDisabledNotice />} navigation={navigation} settings={settingsMenu} />} simulationController={undefined} onRefresh={async () => undefined} />))
	const notice = () => within(rendered.container).queryByText('Ethereum mainnet is disabled')
	expect(notice()).toBeNull()
	connected = true
	refreshAccounts()
	await waitFor(() => expect(notice()).not.toBeNull())
	chainId = '0xaa36a7'
	refreshChain()
	await waitFor(() => expect(notice()).toBeNull())
	chainId = '0x01'
	refreshChain()
	await waitFor(() => expect(notice()).not.toBeNull())
	connected = false
	refreshAccounts()
	await waitFor(() => expect(notice()).toBeNull())
})

test('simulation has no mainnet notice and settings offer only Sepolia and simulation', async () => {
	const backend = createFakeBackend({ accountAddress: zeroAddress, profile: createFakeSimulationProfile() })
	backend.getChainId = async () => '0x1'
	installActiveEnvironmentForTesting(backend)
	const rendered = trackRendered(await renderIntoDocument(<AppHeaderShell renderOverview={({ navigation, settingsMenu }) => <HeaderToolbar brand='App' controls={<MainnetDisabledNotice />} navigation={navigation} settings={settingsMenu} />} simulationController={undefined} onRefresh={async () => undefined} />))
	expect(rendered.container.textContent).not.toContain('mainnet is disabled')
	fireEvent.click(within(rendered.container).getByRole('button', { name: 'Settings' }))
	expect(
		within(within(rendered.container).getByLabelText('RPC network'))
			.getAllByRole('option')
			.map(option => option.textContent),
	).toEqual(['Sepolia', 'Browser simulation'])
})
