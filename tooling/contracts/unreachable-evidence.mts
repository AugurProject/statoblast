import { normalizePath } from '../testing/lcov.mts'
import { type AnalyzedSource, builtinName, child, childList, integer, type Report, type SolcNode, text, walk } from './unreachable-ast.mts'
import { type Analyzer, statementCompletions } from './unreachable-control-flow.mts'
import { checkedCondition, unparenthesized } from './unreachable-facts.mts'
import type { Declaration } from './unreachable-liveness.mts'

/** Name lookups over the repository's hand-written TypeScript, which deploys contracts and consumes their events. */
export type OffChainEvidence = {
	/** Whether any TypeScript, tests included, names the contract, as deployment code and test fixtures must. */
	isDeployedByName: (contract: string) => boolean
	/** Whether production TypeScript (not tests) names the event, as a decoder or indexer must. */
	isConsumedByName: (event: string) => boolean
	/** Where TypeScript tests read a contract function or getter by name, as `functionName: 'name'`, as `file:line`. */
	testReadsOf: (name: string) => string[]
}

/** Executed line counts by file, as an LCOV report records them. */
export type LineCoverage = ReadonlyMap<string, ReadonlyMap<number, number>>

/**
 * How often each conditional jump went each way, by file. The bytecode coverage report writes one `BRDA` pair per jump:
 * the block is the byte offset of the source range the jump maps to, and the branch is twice its length plus 0 for the
 * jump taken or 1 for falling through.
 */
export type BranchCoverage = ReadonlyMap<string, readonly BranchRecord[]>
export type BranchRecord = { offset: number; length: number; jumped: number; fell: number }

/** `functionName: 'name'` reads in the given files, as `file:line` locations. */
export function createReadSearch(files: readonly { file: string; source: string }[]): (name: string) => string[] {
	return name => {
		const locations: string[] = []
		const pattern = new RegExp(`functionName:\\s*'${name.replaceAll('$', '\\$')}'`, 'g')
		for (const { file, source } of files) {
			for (const match of source.matchAll(pattern)) locations.push(`${file}:${source.slice(0, match.index).split('\n').length}`)
		}
		return locations
	}
}

/** Conditional-jump outcomes per repository-relative file, from the `BRDA` records of an LCOV report. */
export function branchCoverageFromLcov(report: string, repositoryRoot: string): Map<string, BranchRecord[]> {
	const coverage = new Map<string, BranchRecord[]>()
	let current: Map<string, BranchRecord> | undefined
	let file = ''
	for (const line of report.split(/\r?\n/)) {
		if (line.startsWith('SF:')) {
			file = normalizePath(line.slice(3), repositoryRoot)
			current = new Map()
		} else if (line.startsWith('BRDA:') && current !== undefined) {
			const [block, branch, taken] = line.slice(5).split(',').slice(1)
			const offset = Number.parseInt(block ?? '', 10)
			const code = Number.parseInt(branch ?? '', 10)
			const count = taken === '-' ? 0 : Number.parseInt(taken ?? '', 10)
			if ([offset, code, count].some(Number.isNaN)) continue
			const length = Math.floor(code / 2)
			const key = `${offset}:${length}`
			const record = current.get(key) ?? { offset, length, jumped: 0, fell: 0 }
			current.set(key, code % 2 === 0 ? { ...record, jumped: record.jumped + count } : { ...record, fell: record.fell + count })
		} else if (line === 'end_of_record' && current !== undefined) {
			if (current.size > 0) coverage.set(file, [...(coverage.get(file) ?? []), ...current.values()])
			current = undefined
		}
	}
	return coverage
}

/**
 * Builds a lookup for whether any of the given sources names something. Underscores count as boundaries, so generated
 * names such as `statoblast_SecurityPool_SecurityPool` match `SecurityPool`.
 */
export function createNameSearch(sources: readonly string[]): (name: string) => boolean {
	const cache = new Map<string, boolean>()
	return name => {
		const cached = cache.get(name)
		if (cached !== undefined) return cached
		const pattern = new RegExp(`(?<![A-Za-z0-9$])${name.replaceAll('$', '\\$')}(?![A-Za-z0-9$])`)
		const found = sources.some(source => pattern.test(source))
		cache.set(name, found)
		return found
	}
}

