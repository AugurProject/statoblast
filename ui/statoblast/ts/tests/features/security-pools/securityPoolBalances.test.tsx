import { expect, test } from 'bun:test'
import { render } from 'preact'
import { createDeferred } from '@zoltar/ui-core-shared/tests/testUtils/deferred.js'
import { act } from 'preact/test-utils'
import { useLayoutEffect } from 'preact/hooks'
import { waitFor } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { renderIntoDocument } from '@zoltar/ui-core-shared/tests/testUtils/renderIntoDocument.js'
import { withFakeClock } from '@zoltar/ui-core-shared/tests/testUtils/fakeClock.js'
import { installDomTestLifecycle } from '@zoltar/ui-core-shared/tests/testUtils/domTestLifecycle.js'
import { unscopedTransaction } from '@zoltar/ui-core-shared/transactions/transactionScope.js'
import { SecurityPoolAggregatePanel } from '@zoltar/ui-statoblast-shared/features/security-pools/components/SecurityPoolAggregatePanel.js'
import { useSecurityPoolAggregate } from '@zoltar/ui-statoblast-shared/features/security-pools/hooks/useSecurityPoolAggregate.js'
import * as copy from '@zoltar/ui-statoblast-shared/copy/securityPoolCapital.js'
import { resetActiveEnvironmentForTesting } from '@zoltar/ui-core-shared/lib/activeEnvironment.js'
import { capitalClient } from './capitalClient.js'
import { capitalSnapshot, index, owner, unit } from './capitalFixture.js'
const lifecycle = installDomTestLifecycle({ afterTest: resetActiveEnvironmentForTesting })
function Harness({ snapshot = capitalSnapshot(), lastFailedAction, displayedAt, positionMode = 'own' }: { positionMode?: 'none' | 'own' | 'other'; snapshot?: ReturnType<typeof capitalSnapshot>; lastFailedAction?: string; displayedAt?: number }) {
	const model = useSecurityPoolAggregate({ snapshot, loading: false, error: undefined, displayedAt, refresh: async () => undefined }, { ownerReason: undefined, runSecurityPoolAction: async () => undefined }, owner)
	return <SecurityPoolAggregatePanel model={model} positionMode={positionMode} actions={{ scope: unscopedTransaction, busy: undefined, ...(lastFailedAction === undefined ? {} : { lastFailedAction }) }} />
}

test.each(['ready', 'insufficient-spare', 'retry', 'liquidating', 'earlier-requests', 'imports-open', 'demand-exceeds-healthy', 'no-request'] as const)('redesigned reduction shows the saved queue with %s action', async state => {
	const base = capitalSnapshot()
	const coversAll = state !== 'insufficient-spare'
	const snapshot = {
		...base,
		positions: base.positions.map(position => ({
			...position,
			batch: 1n,
			targetCommitment: 6n * unit,
			reductionPreview: { status: state === 'retry' ? ('ready' as const) : state, effectiveCurrentBatch: 1n, healthyCommitment: 20n * unit, spareCommitment: (coversAll ? 9n : 3n) * unit, queuedAheadCommitment: 2n * unit, commitmentReduction: 4n * unit, releasedRep: 0n },
		})),
	}
	const failedAction = state === 'retry' ? { lastFailedAction: 'serveSecurityPoolReduction' } : {}
	const view = await renderIntoDocument(<Harness snapshot={snapshot} {...failedAction} />)
	lifecycle.trackRendered(view)
	const reduction = view.container.querySelector('section:has([id$="-commitment"])')
	const text = reduction?.textContent ?? ''
	expect(text).not.toContain('Position 1')
	expect(text).not.toContain('Liquidation threshold')
	expect(text.includes('covers all')).toBe(coversAll)
	expect(text).toContain('Current and queued commitment')
	expect(text).toContain('Any commitment awaiting release stays active and can be liquidated.')
	expect(text).not.toContain('future fees')
	const label = state === 'retry' ? copy.retryRelease : 'Release reduction (keep 6 WETH)'
	const button = [...(reduction?.querySelectorAll('button') ?? [])].find(button => button.textContent?.replaceAll('\u00a0', ' ') === label)
	const blocked = state !== 'ready' && state !== 'retry'
	expect(button?.disabled).toBe(blocked)
	if (blocked) {
		const reason = copy.reductionPreviewStatus[state]
		expect(text.split(reason)).toHaveLength(2)
		const id = button?.getAttribute('aria-describedby')
		expect(view.container.ownerDocument.getElementById(id ?? '')?.textContent).toContain(reason)
	}
})

