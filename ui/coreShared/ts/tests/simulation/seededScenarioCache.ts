import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import * as process from 'node:process'

/** Repository-relative and ignored by Git; CI restores it between runs. Separate from the snapshots `ui:snapshots` prepares for browsers, so tests never change what a build ships. */
export const SEEDED_SCENARIO_CACHE_DIRECTORY = 'node_modules/.cache/zoltar-seeded-scenarios'

export type SeededScenario = {
	/** Holds one directory per key. */
	readonly directory: string
	/** Identifies the files the scenario was seeded from, so changed contracts or scenarios are never served old state. */
	readonly key: string
	readonly scenario: string
}

export async function readSeededScenario({ directory, key, scenario }: SeededScenario) {
	try {
		return await fs.readFile(path.join(directory, key, `${scenario}.json`), 'utf8')
	} catch (error) {
		if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return undefined
		throw error
	}
}

/** Tells the shard runner that this test file seeded a scenario live, so its time is not compared with runs that restored one. */
export async function recordReseededTestFile(recordPath = process.env['ZOLTAR_RESEEDED_TEST_FILES'] ?? '') {
	if (recordPath !== '') await fs.appendFile(recordPath, `${path.relative(process.cwd(), Bun.main)}\n`)
}

/** Saves the state and drops states seeded from other files. The rename keeps a parallel test process from reading a partial file. */
export async function writeSeededScenario({ directory, key, scenario }: SeededScenario, serialized: string) {
	const target = path.join(directory, key)
	await fs.mkdir(target, { recursive: true })
	const temporaryPath = path.join(target, `${scenario}.${process.pid.toString()}.tmp`)
	await fs.writeFile(temporaryPath, serialized)
	await fs.rename(temporaryPath, path.join(target, `${scenario}.json`))
	const others = (await fs.readdir(directory)).filter(entry => entry !== key)
	await Promise.all(others.map(entry => fs.rm(path.join(directory, entry), { recursive: true, force: true })))
}
