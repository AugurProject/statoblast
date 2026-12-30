import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'
import { assertAccountingExampleOwnership } from './check-docs-example-ownership.mts'
import { assertCoordinatorDataEventAndEnumDeclarations, assertCoordinatorParameterTableValues, assertInvariantCatalogLifecycleBoundaries, assertInvariantIndexMatchesEntries } from './check-docs-catalog-declarations.mts'
import { assertCoordinatorDataFunctionInventory } from './contract-reference-abi-surface.mts'

const normalizeHtmlSource = (source: string): string => source.replaceAll(/<\/([a-z][\w:-]*)\s+>/gi, '</$1>')
const invariantsHtml = normalizeHtmlSource(await readFile('docs/reference/invariants.html', 'utf8'))
const liquidationHtml = normalizeHtmlSource(await readFile('docs/explanation/liquidations.html', 'utf8'))
const openOracleIntegration = normalizeHtmlSource(await readFile('docs/reference/open-oracle.html', 'utf8'))
const whitepaperStatoblast = normalizeHtmlSource(await readFile('docs/explanation/statoblast.html', 'utf8'))
const coordinatorData = await readFile('docs/data/open-oracle-coordinator.json', 'utf8')
const compiledContractArtifacts: unknown = JSON.parse(await readFile('solidity/artifacts/Contracts.json', 'utf8'))
const priceCoordinator = await readFile('solidity/contracts/statoblast/oracle/SharedPoolPriceFeed.sol', 'utf8')
const priceCoordinatorTypes = await readFile('solidity/contracts/statoblast/oracle/OraclePriceTypes.sol', 'utf8')
const openOracleSource = await readFile('solidity/contracts/statoblast/openOracle/OpenOracle.sol', 'utf8')
const openOracleProvenance = await readFile('solidity/contracts/statoblast/openOracle/UPSTREAM.md', 'utf8')

await assertNoNarrativeDocumentationSnapshots()
await assertAccountingExampleOwnership()
assertInvariantCatalogLifecycleBoundaries(invariantsHtml)
assertInvariantIndexMatchesEntries(invariantsHtml)
assertOpenOracleVendorAndEventDocs()
assertCoordinatorDataFunctionInventory(coordinatorData, compiledContractArtifacts)
assertCoordinatorDataEventAndEnumDeclarations(coordinatorData, compiledContractArtifacts, priceCoordinatorTypes)
await assertCoordinatorParameterTableValues(openOracleIntegration, priceCoordinator, priceCoordinatorTypes)
await assertAuctionClearingFormula()
await assertLeftoverRepFormula()

async function assertNoNarrativeDocumentationSnapshots(): Promise<void> {
	const validatorPaths = ['tooling/docs/check-docs-examples.mts', 'tooling/docs/check-docs-example-ownership.mts', 'tooling/docs/check-docs-reference-values.mts']
	for (const validatorPath of validatorPaths) {
		const validatorSource = await readFile(validatorPath, 'utf8')
		assert.deepEqual(findNarrativeDocumentationAssertions(validatorSource, validatorPath), [], `${validatorPath} must validate documentation structure, formulas, generated data, or executable behavior without freezing narrative prose`)
	}

	const paraphraseFriendlyFixture = `assert.match(html, /id="purpose"/)`
	const formulaFixture = `assert.match(openOracleIntegration, /data-source="amount = principal \\cdot rate"/)`
	const narrativeFixture = `assert.match(html, /The mechanism always follows this exact sentence/)`
	const suffixedNarrativeFixture = `assert.match(feesHtml, /the fee starts low and rises/)`
	assert.deepEqual(findNarrativeDocumentationAssertions(paraphraseFriendlyFixture, 'paraphrase-fixture.mts'), [])
	assert.deepEqual(findNarrativeDocumentationAssertions(formulaFixture, 'formula-fixture.mts'), [])
	assert.equal(findNarrativeDocumentationAssertions(narrativeFixture, 'narrative-fixture.mts').length, 1)
	assert.equal(findNarrativeDocumentationAssertions(suffixedNarrativeFixture, 'suffixed-narrative-fixture.mts').length, 1)
}

function findNarrativeDocumentationAssertions(source: string, sourcePath: string): string[] {
	const sourceFile = ts.createSourceFile(sourcePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
	const violations: string[] = []
	const visit = (node: ts.Node): void => {
		if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'assert') {
			const assertionName = node.expression.name.text
			if ((assertionName === 'match' || assertionName === 'doesNotMatch') && node.arguments.length >= 2 && isStaticDocumentationExpression(node.arguments[0])) {
				const pattern = node.arguments[1]?.getText(sourceFile) ?? ''
				if (!isStructuredDocumentationPattern(pattern)) violations.push(`${sourcePath}:${sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1}`)
			}
			if (assertionName === 'ok' && node.arguments.length > 0 && isNarrativeDocumentationIncludes(node.arguments[0], sourceFile)) {
				violations.push(`${sourcePath}:${sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1}`)
			}
		}
		ts.forEachChild(node, visit)
	}
	visit(sourceFile)
	return violations
}