test('Capital starts with the saved target and commitment and lists only the planned actions', async () => {
	const view = lifecycle.trackRendered(await renderIntoDocument(<Harness />))
	const plan = view.container.querySelector('section:has([id$="-commitment"])')
	const actions = () => [...(plan?.querySelectorAll('ol > li .tx-action-button') ?? [])].map(button => button.textContent)
	const input = (text: string) => [...(plan?.querySelectorAll('input') ?? [])].find(field => field.labels?.[0]?.textContent === text)
	const update = async (text: string, value: string) => {
		const field = input(text)
		if (field === undefined) throw new Error('Capital field missing')
		await act(() => {
			field.value = value
			field.dispatchEvent(new Event('input', { bubbles: true }))
		})
	}
	expect(plan?.querySelector('h3')?.textContent).toBe('Change commitment')
	expect(view.container.querySelector('section:has([id$="-reduce"])')).toBeNull()
	expect(input(copy.newCommitment)?.value).toBe('10')
	expect(plan?.textContent).toContain('Enter a lower amount')
	expect(input(copy.optionalHealthDeposit)?.value).toBe('')
	expect(actions()).toEqual([])
	await update(copy.newCommitment, '')
	expect(input(copy.newCommitment)?.value).toBe('')
	expect(actions()).toEqual([])
	await update(copy.newCommitment, '1')
	expect(plan?.textContent).toContain(copy.smallCommitmentRisk)
	await update(copy.newCommitment, '2')
	expect(plan?.textContent).not.toContain(copy.smallCommitmentRisk)
	await update(copy.newCommitment, '0')
	expect(actions()).toEqual([copy.requestReduction])
	await update(copy.newCommitment, '6')
	expect(actions()).toEqual([copy.requestReduction])
	expect(plan?.textContent).toContain('Any commitment awaiting release stays active and can be liquidated.')
	expect(plan?.textContent).toContain('future fees')
	await update(copy.newCommitment, '10')
	await update(copy.health, '130')
	expect(actions()).toEqual([copy.saveHealth])
	await update(copy.optionalHealthDeposit, '3')
	await update(copy.newCommitment, '11')
	expect(actions().slice(-2)).toEqual([copy.depositHealth, copy.increaseCommitment])
	expect(plan?.textContent).toContain('Enter the total you want to back in WETH.')
	expect(plan?.querySelector('ol > li:last-child button')?.hasAttribute('disabled')).toBe(true)
	await update(copy.health, '200')
	await update(copy.newCommitment, '20')
	expect(plan?.textContent?.replaceAll('\u00a0', ' ')).toContain('Add 51 REP to back this commitment.')
	expect(plan?.textContent).not.toContain('to meet this target at your current commitment.')
	await update(copy.newCommitment, '6')
	expect(input(copy.health)).toBeUndefined()
	expect(input(copy.optionalHealthDeposit)).toBeUndefined()
	expect(actions()).toEqual([copy.requestReduction])
	const notices = [...(plan?.querySelectorAll('[data-message-placement="inline"]') ?? [])]
	expect(notices).toHaveLength(1)
	expect(notices[0]?.textContent).toContain('enough free capacity')
	expect(notices[0]?.textContent).toContain('future fees')
	await update(copy.newCommitment, '20')
	expect(input(copy.health)?.value).toBe('200')
	expect(input(copy.optionalHealthDeposit)?.value).toBe('3')
})
test('personal capital shows exact principal and keeps distinct approval, deposit and reduction controls', async () => {
	const view = await renderIntoDocument(<Harness />)
	lifecycle.trackRendered(view)
	const text = view.container.textContent ?? ''
	const amounts = (label: string) => [...view.container.querySelectorAll('.metric-label')].filter(node => node.textContent === label).map(node => node.parentElement?.querySelector('.currency-value')?.getAttribute('title')?.replaceAll(/\s/g, ''))
	// The saved 120% target keeps 10 WETH × 2 REP/WETH × 1.05 × 1.2 = 25.2 REP.
	expect(amounts(copy.withdrawableRep)).toEqual(['4.8REP'])
	expect(amounts(copy.principalRep)).toEqual(['30REP'])
	expect(amounts(copy.commitment)).toEqual(['10WETH'])
	expect(amounts(copy.ethEarnings)).toEqual(['1WETH'])
	expect(text).toContain('120%')
	const labels = Array.from(view.container.querySelectorAll('button')).map(button => button.textContent ?? '')
	expect(labels.some(label => label.includes('Approve'))).toBe(true)
	expect(labels.some(label => label.includes('Deposit REP'))).toBe(true)
	expect(labels.some(label => label.includes(copy.requestReduction))).toBe(false)
	expect(labels.some(label => label.includes('Claim earnings'))).toBe(true)
	expect(text).not.toContain('Claim each question')
	expect(text).not.toContain('Execution reserve')
	expect(labels.some(label => label.includes('Fund execution'))).toBe(false)
	expect(view.container.querySelectorAll('.card .card')).toHaveLength(0)
})

