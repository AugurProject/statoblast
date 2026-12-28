import { expect, test } from 'bun:test'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { decodeFunctionData, getAddress, parseUnits, zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { renderIntoDocument } from '@zoltar/ui-core-shared/tests/testUtils/renderIntoDocument.js'
import { installDomTestLifecycle } from '@zoltar/ui-core-shared/tests/testUtils/domTestLifecycle.js'
import { waitFor } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { resetActiveEnvironmentForTesting } from '@zoltar/ui-core-shared/lib/activeEnvironment.js'
import { SecurityPoolTakeover } from '@zoltar/ui-statoblast-shared/features/security-pools/components/SecurityPoolTakeover.js'
import { statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact } from '@zoltar/ui-statoblast-shared/contractArtifact.js'
import { changedSinceReview } from '@zoltar/ui-statoblast-shared/copy/app.js'
import type { SecurityPoolAccountSnapshot, SecurityPoolTransaction } from '@zoltar/ui-statoblast-shared/protocol/securityPool.js'
import { capitalSnapshot, index, capital, unit } from './capitalFixture.js'
import { capitalClient } from './capitalClient.js'

const lifecycle = installDomTestLifecycle({ afterTest: resetActiveEnvironmentForTesting })
const idleActions = { ownerReason: undefined, scope: [], busy: undefined, runSecurityPoolAction: async () => undefined }

/** Installs a capital reader whose position 2 is a liquidating 15 REP / 10 ETH account at accepted price epoch 4. */
function installTakeoverReader(snapshot: SecurityPoolAccountSnapshot, batch = 0n) {
	const reader = capitalClient(snapshot)
	reader.setRead('accountOf', { owner: getAddress('0x0000000000000000000000000000000000000099'), batch, rep: 15n * unit, commitment: 10n * unit, maxHealthyPrice: unit, releasedRep: 0n, feesRawCollateral: 0n, targetCommitment: 0n }, index)
	reader.setRead('liquidationStarted', 1n, capital)
	reader.setRead('acceptedPriceEpoch', 4n, capital)
	reader.install()
	return reader
}

async function renderTakeover(snapshot: SecurityPoolAccountSnapshot, actions: Parameters<typeof SecurityPoolTakeover>[0]['actions']) {
	const view = await renderIntoDocument(<SecurityPoolTakeover model={{ snapshot }} actions={actions} />)
	lifecycle.trackRendered(view)
	return view
}

async function fill(field: HTMLInputElement | undefined, value: string) {
	if (field === undefined) throw new Error('Missing takeover field')
	await act(() => {
		field.value = value
		field.dispatchEvent(new Event('input', { bubbles: true }))
	})
}

function action(view: { container: HTMLElement }, label: string) {
	return [...view.container.querySelectorAll('button')].find(button => button.textContent === label)
}

async function openTypedPosition(view: { container: HTMLElement }) {
	const button = action(view, 'Open position')
	if (button === undefined || button.disabled) throw new Error('Cannot open the typed position')
	await act(() => button.click())
}

test('the liquidation timeline and position comparison reflect the selected takeover', async () => {
	const base = capitalSnapshot({ timestamp: 10_000n, liquidationDuration: 7_200n, demandRawCollateral: 20n * unit })
	const snapshot = { ...base, ownerAccount: { ...base.ownerAccount, freeAttoRep: 2n * unit } }
	const reader = installTakeoverReader(snapshot)
	// The original trigger was higher. The health meter uses the current pair of prices.
	reader.setRead('liquidationTerms', [3n * unit, snapshot.conservativePrice, 0n, 900n, 0n, zeroAddress, 0n, 0n], index)
	reader.setRead('liquidationStarted', 9_500n, capital)
	const view = await renderIntoDocument(<SecurityPoolTakeover positionId={2n} model={{ snapshot }} wallet={snapshot.owner} actions={idleActions} />)
	lifecycle.trackRendered(view)
	await waitFor(() => expect(view.container.querySelector('.statoblast-liquidation-reward')?.textContent).toContain('Takeover reward'))
	const selected = () => [...view.container.querySelectorAll('tbody tr')].find(row => row.textContent?.includes('Position #2'))
	await waitFor(() => expect(selected()?.textContent).toContain('Liquidation below 100%'))
	const timeline = view.container.querySelector('.statoblast-liquidation-reward')
	expect(Array.from(timeline?.querySelectorAll('time') ?? [], time => time.dateTime)).toEqual(['1970-01-01T02:38:20.000Z', '1970-01-01T02:46:40.000Z', '1970-01-01T04:31:40.000Z'])
	expect(timeline?.querySelector('progress')?.value).toBe(0.125)
	expect(timeline?.textContent).toContain('twice the current REP shortfall')
	const commitment = [...view.container.querySelectorAll('label')].find(label => label.textContent?.startsWith('Commitment to take over'))?.control
	await fill(commitment instanceof HTMLInputElement ? commitment : undefined, '1')
	const comparison = view.container.querySelector('.statoblast-liquidation-comparison')
	expect(comparison?.textContent).toContain('REP needed for 120% health')
	expect(comparison?.textContent).toContain('25.20 REP')
	expect(comparison?.textContent).toContain('27.72 REP')
	expect(comparison?.textContent).toContain('30.00 REP →')
	expect(comparison?.textContent).toContain('Health')
	expect(comparison?.textContent).toContain('142.85%')
	expect(view.container.textContent).toContain('There is too little free capacity to restore this position without a takeover.')
	const suggested = [...view.container.querySelectorAll('button')].find(button => button.textContent === 'Use suggested REP limit')
	if (suggested === undefined) throw new Error('Missing suggested REP limit')
	await act(() => suggested.click())
	const limit = [...view.container.querySelectorAll('label')].find(label => label.textContent?.startsWith('Most pledged REP'))?.control
	expect(limit instanceof HTMLInputElement ? limit.value : undefined).toBe('47')
})

test('keeps a saved target readable while the pool is loading and makes no reads from saved addresses', async () => {
	const snapshot = capitalSnapshot({ totalCommitmentRawCollateral: 20n * unit, demandRawCollateral: 10n * unit })
	// A queued reduction lets anyone remove this position's unbacked commitment.
	const reader = installTakeoverReader(snapshot, 3n)
	const live = await renderIntoDocument(<SecurityPoolTakeover model={{ snapshot }} wallet={snapshot.owner} actions={idleActions} />)
	lifecycle.trackRendered(live)
	const positions = () => live.container.querySelector('table')
	expect(positions()?.textContent).toContain('Position #1')
	expect(positions()?.textContent).toContain('140%')
	await fill(live.container.querySelector('input') ?? undefined, '2')
	expect(reader.reads).toHaveLength(0)
	const openPosition = [...live.container.querySelectorAll('button')].find(button => button.textContent === 'Open position')
	if (openPosition === undefined) throw new Error('Missing position lookup button')
	await act(() => openPosition.click())
	await waitFor(() => expect(positions()?.textContent).toContain('15.00 REP'))
	expect(positions()?.textContent).toContain('Position #2')
	expect(positions()?.textContent).toContain('50%')
	const liveRemoval = [...live.container.querySelectorAll('button')].find(button => button.textContent === 'Remove unbacked commitment')
	expect(liveRemoval?.disabled).toBe(false)
	const requests = reader.reads.length
	await fill(live.container.querySelector('input') ?? undefined, '3')
	expect(liveRemoval?.disabled).toBe(true)
	expect(live.container.textContent).toContain('Open the entered position before continuing.')
	expect(reader.reads).toHaveLength(requests)
	const newerPool = { ...snapshot, blockHash: '0x1111111111111111111111111111111111111111111111111111111111111111' as const, conservativePrice: 4n * unit }
	const saved = await renderIntoDocument(<SecurityPoolTakeover positionId={2n} model={{ snapshot: undefined, presentationSnapshot: newerPool }} actions={idleActions} />)
	lifecycle.trackRendered(saved)
	await waitFor(() => expect(saved.container.querySelector('table')?.textContent).toContain('15.00 REP'))
	expect(saved.container.querySelector('table')?.textContent).toContain('50%')
	expect(saved.container.querySelector('.freshness-indicator')?.textContent).toContain('Updated')
	const transactionButtons = [...saved.container.querySelectorAll('button')].filter(button => /^(Remove unbacked commitment|Take over position)$/.test(button.textContent ?? ''))
	expect(transactionButtons).toHaveLength(2)
	expect(transactionButtons.every(button => button.disabled)).toBe(true)
	expect(reader.reads).toHaveLength(requests)
})

test.each([true, false])('manual takeover requires consent bounds even after price expiry (fresh=%s)', async priceValid => {
	const snapshot = capitalSnapshot({ totalCommitmentRawCollateral: 20n * unit, demandRawCollateral: 20n * unit, priceValid, ...(priceValid ? {} : { priceValidUntil: 1n }) })
	snapshot.ownerPrincipalAttoRep = 40n * unit
	snapshot.positions = snapshot.positions.map(position => ({ ...position, rep: 40n * unit }))
	const reader = installTakeoverReader(snapshot)
	reader.setRead('liquidationTerms', [snapshot.liquidationPrice, snapshot.conservativePrice, 0n, 900n, 0n, zeroAddress, 0n, 0n], index)
	const requests: SecurityPoolTransaction[] = []
	const actions = {
		ownerReason: undefined,
		scope: [],
		busy: undefined,
		runSecurityPoolAction: async (_action: string, _label: string, build: () => SecurityPoolTransaction | Promise<SecurityPoolTransaction>) => {
			requests.push(await build())
		},
	}
	const view = await renderTakeover(snapshot, actions)
	const button = action(view, 'Take over position')
	if (button === undefined) throw new Error('Missing takeover button')
	expect(button.disabled).toBe(true)
	const fields = Array.from(view.container.querySelectorAll('input'))
	for (const [offset, value] of ['2', '10', '20', '200', '100'].entries()) await fill(fields[offset], value)
	await openTypedPosition(view)
	await waitFor(() => expect(button.disabled).toBe(false))
	await act(() => {
		button.click()
	})
	const request = requests[0]
	if (request === undefined) throw new Error('Missing takeover transaction')
	const decoded = decodeFunctionData({ abi: capitalArtifact.abi, data: request.data })
	expect(decoded.functionName).toBe('takeOverWithBounds')
	if (decoded.functionName !== 'takeOverWithBounds') throw new Error('Wrong takeover entry point')
	expect(decoded.args).toEqual([2n, 10n * unit, (1485n * unit) / 1000n, 20n * unit, { maximumOwnerPrincipal: 200n * unit, maximumOwnerCommitment: 100n * unit, expectedTargetHealthFactorBps: snapshot.ownerAccount.targetHealthFactorBps, expectedAcceptedPriceEpoch: 4n, expectedSourceBatch: 0n }])
	await request.validateBeforeSubmit?.()
	const rows = request.readReviewRows?.()
	expect(rows).toContainEqual({ label: 'Takeover reward', value: '0 REP → at least 1.485 REP if taken over' })
	expect(rows).toContainEqual({ label: 'Additional commitment', value: '0 WETH → up to 10 WETH' })
	reader.setRead('liquidationTerms', [snapshot.liquidationPrice, snapshot.conservativePrice, 0n, 1800n, 0n, zeroAddress, 0n, 0n], index)
	await request.validateBeforeSubmit?.()
	expect(request.readReviewRows?.()).toEqual(rows)
	reader.setRead('isPriceValid', false, capital)
	await request.validateBeforeSubmit?.()
	reader.setRead('isPriceValid', true, capital)
	reader.setRead('acceptedPriceEpoch', 5n, capital)
	await expect(request.validateBeforeSubmit?.()).rejects.toThrow(changedSinceReview)
	const refreshedData = await request.refreshReviewData?.()
	expect(refreshedData).toBeDefined()
	if (refreshedData === undefined) throw new Error('Expected a fresh takeover review')
	const refreshed = decodeFunctionData({ abi: capitalArtifact.abi, data: refreshedData })
	if (refreshed.functionName !== 'takeOverWithBounds') throw new Error('Wrong takeover entry point')
	expect(refreshed.args[4].expectedAcceptedPriceEpoch).toBe(5n)
	await request.validateBeforeSubmit?.()
	// A full free repair is a different action, even when the source batch is unchanged.
	reader.setRead('demandRawCollateral', 10n * unit, capital)
	reader.setRead('liquidationTerms', [snapshot.liquidationPrice, snapshot.conservativePrice, 2n * unit, 1800n, 0n, zeroAddress, 0n, 0n], index)
	await expect(request.validateBeforeSubmit?.()).rejects.toThrow(changedSinceReview)
	reader.setRead('liquidationTerms', [snapshot.liquidationPrice, snapshot.conservativePrice, 3n * unit, 1800n, 0n, zeroAddress, 0n, 0n], index)
	await expect(request.validateBeforeSubmit?.()).rejects.toThrow(changedSinceReview)
	await expect(request.refreshReviewData?.()).rejects.toThrow(changedSinceReview)
	reader.setRead('liquidationStarted', 0n, capital)
	reader.setRead('liquidationTerms', [0n, 0n, 0n, 0n, 0n, zeroAddress, 0n, 0n], index)
	await expect(request.refreshReviewData?.()).rejects.toThrow(changedSinceReview)
	await fill(fields[0], '3')
	await openTypedPosition(view)
	await waitFor(() => expect(view.container.textContent).toContain('Choose another owner’s position in liquidation.'))
	expect(button.disabled).toBe(true)
})

test('single and batch takeovers reject amounts above the source commitment, including on refresh', async () => {
	const snapshot = capitalSnapshot({ totalCommitmentRawCollateral: 20n * unit, demandRawCollateral: 20n * unit })
	snapshot.positions = snapshot.positions.map(position => ({ ...position, rep: 40n * unit }))
	const reader = installTakeoverReader(snapshot)
	reader.setRead('liquidationTerms', [snapshot.liquidationPrice, snapshot.conservativePrice, 0n, 900n, 0n, zeroAddress, 0n, 0n], index)
	const requests: SecurityPoolTransaction[] = []
	const view = await renderTakeover(snapshot, {
		...idleActions,
		runSecurityPoolAction: async (_action, _label, build) => {
			requests.push(await build())
		},
	})
	const fields = [...view.container.querySelectorAll('input')]
	for (const [offset, value] of ['2', '10', '20', '200', '100', '0.1'].entries()) await fill(fields[offset], value)
	await openTypedPosition(view)
	await waitFor(() => expect(action(view, 'Add to batch')?.disabled).toBe(false))
	await fill(fields[1], '10.000000000000000001')
	expect(action(view, 'Take over position')?.disabled).toBe(true)
	expect(action(view, 'Add to batch')?.disabled).not.toBe(false)
	expect(view.container.textContent).toContain('exceeds the position’s current commitment')
	await fill(fields[1], '10')
	expect(action(view, 'Add to batch')?.disabled).toBe(false)
	await act(() => action(view, 'Take over position')?.click())
	const request = requests[0]
	if (!request) throw new Error('Missing takeover request')
	await request.validateBeforeSubmit?.()
	reader.setRead('accountOf', { owner: getAddress('0x0000000000000000000000000000000000000099'), batch: 0n, rep: 15n * unit, commitment: 10n * unit - 1n, maxHealthyPrice: unit, releasedRep: 0n, feesRawCollateral: 0n, targetCommitment: 0n }, index)
	await expect(request.refreshReviewData?.()).rejects.toThrow(changedSinceReview)
})

test('a bidder can review a lower positive reward limit as the checkpointed allowance grows', async () => {
	const snapshot = capitalSnapshot({ demandRawCollateral: 20n * unit })
	snapshot.positions = snapshot.positions.map(position => ({ ...position, rep: 40n * unit }))
	const reader = installTakeoverReader(snapshot)
	reader.setRead('demandRawCollateral', 18n * unit)
	reader.setRead('liquidationTerms', [2n * unit, 2n * unit, 2n * unit, 7200n, 0n, zeroAddress, 0n, 0n])
	const requests: SecurityPoolTransaction[] = []
	const view = await renderTakeover(snapshot, {
		...idleActions,
		runSecurityPoolAction: async (_action, _label, build) => {
			requests.push(await build())
		},
	})
	const button = action(view, 'Take over position')
	if (button === undefined) throw new Error('Missing takeover button')
	const fields = Array.from(view.container.querySelectorAll('input'))
	for (const [offset, value] of ['2', '10', '20', '200', '100', '4'].entries()) await fill(fields[offset], value)
	await openTypedPosition(view)
	await waitFor(() => expect(view.container.textContent).toContain('above the quoted reward'))
	expect(button.disabled).toBe(true)
	await fill(fields[5], '3')
	await waitFor(() => expect(button.disabled).toBe(false))
	await act(() => button.click())
	const request = requests[0]
	if (request === undefined) throw new Error('Missing takeover transaction')
	const decoded = decodeFunctionData({ abi: capitalArtifact.abi, data: request.data })
	if (decoded.functionName !== 'takeOverWithBounds') throw new Error('Wrong takeover entry point')
	expect(decoded.args[2]).toBe(3n * unit)
	reader.setRead('demandRawCollateral', 18n * unit - 1n)
	reader.setRead('liquidationTerms', [2n * unit, 2n * unit, 2n * unit + 1n, 7200n, 0n, zeroAddress, 0n, 0n])
	await request.validateBeforeSubmit?.()
	expect(request.readReviewRows?.()).toContainEqual({ label: 'Takeover reward', value: '0 REP → at least 3 REP if taken over' })
	reader.setRead('liquidationTerms', [2n * unit, 2n * unit, (25n * unit) / 10n, 7200n, 0n, zeroAddress, 0n, 0n])
	reader.setRead('demandRawCollateral', (175n * unit) / 10n)
	await expect(request.validateBeforeSubmit?.()).rejects.toThrow(changedSinceReview)
})

test('a partial takeover keeps the queued batch even when a full repair would clear it', async () => {
	const snapshot = capitalSnapshot({ totalCommitmentRawCollateral: 20n * unit, demandRawCollateral: 18n * unit })
	snapshot.positions = snapshot.positions.map(position => ({ ...position, rep: 40n * unit, batch: 3n }))
	const reader = installTakeoverReader(snapshot)
	reader.setRead('accountOf', { owner: getAddress('0x0000000000000000000000000000000000000099'), batch: 3n, rep: 15n * unit, commitment: 10n * unit, maxHealthyPrice: unit, releasedRep: 0n, feesRawCollateral: 0n, targetCommitment: 8n * unit }, index)
	reader.setRead('liquidationTerms', [snapshot.liquidationPrice, snapshot.conservativePrice, 2n * unit, 3600n, 0n, zeroAddress, 0n, 0n], index)
	const requests: SecurityPoolTransaction[] = []
	const view = await renderTakeover(snapshot, {
		...idleActions,
		runSecurityPoolAction: async (_action, _label, build) => {
			requests.push(await build())
		},
	})
	const button = action(view, 'Take over position')
	if (button === undefined) throw new Error('Missing takeover button')
	const fields = Array.from(view.container.querySelectorAll('input'))
	for (const [offset, value] of ['2', '1', '20', '200', '100'].entries()) await fill(fields[offset], value)
	await openTypedPosition(view)
	await waitFor(() => expect(button.disabled).toBe(false))
	await act(() => button.click())
	const request = requests[0]
	if (request === undefined) throw new Error('Missing takeover transaction')
	const decoded = decodeFunctionData({ abi: capitalArtifact.abi, data: request.data })
	if (decoded.functionName !== 'takeOverWithBounds') throw new Error('Wrong takeover entry point')
	expect(decoded.args[4].expectedSourceBatch).toBe(3n)
	await request.validateBeforeSubmit?.()
	expect(await request.refreshReviewData?.()).toBe(request.data)
	// At a lower elapsed time the same request would be a full repair, in a different batch.
	reader.setRead('liquidationTerms', [snapshot.liquidationPrice, snapshot.conservativePrice, 2n * unit, 0n, 0n, zeroAddress, 0n, 0n], index)
	await expect(request.validateBeforeSubmit?.()).rejects.toThrow(changedSinceReview)
	await expect(request.refreshReviewData?.()).rejects.toThrow(changedSinceReview)
	await fill(fields[1], '10')
	await waitFor(() => expect(view.container.textContent).toContain('Different queue rounds'))
	expect(button.disabled).toBe(true)
})

test.each([
	{ change: 'appears', reviewedDemand: 20n * unit, reviewedBatch: 3n, currentDemand: 18n * unit, currentBatch: 0n },
	{ change: 'disappears', reviewedDemand: 18n * unit, reviewedBatch: 0n, currentDemand: 20n * unit, currentBatch: 3n },
])('a takeover signs the reduction batch left by the current removal when spare capacity $change after review', async ({ reviewedDemand, reviewedBatch, currentDemand, currentBatch }) => {
	// Removing 2 unbacked commitment fulfils the pending reduction to 8 without restoring health.
	const snapshot = capitalSnapshot({ totalCommitmentRawCollateral: 20n * unit, demandRawCollateral: reviewedDemand })
	snapshot.ownerPrincipalAttoRep = 40n * unit
	snapshot.positions = snapshot.positions.map(position => ({ ...position, rep: 40n * unit }))
	const reader = installTakeoverReader(snapshot)
	reader.setRead('accountOf', { owner: getAddress('0x0000000000000000000000000000000000000099'), batch: 3n, rep: 15n * unit, commitment: 10n * unit, maxHealthyPrice: unit, releasedRep: 0n, feesRawCollateral: 0n, targetCommitment: 8n * unit }, index)
	// Earlier fills already earned the vested reward, so only the reduction batch changes.
	reader.setRead('liquidationTerms', [snapshot.liquidationPrice, snapshot.conservativePrice, 5n * unit, 0n, 5n * unit, zeroAddress, 0n, 0n], index)
	const requests: SecurityPoolTransaction[] = []
	const view = await renderTakeover(snapshot, {
		...idleActions,
		runSecurityPoolAction: async (_action, _label, build) => {
			requests.push(await build())
		},
	})
	const button = action(view, 'Take over position')
	if (button === undefined) throw new Error('Missing takeover button')
	const fields = Array.from(view.container.querySelectorAll('input'))
	for (const [offset, value] of ['2', '10', '20', '200', '100'].entries()) await fill(fields[offset], value)
	await openTypedPosition(view)
	await waitFor(() => expect(button.disabled).toBe(false))
	await act(() => button.click())
	const request = requests[0]
	if (request === undefined) throw new Error('Missing takeover transaction')
	const signedBatch = (data: SecurityPoolTransaction['data'] | undefined) => {
		if (data === undefined) throw new Error('Missing takeover calldata')
		const decoded = decodeFunctionData({ abi: capitalArtifact.abi, data })
		if (decoded.functionName !== 'takeOverWithBounds') throw new Error('Wrong takeover entry point')
		return decoded.args[4].expectedSourceBatch
	}
	expect(signedBatch(request.data)).toBe(reviewedBatch)
	await request.validateBeforeSubmit?.()
	reader.setRead('demandRawCollateral', currentDemand, capital)
	await expect(request.validateBeforeSubmit?.()).rejects.toThrow(changedSinceReview)
	expect(signedBatch(await request.refreshReviewData?.())).toBe(currentBatch)
	await request.validateBeforeSubmit?.()
})

test.each([
	[true, 0n],
	[false, 3n],
])('a covered pool leaves another owner’s cut to them (fresh=%s, queue batch %s)', async (priceValid, batch) => {
	const snapshot = capitalSnapshot({ totalCommitmentRawCollateral: 20n * unit, demandRawCollateral: 10n * unit, priceValid })
	const reader = capitalClient(snapshot)
	reader.setRead('accountOf', { owner: getAddress('0x0000000000000000000000000000000000000099'), batch, rep: 15n * unit, commitment: 10n * unit, maxHealthyPrice: unit, releasedRep: 0n, feesRawCollateral: 0n, targetCommitment: 0n }, index)
	reader.setRead('liquidationStarted', 1n, capital)
	reader.setRead('acceptedPriceEpoch', 4n, capital)
	reader.install()
	const view = await renderTakeover(snapshot, idleActions)
	await fill(view.container.querySelector('input') ?? undefined, '2')
	await openTypedPosition(view)
	await waitFor(() => expect(view.container.textContent).toContain('Only the owner can remove this unbacked commitment.'))
	expect(action(view, 'Remove unbacked commitment')?.disabled).toBe(true)
	expect(action(view, 'Take over position')?.disabled).toBe(true)
})

test.each([
	[true, false, 3n],
	[true, true, 0n],
	[false, true, 0n],
])('an owner, or anyone for a queued position at a current price, can remove unbacked commitment (fresh=%s, own=%s, queue batch %s)', async (priceValid, own, batch) => {
	// Half of the pool commitment is unused, which covers this position's deficit.
	const snapshot = capitalSnapshot({ totalCommitmentRawCollateral: 20n * unit, demandRawCollateral: 10n * unit, priceValid })
	const reader = capitalClient(snapshot)
	reader.setRead('accountOf', { owner: own ? snapshot.owner : getAddress('0x0000000000000000000000000000000000000099'), batch, rep: 15n * unit, commitment: 10n * unit, maxHealthyPrice: unit, releasedRep: 0n, feesRawCollateral: 0n, targetCommitment: 0n }, index)
	reader.setRead('liquidationStarted', 1n, capital)
	reader.setRead('acceptedPriceEpoch', 4n, capital)
	reader.install()
	const requests: SecurityPoolTransaction[] = []
	const actions = {
		ownerReason: undefined,
		scope: [],
		busy: undefined,
		runSecurityPoolAction: async (_action: string, _label: string, build: () => SecurityPoolTransaction | Promise<SecurityPoolTransaction>) => {
			requests.push(await build())
		},
	}
	const view = await renderIntoDocument(<SecurityPoolTakeover model={{ snapshot }} actions={actions} />)
	lifecycle.trackRendered(view)
	const takeOverButton = action(view, 'Take over position')
	const removeButton = action(view, 'Remove unbacked commitment')
	if (takeOverButton === undefined || removeButton === undefined) throw new Error('Missing takeover or removal button')
	expect(removeButton.disabled).toBe(true)
	const fields = view.container.querySelectorAll('input')
	// Every takeover bound is filled in, the takeover still stays unavailable.
	for (const [offset, value] of ['2', '10', '20', '200', '100'].entries()) {
		const field = fields[offset]
		if (field === undefined) throw new Error('Missing takeover field')
		await act(() => {
			field.value = value
			field.dispatchEvent(new Event('input', { bubbles: true }))
		})
	}
	await openTypedPosition(view)
	await waitFor(() => expect(removeButton.disabled).toBe(false))
	expect(takeOverButton.disabled).toBe(true)
	expect(view.container.textContent).toContain('Free capacity can restore this position. Removing its unbacked commitment pays no takeover reward.')
	await act(() => {
		removeButton.click()
	})
	const request = requests[0]
	if (request === undefined) throw new Error('Missing removal transaction')
	const decoded = decodeFunctionData({ abi: capitalArtifact.abi, data: request.data })
	expect(decoded).toEqual({ functionName: 'settleFreeCut', args: [2n] })
	await request.validateBeforeSubmit?.()
	expect(request.readReviewRows?.()).toEqual([{ label: 'Target commitment', value: '10 WETH → 7.142857142857142857 WETH' }])
	reader.setRead('demandRawCollateral', 20n * unit, capital)
	await expect(request.validateBeforeSubmit?.()).rejects.toThrow(changedSinceReview)
	reader.setRead('demandRawCollateral', 10n * unit, capital)
	reader.setRead('acceptedPriceEpoch', 5n, capital)
	await expect(request.validateBeforeSubmit?.()).rejects.toThrow(changedSinceReview)
})

test('a cut below the minimum that cannot restore backing has no standalone transaction', async () => {
	const snapshot = capitalSnapshot({ totalCommitmentRawCollateral: 20n * unit, demandRawCollateral: 20n * unit - unit / 2n })
	installTakeoverReader(snapshot)
	const view = await renderTakeover(snapshot, idleActions)
	await fill(view.container.querySelector('input') ?? undefined, '2')
	await openTypedPosition(view)
	await waitFor(() => expect(view.container.textContent).toContain('Takeover only'))
	expect(action(view, 'Remove unbacked commitment')?.disabled).toBe(true)
	expect(action(view, 'Release unused capacity')).toBeUndefined()
})

test('an aggregate repair auction position cannot use ordinary position actions', async () => {
	const snapshot = capitalSnapshot({ totalCommitmentRawCollateral: 20n * unit, demandRawCollateral: 10n * unit })
	const reader = installTakeoverReader(snapshot)
	reader.setRead('unclaimedAuctionPosition', [snapshot.owner, 2n, 2n, 0n, 0n, 0n, 0n, 0n], capital)
	const view = await renderTakeover(snapshot, idleActions)
	await fill(view.container.querySelector('input') ?? undefined, '2')
	await openTypedPosition(view)
	await waitFor(() => expect(view.container.textContent).toContain('Choose an individual repair auction bid.'))
	expect(action(view, 'Remove unbacked commitment')?.disabled).toBe(true)
	expect(action(view, 'Take over position')?.disabled).toBe(true)
})

test('a partial takeover may leave the source between the two prices', async () => {
	// Position 2 backs 10 with 15 REP: about 6.49 at the conservative 2.2 and 8.93 at the liquidation 1.6.
	const snapshot = { ...capitalSnapshot({ totalCommitmentRawCollateral: 20n * unit, demandRawCollateral: 20n * unit }), conservativePrice: (22n * unit) / 10n, liquidationPrice: (16n * unit) / 10n }
	snapshot.ownerPrincipalAttoRep = 40n * unit
	snapshot.positions = snapshot.positions.map(position => ({ ...position, rep: 40n * unit }))
	installTakeoverReader(snapshot)
	const view = await renderTakeover(snapshot, idleActions)
	const button = action(view, 'Take over position')
	if (button === undefined) throw new Error('Missing takeover button')
	const fields = Array.from(view.container.querySelectorAll('input'))
	for (const [offset, value] of ['2', '2', '20', '200', '100'].entries()) await fill(fields[offset], value)
	await openTypedPosition(view)
	await waitFor(() => expect(button.disabled).toBe(false))
	await fill(fields[1], '10')
	await waitFor(() => expect(button.disabled).toBe(false))
})

test.each([
	['between the two prices', (16n * unit) / 10n],
	['below the liquidation price', 2n * unit],
])('a position at the minimum commitment %s must be taken over whole', async (_, liquidationPrice) => {
	const base = capitalSnapshot({ totalCommitmentRawCollateral: 20n * unit, demandRawCollateral: 20n * unit })
	const snapshot = { ...base, conservativePrice: (22n * unit) / 10n, liquidationPrice, economics: { ...base.economics, minimumCommitmentRawCollateral: 10n * unit } }
	snapshot.ownerPrincipalAttoRep = 400n * unit
	snapshot.positions = snapshot.positions.map(position => ({ ...position, rep: 400n * unit }))
	installTakeoverReader(snapshot)
	const view = await renderTakeover(snapshot, idleActions)
	const button = action(view, 'Take over position')
	if (button === undefined) throw new Error('Missing takeover button')
	const fields = Array.from(view.container.querySelectorAll('input'))
	for (const [offset, value] of ['2', '2', '1000', '1000', '1000'].entries()) await fill(fields[offset], value)
	await openTypedPosition(view)
	await waitFor(() => expect(view.container.textContent).toContain('Take over the whole commitment. A smaller amount would leave less than the security pool minimum.'))
	expect(button.disabled).toBe(true)
	await fill(fields[1], '10')
	await waitFor(() => expect(button.disabled).toBe(false))
})

test('a position the unused commitment cannot restore keeps the takeover and disables the removal', async () => {
	const snapshot = capitalSnapshot({ totalCommitmentRawCollateral: 20n * unit, demandRawCollateral: 20n * unit })
	const reader = capitalClient(snapshot)
	reader.setRead('accountOf', { owner: getAddress('0x0000000000000000000000000000000000000099'), batch: 0n, rep: 15n * unit, commitment: 10n * unit, maxHealthyPrice: unit, releasedRep: 0n, feesRawCollateral: 0n, targetCommitment: 0n }, index)
	reader.setRead('liquidationStarted', 1n, capital)
	reader.setRead('acceptedPriceEpoch', 4n, capital)
	reader.install()
	const actions = { ownerReason: undefined, scope: [], busy: undefined, runSecurityPoolAction: async () => undefined }
	const view = await renderIntoDocument(<SecurityPoolTakeover model={{ snapshot }} actions={actions} />)
	lifecycle.trackRendered(view)
	const field = view.container.querySelector('input')
	if (field === null) throw new Error('Missing takeover target field')
	await act(() => {
		field.value = '2'
		field.dispatchEvent(new Event('input', { bubbles: true }))
	})
	await openTypedPosition(view)
	await waitFor(() => expect(view.container.textContent).toContain('There is too little free capacity to restore this position without a takeover.'))
	expect(action(view, 'Remove unbacked commitment')?.disabled).toBe(true)
})

test('opening another target clears the bounds typed for the previous position but a new block keeps them', async () => {
	const snapshot = capitalSnapshot({ totalCommitmentRawCollateral: 20n * unit, demandRawCollateral: 20n * unit })
	snapshot.ownerPrincipalAttoRep = 40n * unit
	snapshot.positions = snapshot.positions.map(position => ({ ...position, rep: 40n * unit }))
	installTakeoverReader(snapshot).setRead('liquidationTerms', [snapshot.liquidationPrice, snapshot.conservativePrice, 0n, 900n, 0n, zeroAddress, 0n, 0n], index)
	const view = await renderTakeover(snapshot, idleActions)
	const button = action(view, 'Take over position')
	if (button === undefined) throw new Error('Missing takeover button')
	const fields = Array.from(view.container.querySelectorAll('input'))
	for (const [offset, value] of ['2', '10', '20', '200', '100', '0.1'].entries()) await fill(fields[offset], value)
	await openTypedPosition(view)
	await waitFor(() => expect(button.disabled).toBe(false))
	await act(() => {
		render(<SecurityPoolTakeover model={{ snapshot: { ...snapshot, blockHash: `0x${'ab'.repeat(32)}` } }} actions={idleActions} />, view.container)
	})
	expect(fields.slice(1).map(field => field.value)).toEqual(['10', '20', '200', '100', '0.1'])
	await fill(fields[0], '3')
	expect(fields.slice(1).map(field => field.value)).toEqual(['10', '20', '200', '100', '0.1'])
	await openTypedPosition(view)
	await waitFor(() => expect(fields.slice(1).map(field => field.value)).toEqual(['', '', '', '', '']))
	await waitFor(() => expect(button.disabled).toBe(true))
	for (const [offset, value] of ['10', '20', '200', '100', '0.1'].entries()) await fill(fields[offset + 1], value)
	await act(() => {
		render(<SecurityPoolTakeover model={{ snapshot: { ...snapshot, underwriterLedger: getAddress('0x0000000000000000000000000000000000000abc') } }} actions={idleActions} />, view.container)
	})
	await waitFor(() => expect(fields.slice(1).map(field => field.value)).toEqual(['', '', '', '', '']))
	expect(fields[0]?.value).toBe('3')
})

test('bounds outlive a snapshot reload and a first target, and clear when an ID is retyped as another', async () => {
	const snapshot = capitalSnapshot({ totalCommitmentRawCollateral: 20n * unit, demandRawCollateral: 20n * unit })
	installTakeoverReader(snapshot).setRead('liquidationTerms', [snapshot.liquidationPrice, snapshot.conservativePrice, 0n, 900n, 0n, zeroAddress, 0n, 0n], index)
	const view = await renderTakeover(snapshot, idleActions)
	const fields = Array.from(view.container.querySelectorAll('input'))
	const bounds = () => fields.slice(1).map(field => field.value)
	const typed = ['10', '20', '200', '100', '0.1']
	for (const [offset, value] of typed.entries()) await fill(fields[offset + 1], value)
	await fill(fields[0], '5')
	await openTypedPosition(view)
	expect(bounds()).toEqual(typed)
	await act(() => {
		render(<SecurityPoolTakeover model={{ snapshot: undefined }} actions={idleActions} />, view.container)
	})
	await act(() => {
		render(<SecurityPoolTakeover model={{ snapshot }} actions={idleActions} />, view.container)
	})
	expect(bounds()).toEqual(typed)
	await fill(fields[0], '')
	expect(bounds()).toEqual(typed)
	await fill(fields[0], '6')
	await openTypedPosition(view)
	await waitFor(() => expect(bounds()).toEqual(['', '', '', '', '']))
})

test('a forked universe cannot take over at all', async () => {
	const snapshot = capitalSnapshot({ priceValid: false, forkTime: 1n })
	installTakeoverReader(snapshot)
	const view = await renderTakeover(snapshot, idleActions)
	await fill(view.container.querySelector('input') ?? undefined, '2')
	await openTypedPosition(view)
	await waitFor(() => expect(view.container.textContent).toContain('Takeovers require an active universe.'))
	expect(action(view, 'Take over position')?.disabled).toBe(true)
})

test('a disabled reason both actions share renders once and describes both buttons', async () => {
	const snapshot = capitalSnapshot()
	capitalClient(snapshot).install()
	const actions = { ownerReason: undefined, scope: [], busy: undefined, runSecurityPoolAction: async () => undefined }
	const view = await renderIntoDocument(<SecurityPoolTakeover model={{ snapshot }} actions={actions} />)
	lifecycle.trackRendered(view)
	const reason = 'Enter a positive position ID.'
	expect(view.container.textContent?.split(reason)).toHaveLength(2)
	const described = ['Take over position', 'Remove unbacked commitment'].map(label => action(view, label)?.getAttribute('aria-describedby'))
	expect(described).toHaveLength(2)
	expect(described[0]).toBeTruthy()
	expect(described[1]).toBe(described[0])
})

test.each([
	['batch', 'Different queue rounds. Release your queued reduction first.'],
	['collateral', 'Deposit more REP before taking over this commitment.'],
	['principal', 'The resulting pledged REP exceeds your limit.'],
	['commitment', 'Your resulting commitment exceeds the maximum total commitment.'],
] as const)('blocks an ineligible takeover receiver: %s', async (condition, reason) => {
	const base = capitalSnapshot({ totalCommitmentRawCollateral: 20n * unit, demandRawCollateral: 20n * unit })
	const snapshot = {
		...base,
		ownerPrincipalAttoRep: { collateral: 1n, batch: 40n, principal: 40n, commitment: 40n }[condition] * unit,
		ownerAccount: { ...base.ownerAccount, freeAttoRep: 0n },
		positions: base.positions.map(position => ({ ...position, rep: (condition === 'collateral' ? 1n : 40n) * unit, batch: condition === 'batch' ? 2n : 0n })),
	}
	installTakeoverReader(snapshot)
	const view = await renderTakeover(snapshot, idleActions)
	const fields = [...view.container.querySelectorAll('input')]
	for (const [index, value] of ['2', '10', '20', condition === 'principal' ? '39' : '200', condition === 'commitment' ? '12' : '100'].entries()) await fill(fields[index], value)
	await openTypedPosition(view)
	await waitFor(() => expect(view.container.textContent).toContain(reason))
	expect(action(view, 'Take over position')?.disabled).toBe(true)
})

test('unpledged REP above the signed limit stays free instead of blocking the takeover', async () => {
	const base = capitalSnapshot({ totalCommitmentRawCollateral: 20n * unit, demandRawCollateral: 20n * unit })
	// The transfer is about 2.9 WETH, so the receiver needs about 32.4 REP: 31 pledged and part of the five it holds free.
	const snapshot = { ...base, ownerPrincipalAttoRep: 36n * unit, ownerAccount: { ...base.ownerAccount, freeAttoRep: 5n * unit }, positions: base.positions.map(position => ({ ...position, rep: 31n * unit })) }
	installTakeoverReader(snapshot)
	const view = await renderTakeover(snapshot, idleActions)
	const fields = [...view.container.querySelectorAll('input')]
	for (const [index, value] of ['2', '10', '4', '200', '100'].entries()) await fill(fields[index], value)
	await openTypedPosition(view)
	await waitFor(() => expect(action(view, 'Take over position')?.disabled).toBe(false))
	// The free REP would cover the position, so the limit is the obstacle and not the deposit.
	await fill(fields[2], '0')
	await waitFor(() => expect(view.container.textContent).toContain('Your own REP limit is too low.'))
	expect(view.container.textContent).not.toContain('Deposit more REP')
	expect(action(view, 'Take over position')?.disabled).toBe(true)
})

test.each([
	{ name: 'its owner', own: true, priceValid: false, allowed: true },
	{ name: 'another wallet at a current price', own: false, priceValid: true, allowed: true },
	{ name: 'another wallet after the price expired', own: false, priceValid: false, allowed: false },
])('a queued position too small to back the minimum can be cut to its target by $name', async ({ own, priceValid, allowed }) => {
	const base = capitalSnapshot({ totalCommitmentRawCollateral: 20n * unit, demandRawCollateral: 10n * unit, priceValid })
	const snapshot = { ...base, economics: { ...base.economics, minimumCommitmentRawCollateral: 8n * unit } }
	const reader = installTakeoverReader(snapshot)
	const target = (targetCommitment: bigint) => reader.setRead('accountOf', { owner: own ? snapshot.owner : getAddress('0x0000000000000000000000000000000000000099'), batch: 3n, rep: 15n * unit, commitment: 10n * unit, maxHealthyPrice: unit, releasedRep: 0n, feesRawCollateral: 0n, targetCommitment }, index)
	target(9n * unit)
	reader.setRead('liquidationTerms', [2n * unit, 3n * unit, 10n * unit, 0n, 0n, zeroAddress, 0n, 0n], index)
	const requests: SecurityPoolTransaction[] = []
	const actions = {
		...idleActions,
		runSecurityPoolAction: async (_action: string, _label: string, build: () => SecurityPoolTransaction | Promise<SecurityPoolTransaction>) => {
			requests.push(await build())
		},
	}
	const view = await renderTakeover(snapshot, actions)
	await fill(view.container.querySelector('input') ?? undefined, '2')
	await openTypedPosition(view)
	await waitFor(() => expect(view.container.textContent).toContain(allowed ? 'the position stays in liquidation' : 'Only the owner can remove this unbacked commitment.'))
	const button = action(view, 'Remove unbacked commitment')
	if (button === undefined) throw new Error('Missing removal button')
	expect(button.disabled).toBe(!allowed)
	expect(action(view, 'Take over position')?.disabled).toBe(true)
	if (!allowed) return
	await act(() => {
		button.click()
	})
	const [request] = requests
	if (request === undefined) throw new Error('Missing removal transaction')
	expect(decodeFunctionData({ abi: capitalArtifact.abi, data: request.data })).toEqual({ functionName: 'settleFreeCut', args: [2n] })
	expect(request.reviewDescription).toContain('stays in liquidation')
	await request.validateBeforeSubmit?.()
	expect(request.readReviewRows?.()).toEqual([{ label: 'Target commitment', value: '10 WETH → 9 WETH' }])
	target(0n)
	await expect(request.validateBeforeSubmit?.()).rejects.toThrow(changedSinceReview)
})

test('covered demand prevents a paid transfer or a cut below the position minimum', async () => {
	const base = capitalSnapshot({ totalCommitmentRawCollateral: 20n * unit, demandRawCollateral: 10n * unit })
	const snapshot = { ...base, economics: { ...base.economics, minimumCommitmentRawCollateral: 10n * unit } }
	const reader = installTakeoverReader(snapshot)
	reader.setRead('liquidationTerms', [2n * unit, 3n * unit, 10n * unit, 0n, 0n, zeroAddress, 0n, 0n], index)
	const view = await renderTakeover(snapshot, idleActions)
	await fill(view.container.querySelector('input') ?? undefined, '2')
	await openTypedPosition(view)
	await waitFor(() => expect(view.container.textContent).toContain('The security pool covers demand.'))
	expect(action(view, 'Remove unbacked commitment')?.disabled).toBe(true)
	expect(action(view, 'Take over position')?.disabled).toBe(true)
})

test('operator reviews a prefunded batch with separate REP floors and an ETH gas budget, and rechecks every target', async () => {
	const snapshot = capitalSnapshot({ totalCommitmentRawCollateral: 20n * unit, demandRawCollateral: 20n * unit })
	snapshot.ownerPrincipalAttoRep = 40n * unit
	snapshot.positions = snapshot.positions.map(position => ({ ...position, rep: 40n * unit }))
	const reader = installTakeoverReader(snapshot)
	reader.setRead('liquidationTerms', [snapshot.liquidationPrice, snapshot.conservativePrice, 0n, 900n, 0n, zeroAddress, 0n, 0n], index)
	reader.client.getGasPrice = async () => 1_000_000_000n
	reader.client.estimateGas = async () => 1_000_000n
	const requests: SecurityPoolTransaction[] = []
	const errors: string[] = []
	const view = await renderTakeover(snapshot, {
		...idleActions,
		runSecurityPoolAction: async (_action, _label, build) => {
			try {
				requests.push(await build())
			} catch (error) {
				if (!(error instanceof Error) || (!error.message.includes('exceeds your ETH budget') && !error.message.includes('exceeds the transaction gas limit'))) throw error
				errors.push(error.message)
			}
		},
	})
	for (const position of ['2', '3']) {
		const fields = [...view.container.querySelectorAll('input')]
		await fill(fields[0], position)
		await openTypedPosition(view)
		for (const [offset, value] of ['10', '20', '200', '100', position === '2' ? '1' : '0.5'].entries()) await fill(fields[offset + 1], value)
		await waitFor(() => expect(action(view, 'Add to batch')?.disabled).toBe(false))
		await act(() => action(view, 'Add to batch')?.click())
		expect(action(view, 'Add to batch')?.disabled).toBe(true)
	}
	expect(requests).toHaveLength(0)
	const review = action(view, 'Review batch')
	if (!review) throw new Error('Missing batch button')
	expect(review.disabled).toBe(true)
	const budget = [...view.container.querySelectorAll('input')].at(-1)
	await fill(budget, '0.001')
	await act(() => review.click())
	await waitFor(() => expect(errors[0]).toContain('exceeds your ETH budget'))
	expect(requests).toHaveLength(0)
	await fill(budget, '0.02')
	// Padding pushes the first estimate two gas over the limit. The second fits exactly.
	reader.client.estimateGas = async () => 13_972_681n
	await act(() => review.click())
	await waitFor(() => expect(errors[1]).toContain('Remove a position'))
	expect(requests).toHaveLength(0)
	reader.client.estimateGas = async () => 13_972_680n
	await act(() => review.click())
	await waitFor(() => expect(requests).toHaveLength(1))
	const request = requests[0]
	if (!request) throw new Error('Missing batch request')
	expect(request.gas).toBe(16_777_216n)
	expect(request.gasPrice).toBe(1_000_000_000n)
	const decoded = decodeFunctionData({ abi: capitalArtifact.abi, data: request.data })
	if (decoded.functionName !== 'takeOverBatch') throw new Error('Wrong batch entry point')
	expect(decoded.args[0].map(leg => [leg.positionId, leg.request.minimumReward])).toEqual([
		[2n, unit],
		[3n, unit / 2n],
	])
	expect(request.readReviewRows?.()).toContainEqual({ label: 'Minimum total reward', value: '1.5 REP' })
	await request.validateBeforeSubmit?.()
	reader.setRead('acceptedPriceEpoch', 5n, capital)
	await expect(request.validateBeforeSubmit?.()).rejects.toThrow(changedSinceReview)
	await act(() => action(view, 'Remove #2')?.click())
	expect(action(view, 'Review batch')?.disabled).toBe(true)
	await act(() => action(view, 'Clear batch')?.click())
	expect(action(view, 'Review batch')?.disabled).toBe(true)
	expect(budget?.value).toBe('')
})

test.each([true, false])('only a new receiver inherits the first queued position during a batch (new=%s)', async newcomer => {
	const snapshot = capitalSnapshot({ totalCommitmentRawCollateral: 20n * unit, demandRawCollateral: 20n * unit })
	snapshot.ownerAccount.freeAttoRep = 100n * unit
	if (newcomer) {
		snapshot.ownerAccount.positionId = 0n
		snapshot.positions = []
	}
	const reader = installTakeoverReader(snapshot)
	reader.setRead('liquidationTerms', [snapshot.liquidationPrice, snapshot.conservativePrice, 0n, 900n, 0n, zeroAddress, 0n, 0n], index)
	const view = await renderTakeover(snapshot, idleActions)
	for (const position of ['2', '3']) {
		reader.setRead('accountOf', { owner: getAddress('0x0000000000000000000000000000000000000099'), batch: BigInt(position), rep: 15n * unit, commitment: 10n * unit, maxHealthyPrice: unit, releasedRep: 0n, feesRawCollateral: 0n, targetCommitment: 8n * unit }, index)
		const fields = [...view.container.querySelectorAll('input')]
		await fill(fields[0], position)
		await openTypedPosition(view)
		for (const [offset, value] of ['10', '100', '200', '100'].entries()) await fill(fields[offset + 1], value)
		await waitFor(() => expect(action(view, 'Take over position')?.disabled).toBe(false))
		if (position === '2') await act(() => action(view, 'Add to batch')?.click())
	}
	expect(action(view, 'Remove #2')).toBeDefined()
	expect(action(view, 'Add to batch')?.disabled).toBe(newcomer)
	if (newcomer) expect(view.container.textContent).toContain('different reduction queues')
})

test.each([false, true])('a smaller takeover only prefills the amount and respects the receiver minimum (new owner=%s)', async newcomer => {
	const snapshot = capitalSnapshot({ timestamp: 10_000n, liquidationDuration: 7_200n, demandRawCollateral: 18n * unit })
	if (newcomer) {
		snapshot.ownerAccount.positionId = 0n
		snapshot.positions = []
		snapshot.ownerAccount.freeAttoRep = 10n * unit
	}
	const reader = installTakeoverReader(snapshot)
	reader.setRead('accountOf', { owner: getAddress('0x0000000000000000000000000000000000000099'), batch: 0n, rep: (315n * unit) / 100n, commitment: 2n * unit, maxHealthyPrice: (3n * unit) / 2n, releasedRep: 0n, feesRawCollateral: 0n, targetCommitment: 0n }, index)
	reader.setRead('liquidationTerms', [snapshot.liquidationPrice, snapshot.conservativePrice, unit / 5n, 7200n, 0n, zeroAddress, 0n, 0n], index)
	const requests: SecurityPoolTransaction[] = []
	const view = await renderTakeover(snapshot, {
		...idleActions,
		runSecurityPoolAction: async (_action, _label, build) => {
			requests.push(await build())
		},
	})
	const fields = Array.from(view.container.querySelectorAll('input'))
	await fill(fields[0], '2')
	await openTypedPosition(view)
	await waitFor(() => expect(action(view, 'Use smaller amount')?.disabled).toBe(newcomer))
	expect(view.container.textContent).toContain('Compare takeover amounts')
	expect(view.container.textContent).toContain('0.450000 REP')
	expect(view.container.textContent).toContain('1.260000 REP')
	await act(() => action(view, 'Use full amount')?.click())
	expect(fields[1]?.value).toBe('1.8')
	expect(requests).toHaveLength(0)
	if (newcomer) {
		expect(view.container.textContent).toContain('Your resulting commitment would be below the security pool minimum.')
		return
	}
	for (const [offset, value] of ['0', '35', '11', '0.5'].entries()) await fill(fields[offset + 2], value)
	await act(() => action(view, 'Use smaller amount')?.click())
	const amount = parseUnits(fields[1]?.value ?? '', 18)
	expect(amount).toBeGreaterThan((642n * unit) / 1000n)
	expect(amount).toBeLessThan((643n * unit) / 1000n)
	expect(fields.slice(2, 6).map(field => field.value)).toEqual(['0', '35', '11', '0.5'])
	expect(action(view, 'Take over position')?.disabled).toBe(true)
	expect(view.container.textContent).toContain('The minimum must be positive')
	await fill(fields[5], '0.4')
	expect(action(view, 'Add to batch')?.disabled).toBe(false)
	expect(requests).toHaveLength(0)
	await act(() => action(view, 'Take over position')?.click())
	const request = requests[0]
	if (!request) throw new Error('Missing takeover request')
	const decoded = decodeFunctionData({ abi: capitalArtifact.abi, data: request.data })
	if (decoded.functionName !== 'takeOverWithBounds') throw new Error('Wrong takeover entry point')
	expect(decoded.args.slice(0, 4)).toEqual([2n, amount, (4n * unit) / 10n, 0n])
	await request.validateBeforeSubmit?.()
	reader.setRead('liquidationTerms', [snapshot.liquidationPrice, snapshot.conservativePrice, unit / 5n, 900n, 0n, zeroAddress, 0n, 0n], index)
	await expect(request.validateBeforeSubmit?.()).rejects.toThrow(changedSinceReview)
})

test('vesting can invalidate a smaller repair even while its minimum reward clears', async () => {
	const snapshot = capitalSnapshot({ timestamp: 10_000n, liquidationDuration: 7_200n, demandRawCollateral: 18n * unit })
	const reader = installTakeoverReader(snapshot)
	reader.setRead('accountOf', { owner: getAddress('0x0000000000000000000000000000000000000099'), batch: 0n, rep: (315n * unit) / 100n, commitment: 2n * unit, maxHealthyPrice: (3n * unit) / 2n, releasedRep: 0n, feesRawCollateral: 0n, targetCommitment: 0n }, index)
	reader.setRead('liquidationTerms', [snapshot.liquidationPrice, snapshot.conservativePrice, unit / 5n, 6600n, 0n, zeroAddress, 0n, 0n], index)
	const requests: SecurityPoolTransaction[] = []
	const view = await renderTakeover(snapshot, {
		...idleActions,
		runSecurityPoolAction: async (_action, _label, build) => {
			requests.push(await build())
		},
	})
	const fields = Array.from(view.container.querySelectorAll('input'))
	await fill(fields[0], '2')
	await openTypedPosition(view)
	await waitFor(() => expect(action(view, 'Use smaller amount')?.disabled).toBe(false))
	for (const [offset, value] of ['0', '35', '11', '0.1'].entries()) await fill(fields[offset + 2], value)
	await act(() => action(view, 'Use smaller amount')?.click())
	await act(() => action(view, 'Take over position')?.click())
	await fill(fields[1], '0.3')
	await act(() => action(view, 'Take over position')?.click())
	const [repair, partial] = requests
	if (!repair || !partial) throw new Error('Missing repair or manual fill')
	await repair.validateBeforeSubmit?.()
	reader.setRead('liquidationTerms', [snapshot.liquidationPrice, snapshot.conservativePrice, unit / 5n, 6612n, 0n, zeroAddress, 0n, 0n], index)
	await repair.validateBeforeSubmit?.()
	reader.setRead('liquidationTerms', [snapshot.liquidationPrice, snapshot.conservativePrice, unit / 5n, 7200n, 0n, zeroAddress, 0n, 0n], index)
	// The larger REP payment leaves the reviewed remainder under-backed. A manual
	// fill that never restored the position still has its ordinary signed bounds.
	await partial.validateBeforeSubmit?.()
	await expect(repair.validateBeforeSubmit?.()).rejects.toThrow(changedSinceReview)
	await expect(repair.refreshReviewData?.()).rejects.toThrow(changedSinceReview)
})
