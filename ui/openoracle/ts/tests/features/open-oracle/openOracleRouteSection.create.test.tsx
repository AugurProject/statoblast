/// <reference types="bun-types" />
import { createDeferred } from '@zoltar/ui-core-shared/tests/testUtils/deferred.js'
import { signal } from '@preact/signals'
import { fireEvent, within, waitFor } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { expectTransactionButtonDisabled, expectTransactionButtonEnabled } from '@zoltar/ui-core-shared/tests/testUtils/transactionActionButton.js'
import type { OpenOracleActionResult } from '@zoltar/ui-statoblast-shared/types/contracts.js'
import { ChainBlockNumberContext } from '@zoltar/ui-core-shared/wallet/chainTimestamp.js'
import * as openOracleCopy from '@zoltar/ui-statoblast-shared/copy/openOracle.js'
import { OpenOracleSection } from '../../../features/open-oracle/components/OpenOracleSection.js'
import { getDefaultOpenOracleCreateFormState } from '@zoltar/ui-statoblast-shared/features/open-oracle/lib/formDefaults.js'
import type { OpenOracleCreateFormState } from '@zoltar/ui-statoblast-shared/types/app.js'
import { describe, expect, mock, test } from 'bun:test'
import { h, render } from 'preact'
import { useState } from 'preact/hooks'
import { act } from 'preact/test-utils'
import { createAccountState } from '@zoltar/ui-core-shared/tests/testUtils/accountFixtures.js'
import { createOpenOracleSectionProps, expectPoliteFieldError, getDescriptionTexts, installOpenOracleSectionTests, loadTestTokenMetadata, TEST_TOKEN_SYMBOLS, TOKEN_UNITS } from './openOracleSectionFixture.js'

const BASE_TOKEN_ADDRESS = '0x2000000000000000000000000000000000000000'
const SECOND_TOKEN_ADDRESS = '0x3000000000000000000000000000000000000000'
const WETH_ADDRESS = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2'
const FUNDED_CREATE_FORM = { ...getDefaultOpenOracleCreateFormState(), token1Address: BASE_TOKEN_ADDRESS, token2Address: SECOND_TOKEN_ADDRESS, exactToken1Report: '1', initialToken2Amount: '1' }

/** Lets the create form's token metadata reads resolve and render. */
async function flushTokenMetadata() {
	await act(async () => {
		await new Promise(resolve => setTimeout(resolve, 0))
	})
}

/** Token metadata reads that stay pending until `release`, so a test can see the form wait for them. */
function holdTokenMetadata() {
	const released = createDeferred<undefined>()
	const load: typeof loadTestTokenMetadata = async (address, label) => {
		await released.promise
		return await loadTestTokenMetadata(address, label)
	}
	return {
		load,
		release: async () => {
			released.resolve(undefined)
			await flushTokenMetadata()
		},
	}
}

function InteractiveOpenOracleCreateSection({ initialForm }: { initialForm: OpenOracleCreateFormState }) {
	const [form, setForm] = useState(initialForm)
	return (
		<OpenOracleSection
			{...createOpenOracleSectionProps({
				accountState: createAccountState({ ethBalanceAttoEth: 2_000n * TOKEN_UNITS }),
				onOpenOracleCreateFormChange: update => setForm(current => ({ ...current, ...update })),
				openOracleCreateForm: form,
			})}
		/>
	)
}