test('draft initialization preserves a deposit entered as the panel becomes interactive', async () => {
	function InitialDeposit({ ready }: { ready: boolean }) {
		const snapshot = ready ? capitalSnapshot() : undefined
		const model = useSecurityPoolAggregate({ snapshot, loading: !ready, error: undefined, refresh: async () => undefined }, { ownerReason: undefined, runSecurityPoolAction: async () => undefined }, owner)
		useLayoutEffect(() => {
			if (ready) model.setDepositAmount('1')
		}, [ready])
		return <output>{model.depositAmount}</output>
	}

	const view = await renderIntoDocument(<InitialDeposit ready={false} />)
	lifecycle.trackRendered(view)
	render(<InitialDeposit ready />, view.container)
	await waitFor(() => expect(view.container.textContent).toBe('1'))
})

test('earlier reductions and free capacity remain visible when a release cannot complete', async () => {
	const base = capitalSnapshot()
	const snapshot = {
		...base,
		positions: base.positions.map(position => ({
			...position,
			batch: 1n,
			targetCommitment: 5n * unit,
			liquidationStarted: 900n,
			reductionPreview: { status: 'earlier-requests' as const, effectiveCurrentBatch: 1n, healthyCommitment: 20n * unit, spareCommitment: unit, queuedAheadCommitment: 2n * unit, commitmentReduction: 5n * unit, releasedRep: 0n },
		})),
	}
	const view = lifecycle.trackRendered(await renderIntoDocument(<Harness snapshot={snapshot} />))
	expect(view.container.textContent).toContain('The reward clock keeps running while the pool remains short of backing.')
	expect(view.container.textContent).toContain('If the pool covers demand and a later price report creates a shortage, the clock restarts.')
	expect(view.container.textContent).toContain('Liquidation ends when your position is fully backed.')
	const queue = view.container.querySelector('section:has([id$="-commitment"])')
	const text = queue?.textContent?.replaceAll('\u00a0', ' ')
	expect(text).toContain(copy.queueAhead)
	expect(text).toContain('2.00 WETH')
	expect(text).toContain(copy.queueYourReduction)
	expect(text).toContain('5.00 WETH')
	expect(text).toContain(copy.queueFreeNow('1.00 WETH', undefined))
	expect(queue?.querySelector('button')?.disabled).toBe(true)
})

