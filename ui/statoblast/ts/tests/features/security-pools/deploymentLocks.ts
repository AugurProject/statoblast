/** Serialize deployment claims and receipts as a browser with Web Locks would. */
export function installDeploymentLocks() {
	let active: Promise<unknown> = Promise.resolve()
	Object.defineProperty(window.navigator, 'locks', {
		configurable: true,
		value: {
			request: (_name: string, callback: () => unknown) => {
				const next = active.then(callback)
				active = next.catch(() => undefined)
				return next
			},
		},
	})
}
