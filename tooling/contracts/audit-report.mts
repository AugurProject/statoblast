import type { Snapshot } from './audit-snapshot.mts'

type Declaration = Snapshot['functions'][number]
const identity = (entry: Declaration) => `${entry.owner}.${entry.signature}`

function indexDeclarations(declarations: Declaration[]) {
	const index = new Map<string, Declaration>()
	for (const entry of declarations) {
		const key = identity(entry)
		if (index.has(key)) throw new Error(`Ambiguous Solidity declaration ${key}`)
		index.set(key, entry)
	}
	return index
}

function compareDeclarations(before: Declaration[], after: Declaration[]) {
	const old = indexDeclarations(before)
	const current = indexDeclarations(after)
	const removed = before.filter(entry => !current.has(identity(entry)))
	const added = after.filter(entry => !old.has(identity(entry)))
	const changes: string[] = []
	let identicalBodies = 0
	for (const entry of before) {
		const key = identity(entry)
		let next = current.get(key)
		if (!next) {
			// Only infer a move for a unique unmatched signature with the same implementation.
			const matches = (candidate: Declaration) => candidate.signature === entry.signature && candidate.body === entry.body
			if (entry.body !== undefined && removed.filter(matches).length === 1 && added.filter(matches).length === 1) next = added.find(matches)
			if (!next) {
				changes.push(`Removed ${key}`)
				continue
			}
			changes.push(`Moved ${key} → ${next.owner}`)
			current.delete(identity(next))
		}
		if (entry.visibility !== next.visibility) changes.push(`Visibility ${key} ${entry.visibility} → ${next.visibility}`)
		if (entry.header !== next.header) changes.push(`Declaration changed ${key}`)
		if (entry.body !== next.body) changes.push(`Body changed ${key}`)
		else if (entry.body !== undefined) identicalBodies++
	}
	for (const entry of added) if (current.has(identity(entry))) changes.push(`Added ${identity(entry)}`)
	return { identicalBodies, declarations: changes.sort() }
}

const fields = ['abi', 'events', 'storage', 'bases', 'creation', 'runtime', 'immutables'] as const
const labels = { abi: 'ABI excluding events', events: 'Events', storage: 'Storage layout', bases: 'Direct bases', creation: 'Creation bytecode', runtime: 'Runtime bytecode', immutables: 'Immutable ranges' }

export function compareSnapshots(before: Snapshot, after: Snapshot) {
	const added = [...after.contracts.keys()].filter(key => !before.contracts.has(key)).sort()
	const removed = [...before.contracts.keys()].filter(key => !after.contracts.has(key)).sort()
	const changes = []
	for (const key of [...before.contracts.keys()].sort()) {
		const left = before.contracts.get(key)
		const right = after.contracts.get(key)
		if (!left || !right) continue
		const changed = fields.filter(field => JSON.stringify(left[field]) !== JSON.stringify(right[field]))
		if (changed.length === 0) continue
		changes.push({
			contract: key,
			changed,
			bases: { before: left.bases, after: right.bases },
			creationBytes: { before: left.creation.length / 2, after: right.creation.length / 2 },
			runtimeBytes: { before: left.runtime.length / 2, after: right.runtime.length / 2 },
		})
	}
	return { matched: before.contracts.size - removed.length, added, removed, changes, ...compareDeclarations(before.functions, after.functions) }
}

export function renderReport(report: ReturnType<typeof compareSnapshots> & { base: string; head: string; compilers: { main: string; openOracle: string } }) {
	const lines = [
		`Solidity diff  ${report.base} → ${report.head}`,
		`Current compilers  ${report.compilers.main} and ${report.compilers.openOracle}`,
		`${report.matched} matched contracts, ${report.added.length} added, ${report.removed.length} removed`,
		...report.added.map(key => `+ ${key}`),
		...report.removed.map(key => `- ${key}`),
		'',
	]
	for (const field of fields) {
		const count = report.changes.filter(change => change.changed.includes(field)).length
		lines.push(`${labels[field]}  ${count ? `${count} changed` : 'unchanged'}`)
	}
	for (const change of report.changes) {
		lines.push('', change.contract)
		for (const field of change.changed) {
			const label = labels[field]
			if (field === 'creation' || field === 'runtime') {
				const size = field === 'creation' ? change.creationBytes : change.runtimeBytes
				lines.push(`  ${label} changed  ${size.before} → ${size.after} bytes`)
			} else if (field === 'bases') {
				lines.push(`  ${label}  ${change.bases.before.join(', ') || 'none'} → ${change.bases.after.join(', ') || 'none'}`)
			} else lines.push(`  ${label} changed`)
		}
	}
	lines.push('', `${report.identicalBodies} identical function and modifier bodies`, ...report.declarations)
	return lines.join('\n')
}