test('stale prices and closed universes never present a ready reduction preview', async () => {
	const base = capitalSnapshot()
	const positions = base.positions.map(position => ({ ...position, batch: 1n, reductionPreview: { status: 'ready' as const, effectiveCurrentBatch: 1n, healthyCommitment: 20n * unit, spareCommitment: 10n * unit, queuedAheadCommitment: 0n, commitmentReduction: position.commitment, releasedRep: position.rep } }))
	for (const [overrides, expected] of [
		[{ priceValid: false }, copy.reductionPreviewStale],
		[{ forkTime: 900n }, copy.reductionPreviewClosed],
		[{ importing: true }, copy.reductionPreviewClosed],
		[{ frozen: true }, copy.reductionPreviewClosed],
		[{ forkChoiceExported: true }, copy.reductionPreviewClosed],
	] as const) {
		const view = await renderIntoDocument(<Harness snapshot={{ ...base, ...overrides, positions }} />)
		lifecycle.trackRendered(view)
		expect(view.container.textContent).toContain(expected)
		expect(view.container.textContent).not.toContain(copy.reductionPreviewStatus.ready)
	}
})

test('earnings show what claiming pays, and the credited amounts when that preview is unavailable', async () => {
	const snapshot = capitalSnapshot({ accruedFeesRawCollateral: unit })
	const metric = (view: Awaited<ReturnType<typeof renderIntoDocument>>, label: string) =>
		[...view.container.querySelectorAll('.metric-label')]
			.find(node => node.textContent === label)
			?.parentElement?.querySelector('.currency-value')
			?.getAttribute('title')
			?.replaceAll(/\s/g, '')
	const credited = await renderIntoDocument(<Harness snapshot={snapshot} />)
	expect(metric(credited, copy.ethEarnings)).toBe('1WETH')
	await credited.cleanup()
	const claimable = await renderIntoDocument(<Harness snapshot={{ ...snapshot, claimableEarnings: { feesRawCollateral: 5n * unit } }} />)
	lifecycle.trackRendered(claimable)
	expect(metric(claimable, copy.ethEarnings)).toBe('5WETH')
})

test('claims remain usable and describe the age of the last successful Capital read', async () => {
	await withFakeClock(async ({ advance }) => {
		const snapshot = capitalSnapshot({ accruedFeesRawCollateral: unit })
		const view = lifecycle.trackRendered(await renderIntoDocument(<Harness snapshot={snapshot} displayedAt={Date.now() - 59_999} />))
		const earnings = view.container.querySelector('section:has([id$="-earnings"])')
		const description = () => earnings?.querySelector('.section-block-copy')?.textContent
		await advance(1)
		expect(description()).not.toContain('Checked again before sending.')
		await advance(1)
		expect(description()).toContain('Data from 1m ago. Checked again before sending.')
		expect(earnings?.querySelector('button')?.disabled).toBe(false)
		await act(() => render(<Harness snapshot={snapshot} displayedAt={Date.now()} />, view.container))
		expect(description()).not.toContain('Checked again before sending.')
		await view.cleanup()
	})
})

test('a pending reduction keeps the saved amount locked', async () => {
	const base = capitalSnapshot()
	const snapshot = { ...base, positions: base.positions.map(position => ({ ...position, batch: 1n, targetCommitment: 5n * unit })) }
	const view = lifecycle.trackRendered(await renderIntoDocument(<Harness snapshot={snapshot} />))
	const queue = view.container.querySelector('section:has([id$="-commitment"])')
	expect(queue?.textContent?.replaceAll('\u00a0', ' ')).toContain('5 WETH')
	expect([...(queue?.querySelectorAll('input') ?? [])].some(input => input.labels?.[0]?.textContent === copy.newCommitment)).toBe(false)
})

