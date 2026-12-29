import { expect, test } from 'bun:test'
import { createClaimLedgerCompilerSources, loadContractSources, claimLedgerSourcePath, settlementStateSourcePath } from '../compile'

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
