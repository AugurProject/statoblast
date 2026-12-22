import type { ChartMetadata, DiagramDirection, DiagramGraphEdge, DiagramGraphNode, DiagramGraphSection, DiagramGraphSpec, DiagramNodeKind } from './diagramTypes'

function node(id: string, title: string, kind: DiagramNodeKind = 'neutral', details: string[] = [], width?: number): DiagramGraphNode {
	return {
		...(details.length === 0 ? {} : { details }),
		id,
		kind,
		title,
		...(width === undefined ? {} : { width }),
	}
}

function edge(id: string, source: string, target: string, label?: string, dashed = false): DiagramGraphEdge {
	return {
		...(dashed ? { dashed } : {}),
		id,
		...(label === undefined ? {} : { label }),
		source,
		target,
	}
}

function section(id: string, nodes: DiagramGraphNode[], edges: DiagramGraphEdge[], options: { description?: string; direction?: DiagramDirection; title?: string } = {}): DiagramGraphSection {
	return {
		...(options.description === undefined ? {} : { description: options.description }),
		...(options.direction === undefined ? {} : { direction: options.direction }),
		edges,
		id,
		nodes,
		...(options.title === undefined ? {} : { title: options.title }),
	}
}

function diagram(metadata: ChartMetadata, sections: DiagramGraphSection[], direction: DiagramDirection = 'DOWN'): DiagramGraphSpec {
	return { ...metadata, direction, sections }
}

