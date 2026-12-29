import { withFakeClock } from '../testUtils/fakeClock.js'
import { expect, spyOn, test } from 'bun:test'
import { act } from 'preact/test-utils'
import { ProtocolAppFrame } from '../../app/components/ProtocolAppFrame.js'
import { dismissFlowWarning, emitFlowAlert, recordFlowRead, showFlowWarning } from '../../lib/flowAlerts.js'
import { installDomTestLifecycle } from '../testUtils/domTestLifecycle.js'
import { renderIntoDocument } from '../testUtils/renderIntoDocument.js'

const lifecycle = installDomTestLifecycle()

test('alerts only deliver fixed codes to an explicitly configured same-origin collector', () => {
	const send = spyOn(globalThis, 'fetch').mockResolvedValue(new Response())
	try {
		const code = 'oracle_refund_status_unknown'
		emitFlowAlert(code)
		const meta = document.createElement('meta')
		meta.name = 'zoltar-alert-endpoint'
		meta.content = 'https://other.invalid/collector'
		document.head.append(meta)
		emitFlowAlert(code)
		expect(send).not.toHaveBeenCalled()
		meta.content = '/alerts'
		emitFlowAlert(code)
		expect(send).toHaveBeenCalledWith(new URL('/alerts', window.location.origin), expect.objectContaining({ method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', body: JSON.stringify({ code }) }))
	} finally {
		send.mockRestore()
	}
})

test('the shared shell announces each recovery action once and permits dismissal', async () => {
	const codes = ['transaction_tracking_persistence_failed', 'trade_settings_persistence_mismatch', 'confirmed_report_missing_deposit', 'favorites_unsaved'] as const
	for (const code of codes) dismissFlowWarning(code)
	const view = lifecycle.trackRendered(
		await renderIntoDocument(
			<ProtocolAppFrame accountAddress={undefined} currentBlockNumber={undefined} currentTimestamp={undefined} header={undefined} heading={undefined} notices={undefined} routeContentDisabled={false} transactionRouteKey='zoltar'>
				<p>Page</p>
			</ProtocolAppFrame>,
		),
	)
	for (const code of codes) {
		await act(() => {
			showFlowWarning(code)
			showFlowWarning(code)
		})
	}
	const messages = () => [...view.container.querySelectorAll('[role="alert"]')]
	expect(messages().map(message => message.textContent)).toEqual([expect.stringContaining('Check your wallet'), expect.stringContaining('slippage and expiry'), expect.stringContaining('Locate deposits'), expect.stringContaining('favorites or labels')])
	for (const message of messages()) await act(() => message.querySelector('button')?.click())
	expect(messages()).toHaveLength(0)
})

test('read alerts need five failures above five percent in a rolling ten-minute window', async () => {
	await withFakeClock(async ({ advance }) => {
		const alerts: unknown[] = []
		window.addEventListener('zoltar:flow-alert', event => {
			if (event instanceof CustomEvent) alerts.push(event.detail)
		})
		const code = 'earnings_preview_degraded'
		for (let i = 0; i < 95; i++) recordFlowRead(code, 'available')
		for (let i = 0; i < 5; i++) recordFlowRead(code, 'unavailable')
		expect(alerts).toEqual([])
		recordFlowRead(code, 'unavailable')
		recordFlowRead(code, 'unavailable')
		expect(alerts).toEqual([code])
		await advance(600000)
		for (let i = 0; i < 4; i++) recordFlowRead(code, 'unavailable')
		expect(alerts).toEqual([code])
		recordFlowRead(code, 'unavailable')
		expect(alerts).toEqual([code, code])
	})
})
