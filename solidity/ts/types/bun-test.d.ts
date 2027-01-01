declare module 'bun:test' {
	type TestCallback = () => void | Promise<void>
	/** Bun spreads an array row over the callback parameters and passes any other row as one argument. */
	type Each = {
		<Row extends readonly [unknown, ...unknown[]]>(cases: readonly Row[]): (label: string, fn: (...row: [...Row]) => void | Promise<void>) => void
		<TestCase>(cases: readonly TestCase[]): (label: string, fn: (testCase: TestCase) => void | Promise<void>) => void
	}
	type TestFunction = {
		(label: string, fn: TestCallback): void
		skipIf: (condition: boolean) => (label: string, fn: TestCallback) => void
		each: Each
	}

	export const describe: (label: string, fn: TestCallback) => void
	export const test: TestFunction
	export const beforeAll: (fn: () => void | Promise<void>) => void
	export const beforeEach: (fn: () => void | Promise<void>) => void
	export const afterAll: (fn: () => void | Promise<void>) => void
	export const setDefaultTimeout: (milliseconds: number) => void
}