/**
 * Executed line counts per repository-relative file, from the `SF:` and `DA:` records of an LCOV report. Paths are
 * normalized like the repository's other coverage tooling. The canonical `parseLcov` also demands function totals,
 * which the Solidity bytecode coverage report does not write, so only line records are read here.
 */
export function lineCoverageFromLcov(report: string, repositoryRoot: string): Map<string, ReadonlyMap<number, number>> {
	const coverage = new Map<string, Map<number, number>>()
	let current: Map<number, number> | undefined
	for (const line of report.split(/\r?\n/)) {
		if (line.startsWith('SF:')) {
			current = new Map()
			coverage.set(normalizePath(line.slice(3), repositoryRoot), current)
		} else if (line.startsWith('DA:') && current !== undefined) {
			const [lineNumber, hits] = line.slice(3).split(',')
			current.set(Number.parseInt(lineNumber ?? '', 10), Number.parseInt(hits ?? '', 10))
		} else if (line === 'end_of_record') current = undefined
	}
	return coverage
}

/** Contracts that Solidity creates itself: `new C(...)`, or `type(C).creationCode` / `runtimeCode` for CREATE2 deployers. */
function deployedBySolidity(sources: readonly AnalyzedSource[]): Set<number> {
	const deployed = new Set<number>()
	for (const { ast } of sources) {
		walk(ast, node => {
			const created = node.nodeType === 'NewExpression' ? child(node, 'typeName') : undefined
			const path = created === undefined ? undefined : (child(created, 'pathNode') ?? created)
			const createdId = path === undefined ? undefined : integer(path, 'referencedDeclaration')
			if (createdId !== undefined) deployed.add(createdId)
			const member = node.nodeType === 'MemberAccess' ? text(node, 'memberName') : undefined
			const typeQuery = member === 'creationCode' || member === 'runtimeCode' ? child(node, 'expression') : undefined
			const queried = typeQuery === undefined ? undefined : childList(typeQuery, 'arguments')[0]
			const queriedId = queried === undefined ? undefined : integer(queried, 'referencedDeclaration')
			if (queriedId !== undefined) deployed.add(queriedId)
			return true
		})
	}
	return deployed
}

export type EvidenceContext = {
	sources: readonly AnalyzedSource[]
	declarations: ReadonlyMap<number, Declaration>
	live: ReadonlySet<number>
	shouldReport: (file: string) => boolean
	report: Report
	lineOf: (node: SolcNode) => number
}

/**
 * Reports concrete contracts nothing deploys (no Solidity `new` or creation-code use, and no TypeScript names them) and
 * emitted events no production TypeScript reads.
 */
export function reportOffChainEvidence({ sources, declarations, live, shouldReport, report }: EvidenceContext, evidence: OffChainEvidence): void {
	const deployed = deployedBySolidity(sources)
	for (const declaration of declarations.values()) {
		if (!shouldReport(declaration.file)) continue
		const concrete = declaration.kind === 'contract' && text(declaration.node, 'contractKind') === 'contract' && declaration.node['abstract'] !== true
		if (concrete && !deployed.has(declaration.id) && !evidence.isDeployedByName(declaration.name)) report(declaration.node, 'undeployed-contract', `contract ${declaration.name} is never deployed: no Solidity creates it and no TypeScript names it`)
		const liveEvent = declaration.kind === 'event' && live.has(declaration.id) && (declaration.container === undefined || live.has(declaration.container))
		if (liveEvent && !evidence.isConsumedByName(declaration.name)) report(declaration.node, 'unconsumed-event', `event ${declaration.name} is emitted, but no production TypeScript reads it`)
	}
}

const statementTypes = new Set(['ExpressionStatement', 'VariableDeclarationStatement', 'Return', 'RevertStatement', 'EmitStatement', 'IfStatement', 'WhileStatement', 'ForStatement', 'DoWhileStatement', 'TryStatement', 'InlineAssembly', 'Break', 'Continue', 'PlaceholderStatement'])

