import { expect, test } from 'bun:test'
import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isPlainRecord } from '@zoltar/core-shared/validation/guards'
import { requireRecord } from '../ci/workflow-definitions.ts'
import { repositoryRoot } from './root.mts'

const rootPackagePath = join(repositoryRoot, 'package.json')
const tradingPackagePath = join(repositoryRoot, 'ui', 'trading', 'package.json')
const sharedLibraryPackagePaths = ['ui/zoltarShared/package.json', 'ui/statoblastShared/package.json'] as const
const tevmPackagePaths = ['package.json', 'ui/coreShared/package.json', 'ui/zoltarShared/package.json', 'ui/statoblastShared/package.json', 'ui/zoltar/package.json', 'ui/statoblast/package.json', 'ui/trading/package.json', 'ui/openoracle/package.json'] as const
const pinnedTevmTransitives = ['@tevm/actions', '@tevm/node'] as const

test('Trading-owned compile and test commands explicitly generate Trading artifacts', async () => {
	const packageJson = JSON.parse(await readFile(rootPackagePath, 'utf8')) as { scripts?: Record<string, string> }
	const tradingPackageJson = JSON.parse(await readFile(tradingPackagePath, 'utf8')) as { scripts?: Record<string, string> }
	expect(packageJson.scripts?.['trading:compile']).toContain('bun ./tooling/ui/vendor.mts trading')
	expect(packageJson.scripts?.['trading:test']).toContain('bun ./tooling/ui/vendor.mts trading')
	expect(packageJson.scripts?.['tsc:app']).toStartWith('bun ./tooling/ui/vendor.mts trading')
	expect(packageJson.scripts?.['coverage:ui']).toContain('bun ./tooling/ui/vendor.mts trading')
	expect(packageJson.scripts?.['coverage:typescript']).toContain('bun ./tooling/ui/vendor.mts trading')
	expect(tradingPackageJson.scripts?.['test']).toStartWith('bun run generate')
	expect(tradingPackageJson.scripts?.['watch']).toStartWith('bun run generate')
})

test('shared-library public exports attribute Bun tests to TypeScript sources', async () => {
	for (const packagePath of sharedLibraryPackagePaths) {
		const packageDirectory = join(repositoryRoot, packagePath, '..')
		const manifest: unknown = JSON.parse(await readFile(join(repositoryRoot, packagePath), 'utf8'))
		const exports = requireRecord(requireRecord(manifest, packagePath)['exports'], `${packagePath} exports`)
		for (const [exportName, exportValue] of Object.entries(exports)) {
			const conditions = requireRecord(exportValue, `${packagePath} export ${exportName}`)
			expect(Object.keys(conditions).indexOf('bun')).toBeLessThan(Object.keys(conditions).indexOf('default'))
			const bunTarget = conditions['bun']
			const defaultTarget = conditions['default']
			expect(typeof bunTarget).toBe('string')
			expect(typeof defaultTarget).toBe('string')
			if (typeof bunTarget !== 'string' || typeof defaultTarget !== 'string') continue
			expect(bunTarget).toStartWith('./ts/')
			expect(defaultTarget).toStartWith('./js/')
			await access(join(packageDirectory, bunTarget))
		}
	}
})

test('every TEVM workspace pins the compatible release-candidate dependency cohort', async () => {
	for (const packagePath of tevmPackagePaths) {
		const parsed: unknown = JSON.parse(await readFile(join(repositoryRoot, packagePath), 'utf8'))
		expect(isPlainRecord(parsed)).toBe(true)
		if (!isPlainRecord(parsed)) throw new Error(`${packagePath} must contain a JSON object`)
		const dependencies = parsed['dependencies']
		if (!isPlainRecord(dependencies)) throw new Error(`${packagePath} must define dependencies`)
		expect(dependencies['tevm']).toBeUndefined()
		for (const name of ['@tevm/memory-client', '@tevm/common']) expect(dependencies[name]).toBe('1.0.0-rc.151')
		if (packagePath === 'package.json') {
			const overrides = parsed['overrides']
			if (!isPlainRecord(overrides)) throw new Error('Root package must define dependency overrides')
			for (const dependencyName of pinnedTevmTransitives) expect(overrides[dependencyName]).toBe('1.0.0-rc.151')
		} else {
			expect(parsed['overrides']).toBeUndefined()
		}
	}
	const lock = await readFile(join(repositoryRoot, 'bun.lock'), 'utf8')
	expect(lock).not.toContain('"tevm": [')
	expect(lock).not.toContain('"@tevm/server": [')
	expect(lock).toContain('"@tevm/actions": ["@tevm/actions@1.0.0-rc.151"')
	expect(lock).not.toContain('"@tevm/actions": ["@tevm/actions@1.0.0-rc.153"')
})
