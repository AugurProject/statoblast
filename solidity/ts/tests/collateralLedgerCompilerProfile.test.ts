import solc from 'solc'
import { promises as fs } from 'node:fs'
import { isObjectRecord } from '@zoltar/core-shared/validation/guards'
import { expect, test } from 'bun:test'
import { createCollateralLedgerCompilerSources, loadContractSources, mainCompilerSettings, collateralLedgerSourcePath, settlementStateSourcePath } from '../compile'

test('settlement compilation excludes unrelated sources and is stable across Zoltar edits', async () => {
	const sources = await loadContractSources()
	const original = createCollateralLedgerCompilerSources(sources)
	expect(original.has(collateralLedgerSourcePath)).toBe(true)
	expect(original.has(settlementStateSourcePath)).toBe(true)
	expect(original.has('contracts/Zoltar.sol')).toBe(false)
	const modified = new Map(sources)
	modified.set('contracts/Zoltar.sol', 'invalid unrelated source')
	expect(createCollateralLedgerCompilerSources(modified)).toEqual(original)
})

test('settlement source collection follows aliased and cyclic imports, ignoring import text in comments', () => {
	const directory = 'contracts/statoblast/securityPool/settlement/'
	const sources = new Map([
		[collateralLedgerSourcePath, `pragma solidity 0.8.39; import {Dependency as Alias} from './Dependency.sol'; /* import './Missing.sol'; */ contract SecurityPoolCollateralLedger {}`],
		[`${directory}Dependency.sol`, `pragma solidity 0.8.39; import './SecurityPoolCollateralLedger.sol'; contract Dependency {}`],
		['unrelated.sol', 'invalid unrelated source'],
	])
	expect([...createCollateralLedgerCompilerSources(sources).keys()]).toEqual([`${directory}Dependency.sol`, collateralLedgerSourcePath])
	sources.delete(`${directory}Dependency.sol`)
	expect(() => createCollateralLedgerCompilerSources(sources)).toThrow('compilation error')
	expect(() => createCollateralLedgerCompilerSources(new Map())).toThrow(`Missing ${collateralLedgerSourcePath}`)
})

test('isolated collateral state reproduces the published artifacts', async () => {
	const sources = createCollateralLedgerCompilerSources(await loadContractSources())
	const output: unknown = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', settings: mainCompilerSettings, sources: Object.fromEntries([...sources].map(([sourcePath, content]) => [sourcePath, { content }])) })))
	const artifact: unknown = JSON.parse(await fs.readFile('solidity/artifacts/Contracts.json', 'utf8'))
	if (!isObjectRecord(output) || !isObjectRecord(output['contracts']) || !isObjectRecord(artifact) || !isObjectRecord(artifact['contracts'])) throw new Error('Missing compiled contracts')
	for (const { sourcePath, name } of [{ sourcePath: collateralLedgerSourcePath, name: 'SecurityPoolCollateralLedger' }]) {
		const compiledFile = output['contracts'][sourcePath]
		const publishedFile = artifact['contracts'][sourcePath]
		if (!isObjectRecord(compiledFile) || !isObjectRecord(publishedFile)) throw new Error(`Missing ${sourcePath}`)
		const compiled = compiledFile[name]
		const published = publishedFile[name]
		if (!isObjectRecord(compiled) || !isObjectRecord(published) || !isObjectRecord(compiled['evm']) || !isObjectRecord(published['evm'])) throw new Error(`Missing ${name}`)
		expect(compiled['abi']).toEqual(published['abi'])
		for (const section of ['bytecode', 'deployedBytecode']) {
			const expected = compiled['evm'][section]
			const actual = published['evm'][section]
			if (!isObjectRecord(expected) || !isObjectRecord(actual)) throw new Error(`Missing ${name} ${section}`)
			expect(expected['object']).toBe(actual['object'])
		}
	}
})
