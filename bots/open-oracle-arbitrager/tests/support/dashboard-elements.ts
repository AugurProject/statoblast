import type { BrowserWindow, Element } from 'happy-dom'
import { waitFor } from '../../../shared/tests/support/wait-for.ts'

export function element<T extends Element>(window: BrowserWindow, id: string, elementConstructor: { new (): T }): T {
	const found = window.document.getElementById(id)
	if (!(found instanceof elementConstructor)) throw new Error(`Missing dashboard element ${id}`)
	return found
}

export async function operatorDialogText(window: BrowserWindow) {
	await waitFor(() => window.document.querySelector('.operator-confirm-dialog') !== null, 'the operator confirmation dialog')
	return window.document.querySelector('.operator-confirm-dialog')?.textContent ?? ''
}

export async function acceptOperatorDialog(window: BrowserWindow, phrase?: string) {
	await operatorDialogText(window)
	if (phrase !== undefined) {
		const input = element(window, 'operator-confirm-phrase', window.HTMLInputElement)
		input.value = phrase
		input.dispatchEvent(new window.Event('input', { bubbles: true }))
	}
	const confirm = element(window, 'operator-confirm-submit', window.HTMLButtonElement)
	await waitFor(() => !confirm.disabled, 'the operator confirmation to unlock')
	confirm.click()
}