describe('OpenOracleSection create view', () => {
	const { renderSection, renderTracked } = installOpenOracleSectionTests()

	test('refreshes external token funding and approval changes on new blocks without form edits', async () => {
		const block = signal(1n)
		let balance = 0n
		let allowance = 0n
		const load = mock(async () => ({ balance, allowance }))
		const create = mock(() => undefined)
		const props = createOpenOracleSectionProps({
			accountState: createAccountState({ ethBalanceAttoEth: TOKEN_UNITS }),
			loadCreateFunding: load,
			onCreateOpenOracleGame: create,
			openOracleCreateForm: FUNDED_CREATE_FORM,
		})
		function Harness() {
			return (
				<ChainBlockNumberContext.Provider value={block.value}>
					<OpenOracleSection {...props} />
				</ChainBlockNumberContext.Provider>
			)
		}
		await renderTracked(<Harness />)
		await waitFor(() => expect(document.body.textContent).toContain('Insufficient token balance to fund the report.'))
		expectTransactionButtonDisabled(document.body, 'Create standalone OpenOracle report')
		balance = 10n ** 20n
		await act(() => {
			block.value = 2n
		})
		await waitFor(() => expect(document.body.textContent).toContain('Token approval required.'))
		allowance = 10n ** 20n
		await act(() => {
			block.value = 3n
		})
		await waitFor(() => expectTransactionButtonEnabled(document.body, 'Create standalone OpenOracle report'))
		allowance = 0n
		await act(() => {
			block.value = 4n
		})
		await waitFor(() => expectTransactionButtonDisabled(document.body, 'Create standalone OpenOracle report'))
		expect(create).not.toHaveBeenCalled()
	})

	test('coalesces blocks during a slow funding read and keeps useful data visible', async () => {
		const block = signal(1n)
		const first = createDeferred<{ balance: bigint; allowance: bigint }>()
		const next = createDeferred<{ balance: bigint; allowance: bigint }>()
		let reads = 0
		const load = mock(() => {
			reads++
			return reads <= 2 ? first.promise : next.promise
		})
		const props = createOpenOracleSectionProps({
			accountState: createAccountState({ ethBalanceAttoEth: TOKEN_UNITS }),
			loadCreateFunding: load,
			openOracleCreateForm: FUNDED_CREATE_FORM,
		})
		function Harness() {
			return (
				<ChainBlockNumberContext.Provider value={block.value}>
					<OpenOracleSection {...props} />
				</ChainBlockNumberContext.Provider>
			)
		}
		await renderTracked(<Harness />)
		await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
		await act(() => {
			block.value = 2n
		})
		await act(() => {
			block.value = 3n
		})
		expect(load).toHaveBeenCalledTimes(2)
		await act(() => {
			first.resolve({ balance: 0n, allowance: 0n })
		})
		await waitFor(() => expect(load).toHaveBeenCalledTimes(4))
		expect(document.body.textContent).toContain('Insufficient token balance to fund the report.')
		await act(() => {
			next.resolve({ balance: 10n ** 20n, allowance: 10n ** 20n })
		})
		await waitFor(() => expectTransactionButtonEnabled(document.body, 'Create standalone OpenOracle report'))
	})

	test('retries failed funding reads without submitting a transaction', async () => {
		let failed = true
		const load = mock(async () => {
			if (failed) throw new Error('Funding RPC unavailable')
			return { balance: 10n ** 20n, allowance: 10n ** 20n }
		})
		const create = mock(() => undefined)
		await renderSection({
			loadCreateFunding: load,
			onCreateOpenOracleGame: create,
			openOracleCreateForm: FUNDED_CREATE_FORM,
		})
		await waitFor(() => expect(document.body.textContent).toContain('Funding RPC unavailable'))
		expectTransactionButtonDisabled(document.body, 'Create standalone OpenOracle report')
		const firstReads = load.mock.calls.length
		failed = false
		await act(() => {
			fireEvent.click(within(document.body).getByRole('button', { name: 'Retry' }))
		})
		await waitFor(() => expect(document.body.textContent).not.toContain('Funding RPC unavailable'))
		expect(load.mock.calls.length).toBeGreaterThan(firstReads)
		expect(create).not.toHaveBeenCalled()
	})

	test('hides funding actions until a valid token pair and amounts are entered', async () => {
		await renderSection()
		expect(document.body.textContent).not.toContain('Approve Report funding')
	})

	test('keeps create-summary token addresses copyable and linked to Etherscan', async () => {
		const token1Address = BASE_TOKEN_ADDRESS
		const token2Address = SECOND_TOKEN_ADDRESS
		const rendered = await renderSection({ openOracleCreateForm: { ...getDefaultOpenOracleCreateFormState(), token1Address, token2Address } })
		const context = rendered.container.querySelector('.mobile-workflow-context')
		if (context === null) throw new Error('Expected the report summary')
		for (const address of [token1Address, token2Address]) {
			expect(within(context).getByRole('button', { name: `Copy address ${address}` })).not.toBeNull()
			expect(context.querySelector(`a[href="https://sepolia.etherscan.io/address/${address}"]`)).not.toBeNull()
		}
	})

	test('renders create-success handoff actions in create view', async () => {
		await renderSection({
			openOracleResult: {
				action: 'createReportInstance',
				hash: '0x1234000000000000000000000000000000000000000000000000000000000000',
			},
		})

		const documentQueries = within(document.body)
		expect(documentQueries.getByRole('heading', { name: 'Report created' })).not.toBeNull()
		expect(documentQueries.getByText(openOracleCopy.reportCreatedWithoutIdDetail)).not.toBeNull()
		expect(documentQueries.getByRole('button', { name: 'Return to browse' }).className).toBe('primary')
		expect(documentQueries.getByRole('button', { name: 'Create another' })).not.toBeNull()
		expect(documentQueries.queryByRole('heading', { name: 'Standalone report settings' })).toBeNull()
		expect(document.body.querySelector('.workflow-transaction-status')).toBeNull()
		expect(documentQueries.queryByRole('heading', { name: 'Latest Oracle Action' })).toBeNull()

		await act(() => {
			fireEvent.click(documentQueries.getByRole('button', { name: 'Create another' }))
		})
		expect(documentQueries.getByRole('heading', { name: 'Standalone report settings' })).not.toBeNull()
	})

	test('links a created report by the ID read from its receipt', async () => {
		const formChanges: Array<Record<string, unknown>> = []
		const viewChanges: string[] = []
		const loadedReportIds: Array<string | undefined> = []
		const createdResult: OpenOracleActionResult = {
			action: 'createReportInstance',
			hash: '0x1234000000000000000000000000000000000000000000000000000000000000',
			reportId: 12n,
		}
		await renderSection({
			onActiveViewChange: view => viewChanges.push(view),
			onLoadOracleReport: reportId => loadedReportIds.push(reportId),
			onOpenOracleFormChange: update => formChanges.push(update),
			openOracleResult: createdResult,
		})

		const documentQueries = within(document.body)
		expect(documentQueries.getByText('Report #12 is live. Open it to track disputes and settlement.')).not.toBeNull()
		const openReportButton = documentQueries.getByRole('button', { name: 'Open report #12' })
		expect(openReportButton.className).toBe('primary')
		expect(documentQueries.getByRole('button', { name: 'Return to browse' }).className).toBe('secondary')
		await act(async () => {
			fireEvent.click(openReportButton)
			await Promise.resolve()
		})
		expect(formChanges).toEqual([{ reportId: '12' }])
		expect(viewChanges).toEqual([])
		expect(loadedReportIds).toEqual(['12'])
		// Opening the report preserves its receipt feedback when history returns to create.
		expect(documentQueries.getByRole('heading', { name: 'Report created' })).not.toBeNull()
	})

	test('keeps standalone create disabled off Sepolia and explains recovery', async () => {
		await renderSection({
			accountState: createAccountState({ chainId: '0x1' }),
			openOracleCreateForm: {
				disputeDelay: '3600',
				escalationHalt: '0.5',
				exactToken1Report: '1',
				initialToken2Amount: '1',
				feePercentage: '0',
				multiplier: '2',
				protocolFee: '0',
				settlementTime: '7200',
				settlerRewardEthAmount: '0.1',
				token1Address: BASE_TOKEN_ADDRESS,
				token2Address: WETH_ADDRESS,
			},
		})

		expectTransactionButtonDisabled(document.body, 'Create standalone OpenOracle report')
		expect(document.body.textContent?.includes('Switch to Sepolia')).toBe(true)
	})

	test('keeps the standalone safety warning without redundant workflow guidance', async () => {
		await renderSection()

		const documentQueries = within(document.body)
		expect(documentQueries.getByText('Standalone only. To report a security pool price, use its REP price tab.')).not.toBeNull()
		expect(documentQueries.getByRole('textbox', { name: 'Base token address' })).not.toBeNull()
		expect(documentQueries.getByRole('textbox', { name: 'Quote token address' })).not.toBeNull()
		expect(document.body.textContent?.includes('Standalone operator workflow')).toBe(false)
		expect(document.body.textContent?.match(/use its REP price tab/gi) ?? []).toHaveLength(1)
	})

	test('associates unreadable token contract preflight with the affected address field', async () => {
		await renderSection({
			openOracleCreateFieldErrors: {
				token1Address: 'Base token address is not a readable ERC-20 contract.',
			},
			openOracleCreateForm: {
				...getDefaultOpenOracleCreateFormState(),
				disputeDelay: '0',
				exactToken1Report: '1',
				initialToken2Amount: '1',
				settlementTime: '1',
				token1Address: BASE_TOKEN_ADDRESS,
				token2Address: WETH_ADDRESS,
			},
		})

		const baseTokenAddressInput = within(document.body).getByLabelText('Base token address')
		expect(baseTokenAddressInput.getAttribute('aria-invalid')).toBe('true')
		expect(baseTokenAddressInput.getAttribute('aria-describedby')).toBe('open-oracle-token1-address-error')
		expectPoliteFieldError('Base token address is not a readable ERC-20 contract.')
		expectTransactionButtonDisabled(document.body, 'Create standalone OpenOracle report', 'Base token address is not a readable ERC-20 contract.')
	})

	test('explains the first invalid field before the default create form is touched', async () => {
		await renderSection({
			accountState: createAccountState({ ethBalanceAttoEth: 2_000n * TOKEN_UNITS }),
		})

		const baseTokenAddressInput = within(document.body).getByLabelText('Base token address')
		expect(baseTokenAddressInput.hasAttribute('aria-invalid')).toBe(false)
		expect(baseTokenAddressInput.hasAttribute('aria-describedby')).toBe(false)
		expectTransactionButtonDisabled(document.body, 'Create standalone OpenOracle report', 'Enter a valid base token address.')
		expect(document.body.textContent?.includes('Review the highlighted report fields.')).toBe(false)
	})

	test('explains untouched zero amounts after valid token addresses are entered', async () => {
		const metadata = holdTokenMetadata()
		await renderSection({
			loadCreateTokenMetadata: metadata.load,
			accountState: createAccountState({ ethBalanceAttoEth: 2_000n * TOKEN_UNITS }),
			openOracleCreateForm: {
				...getDefaultOpenOracleCreateFormState(),
				token1Address: BASE_TOKEN_ADDRESS,
				token2Address: WETH_ADDRESS,
			},
		})
		expectTransactionButtonDisabled(document.body, 'Create standalone OpenOracle report', openOracleCopy.readingTokenMetadata)
		await metadata.release()

		const baseTokenAmountInput = within(document.body).getByLabelText('Base token amount')
		expect(baseTokenAmountInput.hasAttribute('aria-invalid')).toBe(false)
		// Once the token is read, its symbol labels the amount.
		expect(getDescriptionTexts(baseTokenAmountInput)).toEqual(['REP'])
		expect(within(document.body).getByText('REP · 18 decimals')).not.toBeNull()
		expectTransactionButtonDisabled(document.body, 'Create standalone OpenOracle report')
		expect(document.body.textContent?.includes('Review the highlighted report fields.')).toBe(false)
	})

	test('disables create when the wallet lacks enough ETH for the attached value', async () => {
		await renderSection({
			accountState: createAccountState({ ethBalanceAttoEth: 1_000n * TOKEN_UNITS }),
			openOracleCreateForm: {
				...getDefaultOpenOracleCreateFormState(),
				exactToken1Report: '1',
				initialToken2Amount: '1',
				settlerRewardEthAmount: '1100',
				token1Address: BASE_TOKEN_ADDRESS,
				token2Address: WETH_ADDRESS,
			},
		})

		expectTransactionButtonDisabled(document.body, 'Create standalone OpenOracle report', 'Need 100\u00a0more\u00a0ETH in this wallet to create the selected standalone OpenOracle report.')
	})

	test('enables create for large token1 amounts that fit the loaded token decimals', async () => {
		const metadata = holdTokenMetadata()
		await renderSection({
			loadCreateTokenMetadata: metadata.load,
			accountState: createAccountState({ ethBalanceAttoEth: 2_000n * TOKEN_UNITS }),
			openOracleCreateForm: {
				...getDefaultOpenOracleCreateFormState(),
				disputeDelay: '10',
				exactToken1Report: '1000000000',
				initialToken2Amount: '1',
				feePercentage: '1',
				multiplier: '1',
				protocolFee: '1',
				settlementTime: '60',
				settlerRewardEthAmount: '1',
				token1Address: BASE_TOKEN_ADDRESS,
				token2Address: WETH_ADDRESS,
			},
		})
		// Create waits for the token reads so precision errors are known before submitting.
		expectTransactionButtonDisabled(document.body, 'Create standalone OpenOracle report', openOracleCopy.readingTokenMetadata)
		await metadata.release()

		await waitFor(() => expectTransactionButtonEnabled(document.body, 'Create standalone OpenOracle report'))
	})

	test('validates high-precision token1 amounts inline against the loaded token decimals', async () => {
		await renderSection({
			accountState: createAccountState({ ethBalanceAttoEth: 2_000n * TOKEN_UNITS }),
			openOracleCreateForm: {
				...getDefaultOpenOracleCreateFormState(),
				disputeDelay: '10',
				escalationHalt: '0.000000000000000000000000000000000001',
				exactToken1Report: '0.000000000000000000000000000000000001',
				initialToken2Amount: '1',
				feePercentage: '1',
				multiplier: '1',
				protocolFee: '1',
				settlementTime: '60',
				settlerRewardEthAmount: '1',
				token1Address: BASE_TOKEN_ADDRESS,
				token2Address: WETH_ADDRESS,
			},
		})
		await flushTokenMetadata()

		// An 18-decimal base token cannot represent 36 decimal places, so the amount is invalid before submitting.
		expectTransactionButtonDisabled(document.body, 'Create standalone OpenOracle report', 'Enter a valid base token amount.')
	})

	test('accepts high-precision token1 amounts once a high-decimal token is read', async () => {
		await renderSection({
			accountState: createAccountState({ ethBalanceAttoEth: 2_000n * TOKEN_UNITS }),
			loadCreateTokenMetadata: async (_address, label) => ({ decimals: label === 'Base' ? 36 : 18, status: 'success', symbol: TEST_TOKEN_SYMBOLS[label] }),
			openOracleCreateForm: {
				...getDefaultOpenOracleCreateFormState(),
				disputeDelay: '10',
				escalationHalt: '0.000000000000000000000000000000000001',
				exactToken1Report: '0.000000000000000000000000000000000001',
				initialToken2Amount: '1',
				feePercentage: '1',
				protocolFee: '1',
				settlementTime: '60',
				settlerRewardEthAmount: '1',
				token1Address: BASE_TOKEN_ADDRESS,
				token2Address: WETH_ADDRESS,
			},
		})
		await flushTokenMetadata()

		await waitFor(() => expectTransactionButtonEnabled(document.body, 'Create standalone OpenOracle report'))
	})

	test('uses valid timing defaults for every lifecycle parameter', async () => {
		const defaultForm = getDefaultOpenOracleCreateFormState()
		await renderSection({
			accountState: createAccountState({ ethBalanceAttoEth: 2_000n * TOKEN_UNITS }),
			openOracleCreateForm: {
				...defaultForm,
				escalationHalt: '25',
				exactToken1Report: '100',
				initialToken2Amount: '300',
				feePercentage: '2',
				protocolFee: '0.5',
				settlerRewardEthAmount: '1',
				token1Address: BASE_TOKEN_ADDRESS,
				token2Address: WETH_ADDRESS,
			},
		})
		await flushTokenMetadata()

		const documentQueries = within(document.body)
		await waitFor(() => expectTransactionButtonEnabled(document.body, 'Create standalone OpenOracle report'))
		expect(documentQueries.queryByRole('heading', { name: 'Transaction review' })).toBeNull()
		for (const label of ['Settlement delay (seconds)', 'Dispute delay (seconds)', 'Dispute fee (%)', 'Multiplier', 'Dispute limit', 'OpenOracle fee (%)']) {
			expect(documentQueries.getByLabelText(label)).not.toBeNull()
		}
		expect((documentQueries.getByLabelText('Settlement delay (seconds)') as HTMLInputElement).value).toBe(defaultForm.settlementTime)
		expect((documentQueries.getByLabelText('Dispute delay (seconds)') as HTMLInputElement).value).toBe(defaultForm.disputeDelay)
		expect((documentQueries.getByLabelText('Settler reward') as HTMLInputElement).value).toBe('1')
	})

	test('describes advanced create fields with user-facing units and input modes', async () => {
		await renderSection({
			accountState: createAccountState({ ethBalanceAttoEth: 2_000n * TOKEN_UNITS }),
		})

		const documentQueries = within(document.body)
		const exactToken1ReportInput = documentQueries.getByLabelText('Base token amount')
		const initialToken2AmountInput = documentQueries.getByLabelText('Quote token amount')
		const settlerRewardInput = documentQueries.getByLabelText('Settler reward')
		const multiplierInput = documentQueries.getByLabelText('Multiplier')
		const baseTokenAddressInput = documentQueries.getByLabelText('Base token address')
		const quoteTokenAddressInput = documentQueries.getByLabelText('Quote token address')
		const feePercentageInput = documentQueries.getByLabelText('Dispute fee (%)')
		const settlementTimeInput = documentQueries.getByLabelText('Settlement delay (seconds)')
		const escalationHaltInput = documentQueries.getByLabelText('Dispute limit')
		const disputeDelayInput = documentQueries.getByLabelText('Dispute delay (seconds)')
		const protocolFeeInput = documentQueries.getByLabelText('OpenOracle fee (%)')

		expect(getDescriptionTexts(exactToken1ReportInput)).toEqual([])
		expect(getDescriptionTexts(initialToken2AmountInput)).toEqual([])
		// The ETH sent is derived from the settler reward, so it is shown read-only instead of asked for twice.
		expect(document.body.querySelector('input[aria-label="ETH value to send"]')).toBeNull()
		// The help text already names ETH, so the hidden unit badge is not read a second time.
		expect(getDescriptionTexts(settlerRewardInput)).toEqual([openOracleCopy.settlerRewardHelpText])
		expect(getDescriptionTexts(multiplierInput)).toEqual([openOracleCopy.escalationMultiplierHelpText, '×'])
		expect((multiplierInput as HTMLInputElement).value).toBe('1')
		expect(multiplierInput.getAttribute('inputmode')).toBe('decimal')
		expect(baseTokenAddressInput.hasAttribute('aria-describedby')).toBe(false)
		expect(quoteTokenAddressInput.hasAttribute('aria-describedby')).toBe(false)
		expect(feePercentageInput.hasAttribute('aria-describedby')).toBe(false)
		// Seconds inputs explain the typed duration in human units.
		expect(getDescriptionTexts(settlementTimeInput)).toEqual(['86400 seconds = 1d'])
		expect(getDescriptionTexts(escalationHaltInput)).toEqual([openOracleCopy.disputeEscalationStopAmountHelpText])
		expect(getDescriptionTexts(disputeDelayInput)).toEqual(['3600 seconds = 1h'])
		expect(protocolFeeInput.hasAttribute('aria-describedby')).toBe(false)
		expect(exactToken1ReportInput.getAttribute('inputmode')).toBe('decimal')
		expect(initialToken2AmountInput.getAttribute('inputmode')).toBe('decimal')
		expect(settlerRewardInput.getAttribute('inputmode')).toBe('decimal')
		expect(feePercentageInput.getAttribute('inputmode')).toBe('decimal')
		expect(settlementTimeInput.getAttribute('inputmode')).toBe('numeric')
		expect(escalationHaltInput.getAttribute('inputmode')).toBe('decimal')
		expect(disputeDelayInput.getAttribute('inputmode')).toBe('numeric')
		expect(protocolFeeInput.getAttribute('inputmode')).toBe('decimal')
		expect(document.getElementById('open-oracle-token1-address-error')).toBeNull()
		expect(document.getElementById('open-oracle-token2-address-error')).toBeNull()
		await act(() => {
			baseTokenAddressInput.dispatchEvent(new Event('blur'))
			quoteTokenAddressInput.dispatchEvent(new Event('blur'))
		})
		expect(baseTokenAddressInput.getAttribute('aria-invalid')).toBe('true')
		expect(quoteTokenAddressInput.getAttribute('aria-invalid')).toBe('true')
		expect(baseTokenAddressInput.getAttribute('aria-describedby')).toBe('open-oracle-token1-address-error')
		expect(quoteTokenAddressInput.getAttribute('aria-describedby')).toBe('open-oracle-token2-address-error')
		expectPoliteFieldError('Enter a valid base token address.')
		expectPoliteFieldError('Enter a valid quote token address.')
		expect(document.body.textContent?.split('Enter a valid base token address.')).toHaveLength(2)
		expect(document.body.textContent?.split('Enter a valid quote token address.')).toHaveLength(2)
		expect(documentQueries.getByRole('button', { name: 'Create standalone OpenOracle report' }).getAttribute('aria-describedby')).toBe('open-oracle-token1-address-error')
		expect(documentQueries.getByText(openOracleCopy.settlerRewardHelpText)).not.toBeNull()
		expect(documentQueries.queryByText('Fee charged during dispute economics, entered as a percentage.')).toBeNull()
		expect(documentQueries.queryByText('Delay in seconds after the initial report before settlement can begin.')).toBeNull()
		expect(documentQueries.getByText('Disputes can continue past this limit. The multiplier stops applying, and each dispute adds only the smallest unit of the base token to the bond.')).not.toBeNull()
		expect(documentQueries.getByText('Parameter details')).not.toBeNull()
		expect(documentQueries.queryByText('Delay in seconds after the initial report before disputes can begin.')).toBeNull()
		expect(documentQueries.queryByText('OpenOracle fee charged during disputes, entered as a percentage.')).toBeNull()
	})

	test('associates progressive amount, timing, and cross-field create errors with their inputs', async () => {
		await renderTracked(
			<InteractiveOpenOracleCreateSection
				initialForm={{
					...getDefaultOpenOracleCreateFormState(),
					exactToken1Report: '1',
					initialToken2Amount: '1',
					settlementTime: '20',
					disputeDelay: '10',
					token1Address: BASE_TOKEN_ADDRESS,
					token2Address: WETH_ADDRESS,
				}}
			/>,
		)
		await flushTokenMetadata()
		const documentQueries = within(document.body)
		const baseTokenAmountInput = documentQueries.getByLabelText('Base token amount')
		const settlementTimeInput = documentQueries.getByLabelText('Settlement delay (seconds)')
		const feePercentageInput = documentQueries.getByLabelText('Dispute fee (%)')
		const protocolFeeInput = documentQueries.getByLabelText('OpenOracle fee (%)')

		await act(() => {
			fireEvent.input(baseTokenAmountInput, { target: { value: '.' } })
		})
		expect(baseTokenAmountInput.hasAttribute('aria-invalid')).toBe(false)
		expect(document.getElementById('open-oracle-exact-token1-report-error')).toBeNull()
		expectTransactionButtonDisabled(document.body, 'Create standalone OpenOracle report', 'Enter a valid base token amount.')
		await act(() => {
			baseTokenAmountInput.dispatchEvent(new Event('blur'))
		})
		expect(baseTokenAmountInput.getAttribute('aria-invalid')).toBe('true')
		expect(baseTokenAmountInput.getAttribute('aria-describedby')?.split(' ')[0]).toBe('open-oracle-exact-token1-report-error')
		expect(getDescriptionTexts(baseTokenAmountInput)).toEqual(['Enter a valid base token amount.', 'REP'])
		expectPoliteFieldError('Enter a valid base token amount.')
		await act(() => {
			fireEvent.input(baseTokenAmountInput, { target: { value: '..' } })
		})
		// Editing hides the error again so the live region stays quiet while typing.
		expect(baseTokenAmountInput.hasAttribute('aria-invalid')).toBe(false)
		expect(document.getElementById('open-oracle-exact-token1-report-error')).toBeNull()
		await act(() => {
			baseTokenAmountInput.dispatchEvent(new Event('blur'))
		})
		expectPoliteFieldError('Enter a valid base token amount.')

		await act(() => {
			fireEvent.input(baseTokenAmountInput, { target: { value: '1' } })
			fireEvent.input(settlementTimeInput, { target: { value: '9' } })
			settlementTimeInput.dispatchEvent(new Event('blur'))
		})
		expect(baseTokenAmountInput.hasAttribute('aria-invalid')).toBe(false)
		expect(getDescriptionTexts(baseTokenAmountInput)).toEqual(['REP'])
		expect(settlementTimeInput.getAttribute('aria-invalid')).toBe('true')
		expect(settlementTimeInput.getAttribute('aria-describedby')?.split(' ')[0]).toBe('open-oracle-settlement-time-error')
		expectPoliteFieldError('Settlement delay must be greater than dispute delay.')

		await act(() => {
			fireEvent.input(settlementTimeInput, { target: { value: '20' } })
			fireEvent.input(feePercentageInput, { target: { value: '60' } })
			fireEvent.input(protocolFeeInput, { target: { value: '50.00001' } })
			protocolFeeInput.dispatchEvent(new Event('blur'))
		})
		expect(settlementTimeInput.hasAttribute('aria-invalid')).toBe(false)
		expect(protocolFeeInput.getAttribute('aria-invalid')).toBe('true')
		expect(protocolFeeInput.getAttribute('aria-describedby')).toBe('open-oracle-protocol-fee-error')
		expectPoliteFieldError('Dispute fee plus OpenOracle fee must not exceed 100%.')
		expect(documentQueries.getByRole('button', { name: 'Create standalone OpenOracle report' }).getAttribute('aria-describedby')).toBe('open-oracle-protocol-fee-error')
	})

	test('clears address touch state when successful creation resets the form', async () => {
		const renderedComponent = await renderSection()
		const documentQueries = within(document.body)
		const baseTokenAddressInput = documentQueries.getByLabelText('Base token address')
		const quoteTokenAddressInput = documentQueries.getByLabelText('Quote token address')

		await act(() => {
			baseTokenAddressInput.dispatchEvent(new Event('blur'))
			quoteTokenAddressInput.dispatchEvent(new Event('blur'))
		})
		expect(documentQueries.getByText('Enter a valid base token address.')).not.toBeNull()
		expect(documentQueries.getByText('Enter a valid quote token address.')).not.toBeNull()

		await act(() => {
			render(
				h(
					OpenOracleSection,
					createOpenOracleSectionProps({
						loadBrowseReports: async () => ({ nextReportId: 0n, pageIndex: 0, pageSize: 25, reportCount: 0n, reports: [] }),
						openOracleResult: {
							action: 'createReportInstance',
							hash: '0x1234000000000000000000000000000000000000000000000000000000000000',
						},
					}),
				),
				renderedComponent.container,
			)
		})

		expect(document.querySelector('input[aria-label="Base token address"]')).toBeNull()
		await act(() => {
			fireEvent.click(documentQueries.getByRole('button', { name: 'Create another' }))
		})
		const resetBaseTokenAddressInput = documentQueries.getByLabelText('Base token address')
		const resetQuoteTokenAddressInput = documentQueries.getByLabelText('Quote token address')
		expect(resetBaseTokenAddressInput.hasAttribute('aria-invalid')).toBe(false)
		expect(resetQuoteTokenAddressInput.hasAttribute('aria-invalid')).toBe(false)
		expect(resetBaseTokenAddressInput.hasAttribute('aria-describedby')).toBe(false)
		expect(resetQuoteTokenAddressInput.hasAttribute('aria-describedby')).toBe(false)
		expect(document.getElementById('open-oracle-token1-address-error')).toBeNull()
		expect(document.getElementById('open-oracle-token2-address-error')).toBeNull()
		expect(document.body.querySelectorAll('.field-error')).toHaveLength(0)
	})
})
