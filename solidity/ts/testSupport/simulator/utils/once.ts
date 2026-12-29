/** Derives a value on first use and returns the same value afterwards. Use it only where every input is fixed for the process, such as compiled bytecode. */
export function once<T>(derive: () => T) {
	let derived: { readonly value: T } | undefined
	return () => (derived ??= { value: derive() }).value
}
