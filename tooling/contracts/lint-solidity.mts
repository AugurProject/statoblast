import parser from '@solidity-parser/parser'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { repositoryRoot } from '../repo/root.mts'
import { collectSolidityFiles } from './format-solidity.mts'

const exits = new Set(['BreakStatement', 'ContinueStatement', 'ReturnStatement', 'RevertStatement'])
const inlineStatements = new Set([...exits, 'ExpressionStatement', 'EmitStatement'])

export function solidityStyleIssues(source: string): string[] {
	const findings: string[] = []
	const report = (node: { loc?: { start: { line: number } } }, message: string) => {
		findings.push(`${node.loc?.start.line ?? 1}: ${message}`)
	}
	parser.visit(parser.parse(source, { loc: true, range: true }), {
		PragmaDirective(node) {
			if (node.name === 'solidity' && !/^\d+\.\d+\.\d+$/.test(node.value)) report(node, 'Pin the exact Solidity version')
		},
		VariableDeclaration(node) {
			// Public constants also define getters whose names are part of the ABI.
			if (node.isDeclaredConst && node.visibility !== 'public' && node.name && !/^[A-Z][A-Z0-9_]*$/.test(node.name)) report(node, 'Use UPPER_SNAKE_CASE for internal constants')
		},
		ImportDirective(node) {
			if (!node.symbolAliases?.length) report(node, 'Import named symbols explicitly')
		},
		CustomErrorDefinition(node) {
			report(node, 'Use understandable revert strings instead of custom errors')
		},
		ElementaryTypeName(node) {
			if (node.name === 'uint' || node.name === 'int') report(node, 'Specify the integer width')
		},
		FunctionDefinition(node, parent) {
			if (parent?.type === 'ContractDefinition' && parent.kind !== 'library' && node.name && (node.visibility === 'private' || node.visibility === 'internal') && !node.name.startsWith('_')) report(node, 'Prefix internal and private contract functions with _')
		},
		FunctionCall(node) {
			if (node.expression.type === 'Identifier' && node.expression.name.startsWith('_') && !node.names.length && node.arguments.some(arg => arg.type === 'BooleanLiteral')) report(node, 'Use named arguments or a descriptive constant for a boolean mode')
		},
		IfStatement(node, parent) {
			const body = node.trueBody
			const standalone = !node.falseBody && !(parent?.type === 'IfStatement' && parent.falseBody === node)
			if (body.type !== 'Block') {
				if (!standalone || !inlineStatements.has(body.type)) report(body, 'Use braces for nested control flow and if/else branches')
			} else if (standalone && body.statements.length === 1 && body.range) {
				const statement = body.statements[0]
				// Leave room for comments inside the block and for statements that already span lines.
				if (statement?.range && exits.has(statement.type)) {
					const contents = source.slice(body.range[0] + 1, body.range[1]).trim()
					if (!contents.includes('\n') && contents === source.slice(statement.range[0], statement.range[1] + 1)) report(body, 'Inline the early exit after the if condition')
				}
			}
			if (node.falseBody && node.falseBody.type !== 'Block' && node.falseBody.type !== 'IfStatement') report(node.falseBody, 'Use braces for the else branch')
		},
	})
	return findings
}

if (import.meta.main) {
	const files = (await collectSolidityFiles()).filter(file => !path.relative(repositoryRoot, file).split(path.sep).includes('test'))
	for (const file of files) {
		const name = path.relative(repositoryRoot, file)
		try {
			for (const issue of solidityStyleIssues(await readFile(file, 'utf8'))) {
				console.error(`${name}:${issue}`)
				process.exitCode = 1
			}
		} catch (error) {
			throw new Error(`Cannot lint ${name}`, { cause: error })
		}
	}
	if (!process.exitCode) console.log(`Checked Solidity style in ${files.length} production files.`)
}