test('unclaimed repair auction bids are shown from the ledger count, since account views exclude unclaimed lots', async () => {
	const empty = await renderIntoDocument(<Harness snapshot={{ ...capitalSnapshot(), positions: [], ownerCommitmentRawCollateral: 0n }} />)
	expect(empty.container.textContent ?? '').not.toContain('repair auction bid')
	await empty.cleanup()
	const pending = await renderIntoDocument(<Harness snapshot={{ ...capitalSnapshot(), positions: [], ownerCommitmentRawCollateral: 0n, unclaimedRepairAuctionBids: 2n }} />)
	expect(pending.container.textContent ?? '').toContain(copy.unclaimedAuctionBidsDetail(2n))
	await pending.cleanup()
	// An account with its own position still learns about bids waiting to be claimed.
	const live = await renderIntoDocument(<Harness snapshot={capitalSnapshot({ unclaimedRepairAuctionBids: 1n })} />)
	lifecycle.trackRendered(live)
	expect(live.container.textContent ?? '').toContain(copy.unclaimedAuctionBidsDetail(1n))
})

test('a new owner sees the pool gap and can preview the minimum total in the collateral’s own units', async () => {
	const base = capitalSnapshot()
	const snapshot = capitalSnapshot({
		collateral: { ...base.collateral, symbol: 'USDC', decimals: 6 },
		demandRawCollateral: 12_000_001n,
		healthyCommitmentRawCollateral: 12_000_000n,
		totalCommitmentRawCollateral: 15_000_000n,
		oracleExposureLimitRawCollateral: 15_000_000n,
		availableMintCapacityRawCollateral: 0n,
		economics: { ...base.economics, minimumCommitmentRawCollateral: 1_000_000n },
		ownerCommitmentRawCollateral: 0n,
		ownerAccount: { ...base.ownerAccount, positionId: 0n, freeAttoRep: 30n * unit },
		positions: [],
	})
	const view = lifecycle.trackRendered(await renderIntoDocument(<Harness snapshot={snapshot} />))
	const section = view.container.querySelector('section:has([id$="-commitment"])')
	const text = section?.textContent?.replaceAll('\u00a0', ' ')
	expect(text).toContain('The pool needs 0.000001 USDC more backing')
	expect(text).toContain('REP backs 12 USDC of 12.000001 USDC in use')
	expect(text).toContain('The minimum brings your total to 1 USDC')
	expect(text).toContain(copy.largerReportRequired)
	const suggestion = [...(section?.querySelectorAll('button') ?? [])].find(button => button.textContent === copy.useSuggestedTotal)
	if (!suggestion) throw new Error('Missing suggestion')
	await act(() => suggestion.click())
	expect([...(section?.querySelectorAll('input') ?? [])].find(field => field.labels?.[0]?.textContent === copy.newCommitment)?.value).toBe('1')
	expect([...(section?.querySelectorAll('button') ?? [])].find(button => button.textContent === copy.setCommitment)?.disabled).toBe(true)
})

async function openStressPanel(container: HTMLElement) {
	const disclosure = [...container.querySelectorAll('details')].find(item => item.querySelector('summary')?.textContent === copy.stressTitle)
	if (!disclosure) throw new Error('Missing stress scenarios')
	await act(() => {
		disclosure.open = true
		disclosure.dispatchEvent(new Event('toggle'))
	})
	return disclosure
}

