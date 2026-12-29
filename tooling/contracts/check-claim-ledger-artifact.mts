import { promises as fs } from 'node:fs'
import { createRequire } from 'node:module'
import * as path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { isPlainRecord } from '@zoltar/core-shared/validation/guards'
import { claimLedgerSourcePath, createClaimLedgerCompilerSources, loadContractSources, mainCompilerSettings } from '../../solidity/ts/compile.ts'
import { repositoryRoot } from '../repo/root.mts'

const contractName = 'SecurityPoolClaimLedger'

/** The fields of a compiled contract that its isolated compiler profile determines. */
export function readClaimLedger(output: unknown, label: string) {
	const contracts = isPlainRecord(output) ? output['contracts'] : undefined
	const file = isPlainRecord(contracts) ? contracts[claimLedgerSourcePath] : undefined
	const contract = isPlainRecord(file) ? file[contractName] : undefined
	const evm = isPlainRecord(contract) ? contract['evm'] : undefined
	if (!isPlainRecord(contract) || !isPlainRecord(evm)) throw new Error(`${label} has no ${contractName}`)
	const bytecode = (section: string) => {
		const value = evm[section]
		if (!isPlainRecord(value) || typeof value['object'] !== 'string') throw new Error(`${label} has no ${contractName} ${section}`)
		return value['object']
	}
	return { abi: contract['abi'], bytecode: bytecode('bytecode'), deployedBytecode: bytecode('deployedBytecode') }
}

export function claimLedgerDifferences(compiled: ReturnType<typeof readClaimLedger>, published: ReturnType<typeof readClaimLedger>) {
	return (['abi', 'bytecode', 'deployedBytecode'] as const).filter(field => !isDeepStrictEqual(compiled[field], published[field]))
}

/** Compiles the claim ledger on its own, without unrelated sources, and compares the result with the published artifact. */
async function checkClaimLedgerArtifact() {
	const sources = createClaimLedgerCompilerSources(await loadContractSources())
	const solc: { compile(input: string): string } = createRequire(path.join(repositoryRoot, 'solidity/package.json'))('solc')
	const input = { language: 'Solidity', settings: mainCompilerSettings, sources: Object.fromEntries([...sources].map(([sourcePath, content]) => [sourcePath, { content }])) }
	const compiled = readClaimLedger(JSON.parse(solc.compile(JSON.stringify(input))), 'The isolated compilation')
	const published = readClaimLedger(JSON.parse(await fs.readFile(path.join(repositoryRoot, 'solidity/artifacts/Contracts.json'), 'utf8')), 'solidity/artifacts/Contracts.json')
	const differences = claimLedgerDifferences(compiled, published)
	if (differences.length > 0) throw new Error(`The published ${contractName} differs from its isolated compilation in: ${differences.join(', ')}. Run bun run generate.`)
	console.log(`The published ${contractName} matches its isolated compilation.`)
}

if (import.meta.main) await checkClaimLedgerArtifact()
