import { signal, type Signal } from '@preact/signals'

type RateAlert = 'earnings_preview_degraded' | 'question_duplicate_check_unavailable'
type FlowAlert =
	| RateAlert
	| 'confirmed_pair_missing_from_discovery'
	| 'liquidation_timing_unavailable'
	| 'created_oracle_report_missing'
	| 'confirmed_report_missing_deposit'
	| 'transaction_tracking_persistence_failed'
	| 'trade_settings_persistence_mismatch'
	| 'rep_migration_balance_unknown'
	| 'oracle_refund_status_unknown'
type PersistentWarning = keyof typeof import('../copy/app.js').flowWarnings

const windowNotices = new WeakMap<Window, Signal<readonly PersistentWarning[]>>()

function currentNotices() {
	const existing = windowNotices.get(window)
	if (existing !== undefined) return existing
	const notices = signal<readonly PersistentWarning[]>([])
	windowNotices.set(window, notices)
	return notices
}

const activityAlertSent = new WeakSet<Window>()

/** Only the fixed alert code leaves the app. A static host can opt into a same-origin collector via meta[name=zoltar-alert-endpoint]. */
export function emitFlowAlert(code: FlowAlert) {
	if (typeof window === 'undefined') return
	if (code === 'transaction_tracking_persistence_failed') {
		if (activityAlertSent.has(window)) return
		activityAlertSent.add(window)
	}
	console.warn('[flow-alert]', code)
	window.dispatchEvent(new CustomEvent('zoltar:flow-alert', { detail: code }))
	const endpoint = document.querySelector<HTMLMetaElement>('meta[name="zoltar-alert-endpoint"]')?.content
	if (!endpoint) return
	try {
		const url = new URL(endpoint, window.location.origin)
		if (url.origin !== window.location.origin) return
		void fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }), credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', keepalive: true })
			.then(response => {
				if (!response.ok) console.warn('[flow-alert] delivery failed', code)
			})
			.catch(() => console.warn('[flow-alert] delivery failed', code))
	} catch (error) {
		console.warn(error instanceof TypeError ? '[flow-alert] invalid endpoint' : '[flow-alert] delivery failed', code)
	}
}

export function showFlowWarning(code: PersistentWarning) {
	if (typeof window === 'undefined') return
	const notices = currentNotices()
	if (!notices.peek().includes(code)) notices.value = [...notices.peek(), code]
}

export function dismissFlowWarning(code: PersistentWarning) {
	const notices = currentNotices()
	if (notices.peek().includes(code)) notices.value = notices.peek().filter(item => item !== code)
}

export function useFlowWarnings() {
	return currentNotices().value
}

const observationWindowMs = 10 * 60_000
type Observation = { at: number; failed: boolean }
type ReadWindow = { samples: Observation[]; alertedAt?: number }
const observations = new WeakMap<Window, Map<RateAlert, ReadWindow>>()

/** Count completed, current reads in this tab. Send only the code, at most once per ten minutes. */
export function recordFlowRead(code: RateAlert, outcome: 'available' | 'unavailable') {
	if (typeof window === 'undefined') return
	const now = Date.now()
	const rates = observations.get(window) ?? new Map<RateAlert, ReadWindow>()
	observations.set(window, rates)
	const rate = rates.get(code) ?? { samples: [] }
	rates.set(code, rate)
	rate.samples = rate.samples.filter(sample => sample.at > now - observationWindowMs)
	rate.samples.push({ at: now, failed: outcome === 'unavailable' })
	if (rate.alertedAt !== undefined && now - rate.alertedAt < observationWindowMs) return
	const failures = rate.samples.filter(sample => sample.failed).length
	if (failures >= 5 && failures * 20 > rate.samples.length) {
		rate.alertedAt = now
		emitFlowAlert(code)
	}
}