export const diagramGraphSpecs = {
	'fig-deployment-mask': diagram(
		{
			ariaDescription: 'A row of deployment steps maps by index into bit positions in a uint256 mask. Each step sets its bit only when code exists at that configured address.',
			ariaLabel: 'Deployment mask maps ordered deployment steps to bits',
			height: 260,
			width: 920,
		},
		[
			section(
				'deployment-mask',
				[node('step-0', 'step 0', 'blue'), node('step-1', 'step 1', 'blue'), node('step-2', 'step 2', 'blue'), node('bit-0', 'bit 0', 'gold', ['code?']), node('bit-1', 'bit 1', 'gold', ['code?']), node('bit-2', 'bit 2', 'gold', ['code?']), node('mask', 'returned uint256', 'slate', ['matching bits set'], 210)],
				[edge('deployment-step-0-bit-0', 'step-0', 'bit-0'), edge('deployment-step-1-bit-1', 'step-1', 'bit-1'), edge('deployment-step-2-bit-2', 'step-2', 'bit-2'), edge('deployment-bit-0-mask', 'bit-0', 'mask'), edge('deployment-bit-1-mask', 'bit-1', 'mask'), edge('deployment-bit-2-mask', 'bit-2', 'mask')],
			),
		],
	),
	'fig-invariant-layers': diagram(
		{
			ariaDescription: 'Four connected layers run from local authority guards through cross-contract conservation and lifecycle liveness to economic security. A failure in an earlier layer invalidates the safety claims built above it.',
			ariaLabel: 'Protocol invariant layers',
			height: 280,
			width: 920,
		},
		[
			section(
				'invariant-layers',
				[
					node('authority', 'Authority', 'blue', ['canonical callers', 'one-time wiring']),
					node('conservation', 'Conservation', 'green', ['collateral, REP, shares', 'claims and reserves']),
					node('lifecycle', 'Lifecycle', 'gold', ['legal transitions', 'permissionless liveness']),
					node('economics', 'Economics', 'red', ['arbitrage incentives', 'inclusion assumptions']),
				],
				[edge('invariant-authority-conservation', 'authority', 'conservation', 'supports'), edge('invariant-conservation-lifecycle', 'conservation', 'lifecycle', 'supports'), edge('invariant-lifecycle-economics', 'lifecycle', 'economics', 'supports')],
			),
		],
	),
	'fig-statoblast-share-lifecycle': diagram(
		{
			ariaDescription: 'Collateral mints Invalid, Yes, and No shares. Operational question ledgers redeem full sets, and finalized winning shares redeem through outcome settlement.',
			ariaLabel: 'Complete set lifecycle',
			height: 360,
			width: 860,
		},
		[
			section(
				'share-lifecycle',
				[
					node('eth', 'User sends collateral', 'blue'),
					node('full-set', 'Receives full set', 'green', ['Invalid + Yes + No']),
					node('operational', 'While operational', 'teal', ['burn full set']),
					node('finalized', 'After finalization', 'gold', ['winning leg redeems']),
					node('settlement', 'Collateral settlement', 'slate'),
				],
				[
					edge('shares-eth-full-set', 'eth', 'full-set', 'security pool purchase'),
					edge('shares-full-set-operational', 'full-set', 'operational'),
					edge('shares-full-set-finalized', 'full-set', 'finalized'),
					edge('shares-operational-settlement', 'operational', 'settlement', 'recover collateral'),
					edge('shares-finalized-settlement', 'finalized', 'settlement', 'redeem payout'),
				],
			),
		],
	),
	'fig-statoblast-system-decision-flow': diagram(
		{
			ariaDescription: 'A security pool shares capital across registered questions. Each question can resolve locally. A universe fork uses one owner choice per security pool, shared branch accounting and auctions where needed, then prepares individual child questions on demand.',
			ariaLabel: 'Shared security pool and question lifecycle',
			height: 620,
			width: 940,
		},
		[
			section(
				'security-pool-questions',
				[node('capital', 'Security pool capital', 'blue', ['individual owner commitments']), node('questions', 'Registered questions', 'green', ['separate shares and cash']), node('reports', 'Question reporting', 'gold', ['wallet REP deposits']), node('local', 'Local resolution', 'green', ['winning shares redeem'])],
				[edge('capital-questions', 'capital', 'questions', 'shared backing'), edge('questions-reports', 'questions', 'reports'), edge('reports-local', 'reports', 'local', 'resolved outcome')],
				{ title: 'Question settlement' },
			),
			section(
				'security-pool-forks',
				[
					node('fork', 'Universe fork', 'red', ['local non-decision or another question']),
					node('choices', 'Shared owner choices', 'gold', ['one per security pool and universe']),
					node('branch', 'Branch accounting', 'blue', ['auction for missing collateral']),
					node('child', 'Child questions', 'green', ['prepare on demand']),
				],
				[edge('fork-choices', 'fork', 'choices'), edge('choices-branch', 'choices', 'branch', 'after branch pricing'), edge('branch-child', 'branch', 'child', 'settle or continue')],
				{ title: 'Shared fork migration' },
			),
		],
	),
	'fig-zoltar-fork-branch-set': diagram(
		{
			ariaDescription: 'For a binary market example, a fork creates Invalid, Yes, and No child universes; the contract does not privilege a branch.',
			ariaLabel: 'The parent universe for a binary market question forks into Invalid, Yes, and No child universes',
			height: 390,
			width: 920,
		},
		[
			section(
				'fork-branches',
				[node('parent', 'Parent universe', 'gold', ['Fork question']), node('invalid', 'Invalid', 'teal'), node('yes', 'Yes', 'blue'), node('no', 'No', 'blue')],
				[edge('branch-parent-invalid', 'parent', 'invalid', 'deterministic child id'), edge('branch-parent-yes', 'parent', 'yes'), edge('branch-parent-no', 'parent', 'no')],
				{ direction: 'DOWN' },
			),
		],
	),
	'fig-zoltar-packed-scalar-answer': diagram(
		{
			ariaDescription: 'Zero assigns all 100 ticks to Invalid. For answers 1 through 101, subtract one to get the scalar tick index. This is the weight of Upper. The remaining ticks are the weight of Lower. Larger answers are malformed.',
			ariaLabel: 'Scalar answers for a question with 100 ticks',
			height: 640,
			width: 920,
		},
		[
			section(
				'answer-ranges',
				[
					node('answer', 'uint256 answer', 'blue'),
					node('valid', 'Valid answer', 'teal', ['1 through 101']),
					node('malformed', 'Malformed', 'red', ['above 101']),
					node('invalid', 'Invalid', 'red', ['answer 0']),
					node('lower', 'Lower weight', 'gold', ['101 minus answer']),
					node('upper', 'Upper weight', 'blue', ['answer minus 1']),
				],
				[edge('answer-valid', 'answer', 'valid'), edge('answer-invalid', 'answer', 'invalid'), edge('answer-malformed', 'answer', 'malformed'), edge('valid-lower', 'valid', 'lower'), edge('valid-upper', 'valid', 'upper')],
				{ direction: 'DOWN' },
			),
		],
	),
	'fig-zoltar-threshold-deposit': diagram(
		{
			ariaDescription: 'The full attoREP fork-threshold deposit leaves parent supply. After flooring the approximately twenty-percent uncredited haircut, the remainder becomes an approximately eighty-percent migration balance.',
			ariaLabel: 'Fork threshold deposit splits into an uncredited haircut and migration balance',
			height: 340,
			width: 860,
		},
		[
			section(
				'threshold-deposit',
				[node('deposit', 'Threshold deposit', 'blue', ['≈5% of theoretical REP supply'], 240), node('haircut', 'Uncredited haircut', 'red', ['≈20%', 'integer floor']), node('migration', 'Migration balance', 'green', ['≈80%', 'child-REP credit'])],
				[edge('threshold-deposit-haircut', 'deposit', 'haircut', 'forkThreshold / burnDivisor'), edge('threshold-deposit-migration', 'deposit', 'migration', 'deposit − haircut')],
			),
		],
	),
} satisfies Record<string, DiagramGraphSpec>