function isStaticDocumentationExpression(expression: ts.Expression | undefined): boolean {
	if (expression === undefined) return false
	if (ts.isIdentifier(expression)) {
		return new Set(['html', 'invariantsHtml', 'liquidationHtml', 'openOracleIntegration', 'whitepaperStatoblast', 'openOracleHtml', 'auctionDesignHtml', 'statoblastHtml', 'requestCostEquation']).has(expression.text) || /(?:Entry|Row|Html|Examples)$/.test(expression.text)
	}
	return ts.isCallExpression(expression) && ts.isIdentifier(expression.expression) && expression.expression.text === 'blockWithId'
}

function isStructuredDocumentationPattern(pattern: string): boolean {
	if (/(?:data-source=|<mi>|<mn>)/.test(pattern)) return true
	if (/<(?:section|details) id=/.test(pattern) && !pattern.includes('[\\s\\S]')) return true
	return /(?:id|href|class)=/.test(pattern) && !pattern.includes(' ')
}

function isNarrativeDocumentationIncludes(expression: ts.Expression | undefined, sourceFile: ts.SourceFile): boolean {
	if (!expression || !ts.isCallExpression(expression) || !ts.isPropertyAccessExpression(expression.expression) || expression.expression.name.text !== 'includes') return false
	if (!isStaticDocumentationExpression(expression.expression.expression)) return false
	const argument = expression.arguments[0]
	if (argument === undefined) return false
	const argumentText = argument.getText(sourceFile)
	if (/^[`'"][A-Za-z_]\w*\([^`'"\n]*\)[`'"]$/.test(argumentText) || argumentText.includes('${') || argumentText.includes('/')) return false
	return /\s/.test(argumentText.slice(1, -1))
}

function assertOpenOracleVendorAndEventDocs(): void {
	assert.equal(createHash('sha256').update(openOracleSource).digest('hex'), '7afa3edc2c0fb21ea560e67ad5220e461e9b5d3ef9dd68d18081ffef2d157728', 'Vendored OpenOracle source changed; compare it with the pinned openPunt revision and update the source fingerprint')
	for (const pinnedRevision of ['4e5cffb7203ccc5d47ab986d74c04796a8f51302', 'c64a1edb67b6e3f4a15cca8909c9482ad33a02b0', 'src/OpenOracleSlim.sol', 'OpenZeppelin Contracts v5.4.0']) {
		assert.ok(openOracleProvenance.includes(pinnedRevision), `OpenOracle provenance must retain ${pinnedRevision}`)
	}
	assert.match(liquidationHtml, /<section id="rule">/)
	assert.doesNotMatch(whitepaperStatoblast, /id="fig-statoblast-auction-clearing"/, 'whitepaper must delegate auction clearing to the canonical focused diagram')
}

async function assertAuctionClearingFormula(): Promise<void> {
	const forkReference = await readFile('docs/reference/contracts/questionforker.html', 'utf8')
	const invariants = await readFile('docs/reference/invariants.html', 'utf8')
	const auction = await readFile('solidity/contracts/statoblast/securityPool/repair/SecurityPoolRepairAuction.sol', 'utf8')
	assert.match(forkReference, /<code>F = min\(T, D\)<\/code>/, 'Auction reference must identify its clearing formula')
	assert.match(invariants, /<code>min\(T, D\)<\/code>/, 'Auction invariant must identify the same winning lots')
	assert.match(auction, /uint256 filledLots = Math\.min\(targetLots, nodes\[root\]\.subtreeLots\);/, 'Reference clearing formula must match the auction')
	assert.match(auction, /result\.attoRepPerLot = bids\[_lotAt\(filledLots\)\]\.minimumAttoRepPerLot;/, 'Every winning lot receives the highest winning limit')
}

async function assertLeftoverRepFormula(): Promise<void> {
	const capitalReference = await readFile('docs/reference/contracts/securitypoolfactory.html', 'utf8')
	const coordinator = await readFile('solidity/contracts/statoblast/securityPool/fork/SecurityPoolForkCoordinator.sol', 'utf8')
	const forkReference = await readFile('docs/reference/contracts/questionforker.html', 'utf8')
	const tree = await readFile('solidity/contracts/statoblast/securityPool/commitments/SecurityPoolCommitmentTree.sol', 'utf8')
	assert.match(capitalReference, /<code>L × k \/ K<\/code>/, 'Capital reference must identify the leftover REP share')
	assert.match(tree, /return amount == 0 \? 0 : Math\.mulDiv\(amount, nodes\[node\.left\]\.commitment, node\.commitment\);/, 'The tree must split leftover REP by commitment')
	assert.match(forkReference, /<code>⌊R × min\(1, 2 × max\(S \/ D, C \/ K\)\)⌋<\/code>/, 'Fork reference must identify the REP for sale')
	assert.match(coordinator, /_openRepairAuction\(child, branch, migratingPrincipalAttoRep - branch\.chosenPledgedAttoRep\);/, 'The sale must come from the REP of owners who did not choose the branch')
}
