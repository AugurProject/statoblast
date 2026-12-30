/**
 * Removes ever smaller chunks of a failing trace while it keeps failing. `reproduce` returns the trace to continue with
 * (the candidate, or its failing prefix), or undefined when the candidate no longer fails the same way.
 */
export async function shrinkTrace<T>(trace: readonly T[], reproduce: (candidate: T[]) => Promise<readonly T[] | undefined>, mayContinue: (attempts: number) => boolean) {
	let current = trace
	let attempts = 0
	for (let chunk = Math.max(1, Math.floor(current.length / 2)); chunk >= 1 && mayContinue(attempts); chunk = Math.floor(chunk / 2)) {
		for (let start = 0; start < current.length && mayContinue(attempts); ) {
			attempts++
			const reduced = await reproduce([...current.slice(0, start), ...current.slice(start + chunk)])
			if (reduced === undefined) start += chunk
			else current = reduced
		}
	}
	return current
}
