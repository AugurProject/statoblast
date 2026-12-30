/** Polls until the condition holds. Throws the description when it never does, so a stalled test names what it was waiting for. */
export async function waitFor(condition: () => boolean | Promise<boolean>, description: string, timeoutMilliseconds = 2_000) {
	const deadline = Date.now() + timeoutMilliseconds
	while (!(await condition())) {
		if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${description}`)
		await Bun.sleep(5)
	}
}