function statementLines(body: SolcNode, lineOf: (node: SolcNode) => number): Set<number> {
	const lines = new Set<number>()
	walk(body, node => {
		if (statementTypes.has(node.nodeType)) lines.add(lineOf(node))
		return node.nodeType !== 'InlineAssembly'
	})
	return lines
}

function containsStatement(node: SolcNode, matches: (statement: SolcNode) => boolean): boolean {
	let found = false
	walk(node, inner => {
		if (statementTypes.has(inner.nodeType) && matches(inner)) found = true
		return !found && inner.nodeType !== 'InlineAssembly'
	})
	return found
}

/**
 * Statements the report shows must have run because a later statement of their block did. solc maps no instruction to some
 * statements, such as a tuple assignment whose work is all in the call it makes, so their own line can show no hits.
 */
function passedStatements(body: SolcNode, ran: (node: SolcNode) => boolean): Set<SolcNode> {
	const passed = new Set<SolcNode>()
	walk(body, node => {
		const statements = node.nodeType === 'Block' || node.nodeType === 'UncheckedBlock' ? childList(node, 'statements') : []
		const last = statements.findLastIndex(statement => containsStatement(statement, ran))
		for (const statement of statements.slice(0, Math.max(last, 0))) passed.add(statement)
		return node.nodeType !== 'InlineAssembly'
	})
	return passed
}

/**
 * Reports, per live function or modifier, the statements an LCOV report records as never executed: code that can run
 * but that no test runs. Files the report does not cover are skipped.
 */
export function reportNeverExecuted({ declarations, live, shouldReport, report, lineOf }: EvidenceContext, coverage: LineCoverage): void {
	for (const declaration of declarations.values()) {
		const lines = coverage.get(declaration.file)
		const body = child(declaration.node, 'body')
		if (lines === undefined || body === undefined || !live.has(declaration.id) || !shouldReport(declaration.file) || (declaration.kind !== 'function' && declaration.kind !== 'modifier')) continue
		const passed = passedStatements(body, node => (lines.get(lineOf(node)) ?? 0) > 0)
		const missed = new Set<number>()
		walk(body, node => {
			if (!statementTypes.has(node.nodeType)) return true
			const line = lineOf(node)
			if (lines.get(line) === 0 && !passed.has(node)) missed.add(line)
			return node.nodeType !== 'InlineAssembly'
		})
		if (missed.size === 0) continue
		// Every statement missed, entry included: no test calls it at all.
		const first = childList(body, 'statements')[0]
		if (first !== undefined && lines.get(lineOf(first)) === 0 && [...statementLines(body, lineOf)].every(line => missed.has(line) || lines.get(line) === undefined)) {
			report(declaration.node, 'never-executed', `${declaration.name} is never called under the test suite (${missed.size} line${missed.size === 1 ? '' : 's'})`)
			continue
		}
		const sorted = [...missed].sort((left, right) => left - right)
		report(declaration.node, 'never-executed', `${sorted.length} line${sorted.length === 1 ? '' : 's'} in ${declaration.name} never run under the test suite (line ${sorted.join(', ')})`)
	}
}

function sourceRange(node: SolcNode): { offset: number; length: number } {
	const [offset, length] = node.src.split(':').map(part => Number.parseInt(part, 10))
	return { offset: offset ?? -1, length: length ?? -1 }
}

/** Whether all the jumps compiled from exactly one source range went the same way, when the report saw any run. */
function wentOneWay(records: readonly BranchRecord[], node: SolcNode): boolean | undefined {
	const range = sourceRange(node)
	const jumps = records.filter(record => record.offset === range.offset && record.length === range.length && record.jumped + record.fell > 0)
	if (jumps.length === 0) return undefined
	return jumps.every(record => record.fell === 0) || jumps.every(record => record.jumped === 0)
}

