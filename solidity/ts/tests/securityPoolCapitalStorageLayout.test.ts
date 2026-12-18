import { expect, test } from 'bun:test'
import { getContractOutput, loadContractsJson, normalizeStorageLayout } from './contractArtifactHelpers'

test('the capital custody ledger and lifecycle delegate use only their shared state layout', () => {
	const artifacts = loadContractsJson(import.meta.dir)
	const layout = (name: string) => normalizeStorageLayout(getContractOutput(artifacts, `contracts/statoblast/securityPool/capital/${name}.sol`, name))
	const shared = layout('SecurityPoolCapitalState')
	expect(shared.length).toBeGreaterThan(0)
	// Compare nested mapping and struct members as well as top-level slots and packing.
	expect(layout('SecurityPoolUnderwriterLedger')).toEqual(shared)
	expect(layout('SecurityPoolUnderwriterOperationsDelegate')).toEqual(shared)
})
