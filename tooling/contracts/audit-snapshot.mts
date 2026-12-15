import { isPlainRecord } from '@zoltar/core-shared/validation/guards'
import { compileContractSources } from '../../solidity/ts/compile.ts'
import { normalizeStorageLayout } from './contract-safety.ts'

type Declaration = { owner: string; signature: string; visibility: string; header: string; body: string | undefined }
type Contract = { abi: string[]; events: string[]; storage: unknown[]; creation: string; runtime: string; immutables: string[]; bases: string[] }

function record(value: unknown) {
	if (!isPlainRecord(value)) throw new Error('Missing Solidity AST node')
	return value
}

function nodes(value: unknown) {
	if (!Array.isArray(value)) throw new Error('Missing Solidity AST node list')
	return value.map(record)
}

function span(node: Record<string, unknown>) {
	const [start, length] = String(node['src']).split(':').map(Number)
	if (start === undefined || length === undefined || !Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < 0 || length < 0) throw new Error('Invalid Solidity source span')
	return { start, end: start + length }
}

// Solidity source ranges are UTF-8 bytes. Slicing strings would shift every
// declaration after a non-ASCII comment or literal.
function declarations(source: Buffer, owner: string, members: Record<string, unknown>[]) {
	const entries: Declaration[] = []
	for (const node of members) {
		const modifier = node['nodeType'] === 'ModifierDefinition'
		if (!modifier && node['nodeType'] !== 'FunctionDefinition') continue
		const parameters = nodes(record(node['parameters'])['parameters']).map(parameter => record(parameter['typeDescriptions'])['typeString'])
		const name = node['name'] || node['kind']
		const signature = `${modifier ? 'modifier ' : ''}${name}(${parameters.join(', ')})`
		const body = node['body'] ? span(record(node['body'])) : undefined
		const range = span(node)
		entries.push({
			owner,
			signature,
			visibility: String(node['visibility']),
			header: source.toString('utf8', range.start, body?.start ?? range.end).trimEnd(),
			body: body && source.toString('utf8', body.start, body.end),
		})
	}
	return entries
}

export function compileSnapshot(sources: Map<string, string>) {
	const result = compileContractSources(sources, { includeAst: true })
	const contracts = new Map<string, Contract>()
	const functions: Declaration[] = []
	const metadata = record(result.sources)
	for (const [path, content] of sources) {
		const source = Buffer.from(content)
		const top = nodes(record(record(metadata[path])['ast'])['nodes'])
		functions.push(...declarations(source, path, top))
		for (const node of top) {
			if (node['nodeType'] !== 'ContractDefinition') continue
			const name = String(node['name'])
			const owner = `${path}:${name}`
			functions.push(...declarations(source, owner, nodes(node['nodes'])))
			const bases = nodes(node['baseContracts']).map(base => String(record(base['baseName'])['name']))
			const output = result.contracts?.[path]?.[name]
			// The production build excludes vendored OpenOracle dependencies from its published artifacts.
			if (!output && path.startsWith('contracts/statoblast/openOracle/openzeppelin/')) continue
			const creation = output?.evm?.bytecode?.object
			const runtime = output?.evm?.deployedBytecode?.object
			if (!output?.abi || creation === undefined || runtime === undefined) throw new Error(`Incomplete compiler output for ${owner}`)
			const abi = output.abi
			contracts.set(owner, {
				bases,
				creation,
				runtime,
				abi: abi
					.filter(item => item.type !== 'event')
					.map(item => JSON.stringify(item))
					.sort(),
				events: abi
					.filter(item => item.type === 'event')
					.map(item => JSON.stringify(item))
					.sort(),
				storage: normalizeStorageLayout(output.storageLayout),
				// IDs depend on AST allocation. Preserve each immutable's group of byte ranges.
				immutables: Object.values(record(output.evm?.deployedBytecode?.immutableReferences))
					.map(group => JSON.stringify(group))
					.sort(),
			})
		}
	}
	return { contracts, functions }
}

export type Snapshot = ReturnType<typeof compileSnapshot>