/** Conditions whose own source range only the jump that decides them maps to, not a check inside them such as a call's success. */
const selfDecidingTypes = new Set(['BinaryOperation', 'UnaryOperation', 'Identifier'])

/**
 * Whether the test suite only ever saw a statement's condition go one way, judged by the jump on its whole result: the one
 * mapped to the statement, or else to the condition itself. Jumps inside a condition decide only part of it, and the jump
 * mapped to `a && b` or `a || b` only its left operand, so neither counts.
 */
function resultWentOneWay(records: readonly BranchRecord[], statement: SolcNode, condition: SolcNode): boolean {
	const inner = unparenthesized(condition)
	const decides = selfDecidingTypes.has(inner.nodeType) && !['&&', '||'].includes(text(inner, 'operator') ?? '')
	return wentOneWay(records, statement) ?? (decides ? wentOneWay(records, inner) : undefined) ?? false
}

/**
 * The longest leading part of an `&&` chain the test suite never saw fail. Given that the whole condition held at least
 * once, a short-circuit jump that always went the same way means its left operand always held.
 */
function neverFailingOperand(records: readonly BranchRecord[], condition: SolcNode): SolcNode | undefined {
	const inner = unparenthesized(condition)
	const left = inner.nodeType === 'BinaryOperation' && text(inner, 'operator') === '&&' ? child(inner, 'leftExpression') : undefined
	if (left === undefined) return undefined
	return wentOneWay(records, inner) === true ? left : neverFailingOperand(records, left)
}

/**
 * Reports `if` conditions and `require`/`assert` checks in live code that the test suite only ever saw go one way. solc
 * maps the jump a `require` makes on its result to the whole contract, so for most checks the report only shows the
 * operands of `&&` before the last, and those that never failed are reported instead.
 * Which way it went comes from statements on other lines that ran, such as the code after an `if` that returns; when
 * that evidence is missing, or shows both ways, nothing is reported.
 */
export function reportOneWayBranches({ declarations, live, shouldReport, report, lineOf }: EvidenceContext, branches: BranchCoverage, coverage: LineCoverage, analyzer: Analyzer, sourceText: (node: SolcNode) => string): void {
	for (const declaration of declarations.values()) {
		const records = branches.get(declaration.file)
		const lines = coverage.get(declaration.file)
		const body = child(declaration.node, 'body')
		if (records === undefined || lines === undefined || body === undefined || !live.has(declaration.id) || !shouldReport(declaration.file) || (declaration.kind !== 'function' && declaration.kind !== 'modifier')) continue
		/** Whether a statement in `node` that starts on a line other than `excluded` ran. */
		const ranElsewhere = (node: SolcNode | undefined, excluded: number) =>
			node !== undefined &&
			containsStatement(node, statement => {
				const line = lineOf(statement)
				return line !== excluded && (lines.get(line) ?? 0) > 0
			})
		walk(body, node => {
			const condition = node.nodeType === 'IfStatement' ? child(node, 'condition') : undefined
			if (condition !== undefined && resultWentOneWay(records, node, condition)) {
				const line = lineOf(condition)
				const trueBody = child(node, 'trueBody')
				const falseBody = child(node, 'falseBody')
				const trueRan = ranElsewhere(trueBody, line)
				const trueExits = trueBody !== undefined && !statementCompletions(trueBody, analyzer).has('normal')
				const falseRan = falseBody === undefined ? trueExits && nextRan(node, body, statement => ranElsewhere(statement, line)) : ranElsewhere(falseBody, line)
				if (trueRan !== falseRan) {
					const alternative = falseBody === undefined ? 'skipping this branch' : 'the else branch'
					const untested = trueRan ? alternative : 'this branch'
					report(condition, 'one-way-branch', `condition is always ${trueRan} under the test suite, so no test covers ${untested}`)
				}
			}
			const expression = node.nodeType === 'ExpressionStatement' ? child(node, 'expression') : undefined
			const builtin = expression?.nodeType === 'FunctionCall' ? builtinName(child(expression, 'expression')) : undefined
			const checked = checkedCondition(node)
			if (expression !== undefined && checked !== undefined && nextRan(node, body, statement => ranElsewhere(statement, lineOf(node)))) {
				const operand = neverFailingOperand(records, checked)
				if (wentOneWay(records, expression) ?? resultWentOneWay(records, node, checked)) report(expression, 'one-way-branch', `${builtin} never fails under the test suite, so no test covers its revert`)
				else if (operand !== undefined) report(operand, 'one-way-branch', `${sourceText(operand)} always holds under the test suite, so no test covers this ${builtin} rejecting it`)
			}
			return true
		})
	}
}

