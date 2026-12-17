import solc from 'solc'
import { promises as fs } from 'node:fs'
import { isObjectRecord } from '@zoltar/core-shared/validation/guards'
import { expect, test } from 'bun:test'
import { createClaimLedgerCompilerSources, loadContractSources, mainCompilerSettings, claimLedgerSourcePath, settlementStateSourcePath } from '../compile'

test('settlement compilation excludes unrelated sources and is stable across Zoltar edits', async () => {
	const sources = await loadContractSources()
	const original = createClaimLedgerCompilerSources(sources)
	expect(original.has(claimLedgerSourcePath)).toBe(true)
	expect(original.has(settlementStateSourcePath)).toBe(true)
	expect(original.has('contracts/Zoltar.sol')).toBe(false)
	const modified = new Map(sources)
	modified.set('contracts/Zoltar.sol', 'invalid unrelated source')
	expect(createClaimLedgerCompilerSources(modified)).toEqual(original)
})

test('settlement source collection follows aliased and cyclic imports, ignoring import text in comments', () => {
	const directory = 'contracts/statoblast/securityPool/settlement/'
	const sources = new Map([
		[claimLedgerSourcePath, `pragma solidity 0.8.39; import {Dependency as Alias} from './Dependency.sol'; /* import './Missing.sol'; */ contract SecurityPoolClaimLedger {}`],
		[`${directory}Dependency.sol`, `pragma solidity 0.8.39; import './SecurityPoolClaimLedger.sol'; contract Dependency {}`],
		['unrelated.sol', 'invalid unrelated source'],
	])
	expect([...createClaimLedgerCompilerSources(sources).keys()]).toEqual([`${directory}Dependency.sol`, claimLedgerSourcePath])
	sources.delete(`${directory}Dependency.sol`)
	expect(() => createClaimLedgerCompilerSources(sources)).toThrow('compilation error')
	expect(() => createClaimLedgerCompilerSources(new Map())).toThrow(`Missing ${claimLedgerSourcePath}`)
})

test('isolated collateral state reproduces the published artifacts', async () => {
	const sources = createClaimLedgerCompilerSources(await loadContractSources())
	const output: unknown = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', settings: mainCompilerSettings, sources: Object.fromEntries([...sources].map(([sourcePath, content]) => [sourcePath, { content }])) })))
	const artifact: unknown = JSON.parse(await fs.readFile('solidity/artifacts/Contracts.json', 'utf8'))
	if (!isObjectRecord(output) || !isObjectRecord(output['contracts']) || !isObjectRecord(artifact) || !isObjectRecord(artifact['contracts'])) throw new Error('Missing compiled contracts')
	for (const { sourcePath, name } of [{ sourcePath: claimLedgerSourcePath, name: 'SecurityPoolClaimLedger' }]) {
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
