import parser from '@solidity-parser/parser'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { repositoryRoot } from '../repo/root.mts'
import { collectSolidityFiles } from './format-solidity.mts'

export function solidityStyleIssues(source: string): string[] {
	const findings: string[] = []
	const report = (node: { loc?: { start: { line: number } } }, message: string) => {
		findings.push(`${node.loc?.start.line ?? 1}: ${message}`)
	}
	parser.visit(parser.parse(source, { loc: true }), {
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
		IfStatement(node) {
			const body = node.trueBody
			const earlyExit = body.type === 'ReturnStatement' || body.type === 'RevertStatement' || (body.type === 'ExpressionStatement' && body.expression?.type === 'FunctionCall' && body.expression.expression.type === 'Identifier' && body.expression.expression.name === 'revert')
			if (body.type !== 'Block' && (node.falseBody || !earlyExit)) report(body, 'Use braces unless the only branch returns or reverts')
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