test('Capital reads scenarios only on demand and distinguishes preventive REP deposits from additional commitments', async () => {
	const snapshot = capitalSnapshot({ demandRawCollateral: 16n * unit, oracleExposureLimitRawCollateral: 20n * unit })
	const transport = capitalClient(snapshot)
	const stressedBacking = ([price]: readonly bigint[]) => {
		if (price === 8n * unit) return 7n * unit
		if (price === 4n * unit) return 14n * unit
		return 20n * unit
	}
	transport.setRead('healthyCommitment', stressedBacking, index)
	transport.setRead('healthyCommitmentForNewDemand', (args: readonly bigint[]) => stressedBacking(args) - 2n * unit, index)
	transport.install()
	const view = lifecycle.trackRendered(await renderIntoDocument(<Harness snapshot={snapshot} />))
	expect(transport.reads).toHaveLength(0)
	const draft = () => [...view.container.querySelectorAll('input')].map(field => field.value)
	const before = draft()
	const panel = await openStressPanel(view.container)
	const text = () => panel.textContent?.replaceAll('\u00a0', ' ')
	const choose = async (label: string) => {
		const button = [...panel.querySelectorAll('button')].find(item => item.textContent === label)
		if (!button) throw new Error('Missing scenario')
		await act(() => button.click())
		expect(button.getAttribute('aria-pressed')).toBe('true')
	}
	await waitFor(() => expect(text()).toContain(copy.stressDeposit))
	expect(text()).toContain('2.00 WETH')
	expect(text()).toContain('10 WETH')
	expect(text()).not.toContain(copy.largerReportRequired)
	await choose('75%')
	expect(text()).toContain(copy.stressIncrease(true))
	expect(text()).toContain(copy.largerReportRequired)
	await choose('40%')
	expect(text()).toContain(copy.stressCovered)
	expect(text()).toContain(copy.stressLimits)
	await choose('30%')
	expect(text()).toContain(copy.stressCovered)
	expect(text()).toContain('2.00 WETH')
	expect(text()).not.toContain(copy.stressExtraRep)
	expect(transport.reads).toHaveLength(10)
	expect(transport.reads.every(read => read.blockNumber === snapshot.blockNumber)).toBe(true)
	expect(draft()).toEqual(before)
	await act(() => render(<Harness snapshot={{ ...snapshot, priceValid: false }} />, view.container))
	expect(text()).toContain(copy.stressPriceRequired)
	expect(text()).not.toContain(copy.stressCovered)
})

test('failed stress reads are isolated from the commitment form and retry against the latest snapshot', async () => {
	const snapshot = capitalSnapshot()
	const transport = capitalClient(snapshot)
	transport.setRead('healthyCommitment', 12n * unit, index)
	transport.setRead('healthyCommitmentForNewDemand', 13n * unit, index)
	transport.install()
	const view = lifecycle.trackRendered(await renderIntoDocument(<Harness snapshot={snapshot} />))
	const panel = await openStressPanel(view.container)
	await waitFor(() => expect(panel.textContent).toContain(copy.stressUnavailable))
	expect([...view.container.querySelectorAll('input')].find(field => field.labels?.[0]?.textContent === copy.newCommitment)?.disabled).toBe(false)
	transport.setRead('healthyCommitmentForNewDemand', 10n * unit, index)
	await act(() => panel.querySelector('button')?.click())
	await waitFor(() => expect(panel.textContent).toContain(copy.stressCovered))
	const latest = { ...snapshot, blockNumber: 11n }
	transport.setSnapshot(latest)
	const delayed = createDeferred<bigint>()
	transport.setRead('healthyCommitment', delayed.promise, index)
	transport.setRead('healthyCommitmentForNewDemand', 8n * unit, index)
	await act(() => render(<Harness snapshot={latest} />, view.container))
	await waitFor(() => expect(transport.reads.at(-1)?.blockNumber).toBe(11n))
	expect(panel.textContent).toContain('block 10')
	expect(panel.textContent).not.toContain(copy.stressCovered)
	expect(panel.querySelector('[aria-live="polite"]')?.textContent).toContain('Updating')
	await act(() => delayed.resolve(9n * unit))
	await waitFor(() => expect(panel.textContent).toContain(copy.stressDeposit))
	expect(panel.textContent).toContain('block 11')
	const newer = { ...latest, blockNumber: 12n }
	transport.setSnapshot(newer)
	transport.setRead('healthyCommitment', 7n * unit, index)
	await act(() => render(<Harness snapshot={newer} />, view.container))
	await waitFor(() => expect(panel.textContent).toContain(copy.stressUnavailable))
	expect(panel.textContent).toContain('block 11')
	expect(panel.textContent).not.toContain(copy.stressDeposit)
	transport.setRead('healthyCommitment', 9n * unit, index)
	await act(() => panel.querySelector('button')?.click())
	await waitFor(() => expect(panel.textContent).toContain('block 12'))
	expect(panel.textContent).toContain(copy.stressDeposit)
	await act(() => {
		panel.open = false
		panel.dispatchEvent(new Event('toggle'))
	})
	await act(() => render(<Harness snapshot={{ ...newer, blockNumber: 13n }} />, view.container))
	expect(transport.reads.at(-1)?.blockNumber).toBe(12n)
})

