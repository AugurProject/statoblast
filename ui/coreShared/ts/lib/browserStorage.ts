import { signal } from '@preact/signals'

export const storageWarnings = signal<readonly string[]>([])

export function dismissStorageWarning(message: string) {
	const current = storageWarnings.peek()
	if (current.includes(message)) storageWarnings.value = current.filter(item => item !== message)
}

export function warnAboutStorage(message: string) {
	if (!storageWarnings.peek().includes(message)) storageWarnings.value = [...storageWarnings.peek(), message]
}

export type BrowserStorageName = 'localStorage' | 'sessionStorage'

export function getBrowserStorage(storageName: BrowserStorageName) {
	if (typeof window === 'undefined') return undefined
	try {
		return window[storageName]
	} catch (error) {
		if (!(error instanceof DOMException)) throw error
		return undefined
	}
}