/** Whether a statement after `statement` in its block ran, so control passed it. */
function nextRan(statement: SolcNode, body: SolcNode, ran: (node: SolcNode) => boolean): boolean {
	let result = false
	walk(body, node => {
		const statements = node.nodeType === 'Block' || node.nodeType === 'UncheckedBlock' ? childList(node, 'statements') : []
		const index = statements.indexOf(statement)
		if (index >= 0) result = statements.slice(index + 1).some(ran)
		return index < 0
	})
	return result
}

/**
 * Reports public state variables nothing assigns that TypeScript tests still read by getter name: every such read returns
 * the default, so assertions on it cannot fail. Getter names shared with another public function are skipped.
 */
export function reportConstantTestReads({ declarations, live, shouldReport, report }: EvidenceContext, neverAssigned: ReadonlySet<number>, evidence: OffChainEvidence): void {
	const publicNames = new Map<string, number>()
	for (const declaration of declarations.values()) {
		const visibility = text(declaration.node, 'visibility')
		const callable = (declaration.kind === 'function' && (visibility === 'public' || visibility === 'external')) || (declaration.kind === 'variable' && visibility === 'public')
		if (callable) publicNames.set(declaration.name, (publicNames.get(declaration.name) ?? 0) + 1)
	}
	for (const declaration of declarations.values()) {
		if (declaration.kind !== 'variable' || !neverAssigned.has(declaration.id) || !live.has(declaration.id) || !shouldReport(declaration.file)) continue
		if (text(declaration.node, 'visibility') !== 'public' || publicNames.get(declaration.name) !== 1) continue
		const reads = evidence.testReadsOf(declaration.name)
		if (reads.length === 0) continue
		const shown = reads.slice(0, 3).join(', ')
		report(declaration.node, 'constant-test-read', `tests read ${declaration.name} (${shown}${reads.length > 3 ? `, and ${reads.length - 3} more` : ''}), but nothing assigns it, so assertions on it cannot fail`)
	}
}

/** The revert message a `require(condition, 'message')` or `revert('message')` call carries, if it is a literal. */
function revertMessage(node: SolcNode): SolcNode | undefined {
	const builtin = node.nodeType === 'FunctionCall' ? builtinName(child(node, 'expression')) : undefined
	let message: SolcNode | undefined
	if (builtin === 'require') message = childList(node, 'arguments')[1]
	if (builtin === 'revert') message = childList(node, 'arguments')[0]
	return message?.nodeType === 'Literal' && text(message, 'kind') === 'string' ? message : undefined
}

/**
 * Reports revert messages in live code outside test harnesses that no TypeScript test mentions, so no test shows the
 * check can fail: a test is missing, or the check never fails. Like coverage, this is evidence rather than proof.
 */
export function reportUntestedReverts({ declarations, live, shouldReport, report }: EvidenceContext, isMentionedInTests: (message: string) => boolean, isTestFile: (file: string) => boolean): void {
	for (const declaration of declarations.values()) {
		if ((declaration.kind !== 'function' && declaration.kind !== 'modifier') || !live.has(declaration.id) || !shouldReport(declaration.file) || isTestFile(declaration.file)) continue
		walk(declaration.node, node => {
			const message = revertMessage(node)
			const value = message === undefined ? undefined : text(message, 'value')
			if (message !== undefined && value !== undefined && value !== '' && !isMentionedInTests(value)) report(message, 'untested-revert', `no TypeScript test mentions the revert message '${value}', so no test shows this check can fail`)
			return true
		})
	}
}