test('public scenarios omit personal guidance and available REP can cover the suggested increase without another deposit', async () => {
	const base = capitalSnapshot()
	const snapshot = capitalSnapshot({ demandRawCollateral: 17n * unit, ownerPrincipalAttoRep: 75n * unit, ownerAccount: { ...base.ownerAccount, freeAttoRep: 45n * unit } })
	const transport = capitalClient(snapshot)
	transport.setRead('healthyCommitment', 12n * unit, index)
	transport.setRead('healthyCommitmentForNewDemand', 11n * unit, index)
	transport.install()
	const view = lifecycle.trackRendered(await renderIntoDocument(<Harness snapshot={snapshot} positionMode='none' />))
	const panel = await openStressPanel(view.container)
	await waitFor(() => expect(panel.textContent).toContain(copy.stressGap))
	expect(panel.textContent).not.toContain(copy.stressPlan(50))
	await act(() => render(<Harness snapshot={snapshot} />, view.container))
	const personal = await openStressPanel(view.container)
	await waitFor(() => expect(personal.textContent).toContain(copy.stressIncrease(false)))
	expect(personal.textContent).not.toContain(copy.stressIncrease(true))
})

test('reserve facts distinguish sale capacity, show the owner tradeoff and disappear on price expiry', async () => {
	const base = capitalSnapshot()
	const snapshot = capitalSnapshot({
		securityMultiplierBps: 10_000n,
		reservePrice: 4n * unit,
		ownerPrincipalAttoRep: 60n * unit,
		positions: base.positions.map(position => ({ ...position, rep: 60n * unit, maxHealthyPrice: 6n * unit })),
		reserveActiveRawCollateral: 14n * unit,
		availableMintCapacityRawCollateral: 4n * unit,
	})
	const view = lifecycle.trackRendered(await renderIntoDocument(<Harness snapshot={snapshot} />))
	const text = () => view.container.textContent?.replaceAll('\u00a0', ' ')
	expect(text()).toContain(copy.reserveIncrease('5 WETH'))
	expect(text()).toContain(copy.reserveTradeoff('50', '60'))
	expect(text()).toContain(copy.reserveCapacity)
	const useSuggestion = [...view.container.querySelectorAll('button')].find(button => button.textContent === copy.useSuggestedTotal)
	if (!useSuggestion) throw new Error('Missing reserve suggestion')
	await act(() => useSuggestion.click())
	expect(text()).toContain(copy.reserveWithdrawal)
	expect(text()).toContain(copy.increaseCommitment)
	await act(() => render(<Harness snapshot={snapshot} positionMode='other' />, view.container))
	expect(text()).not.toContain(copy.useSuggestedTotal)
	await act(() => render(<Harness snapshot={{ ...snapshot, priceValid: false }} />, view.container))
	expect(text()).toContain(copy.reserveStale)
	expect(text()).not.toContain(copy.reserveCapacity)
	expect(text()).not.toContain(copy.useSuggestedTotal)
})
