/// <reference types="bun-types" />

import { afterEach, describe, expect, test } from 'bun:test'
import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { readSeededScenario, recordReseededTestFile, writeSeededScenario } from './seededScenarioCache.js'

const temporaryDirectories: string[] = []

async function createDirectory() {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'seeded-scenarios-'))
	temporaryDirectories.push(directory)
	return directory
}

afterEach(async () => {
	await Promise.all(temporaryDirectories.splice(0).map(directory => fs.rm(directory, { recursive: true, force: true })))
})

describe('seeded scenario cache', () => {
	test('returns a saved state only for the scenario and sources it was seeded from', async () => {
		const directory = await createDirectory()
		const saved = { directory, key: 'sources-1', scenario: 'deployed' }
		expect(await readSeededScenario(saved)).toBeUndefined()
		await writeSeededScenario(saved, 'state')
		expect(await readSeededScenario(saved)).toBe('state')
		expect(await readSeededScenario({ ...saved, scenario: 'baseline' })).toBeUndefined()
		expect(await readSeededScenario({ ...saved, key: 'sources-2' })).toBeUndefined()
	})

	test('keeps every scenario of the current sources and drops states from older ones', async () => {
		const directory = await createDirectory()
		const current = { directory, key: 'sources-2' }
		await writeSeededScenario({ directory, key: 'sources-1', scenario: 'deployed' }, 'old')
		await Promise.all([writeSeededScenario({ ...current, scenario: 'baseline' }, 'first'), writeSeededScenario({ ...current, scenario: 'deployed' }, 'second')])
		expect(await fs.readdir(directory)).toEqual(['sources-2'])
		expect((await fs.readdir(path.join(directory, 'sources-2'))).sort()).toEqual(['baseline.json', 'deployed.json'])
	})

	test('records the running test file for the shard runner, and nothing outside one', async () => {
		const recordPath = path.join(await createDirectory(), 'reseeded.txt')
		await recordReseededTestFile(recordPath)
		expect(await fs.readFile(recordPath, 'utf8')).toBe('ui/coreShared/ts/tests/simulation/seededScenarioCache.test.ts\n')
		await recordReseededTestFile('')
	})
})
