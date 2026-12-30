import { expect, test } from 'bun:test'
import { claimLedgerSourcePath } from '../../solidity/ts/compile.ts'
import { claimLedgerDifferences, readClaimLedger } from './check-claim-ledger-artifact.mts'

const output = (contract: unknown) => ({ contracts: { [claimLedgerSourcePath]: { SecurityPoolClaimLedger: contract } } })
const contract = { abi: [{ type: 'constructor', inputs: [] }], evm: { bytecode: { object: '6001' }, deployedBytecode: { object: '6002' } } }

test('reports each published claim ledger field that differs from the isolated compilation', () => {
	const compiled = readClaimLedger(output(contract), 'compiled')
	expect(claimLedgerDifferences(compiled, readClaimLedger(output(structuredClone(contract)), 'published'))).toEqual([])
	// Generation reorders the keys of an ABI entry.
	expect(claimLedgerDifferences(compiled, readClaimLedger(output({ ...contract, abi: [{ inputs: [], type: 'constructor' }] }), 'published'))).toEqual([])
	const stale = { abi: [], evm: { bytecode: { object: '6001' }, deployedBytecode: { object: '6003' } } }
	expect(claimLedgerDifferences(compiled, readClaimLedger(output(stale), 'published'))).toEqual(['abi', 'deployedBytecode'])
})

test('a missing claim ledger or bytecode fails instead of comparing nothing', () => {
	expect(() => readClaimLedger({}, 'published')).toThrow('published has no SecurityPoolClaimLedger')
	expect(() => readClaimLedger(output({ abi: [], evm: { bytecode: { object: '6001' } } }), 'published')).toThrow('deployedBytecode')
})
