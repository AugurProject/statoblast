import { expect, test } from 'bun:test'
import { join } from 'node:path'

// The contract stress tests run without an SMT solver. Put Z3 on PATH to
// additionally check the universal integer inequalities behind those tests.
const solver = Bun.which('z3')
for (const name of ['economics', 'recovery']) {
	test.skipIf(!solver)(`Z3 finds no counterexamples in ${name} arithmetic`, () => {
		if (!solver) throw new Error('Z3 is required for the arithmetic proofs')
		const path = join(import.meta.dir, '../../proofs', `${name}.smt2`)
		const result = Bun.spawnSync([solver, '-T:15', path])
		const output = result.stdout.toString().trim()
		expect(result.exitCode, result.stderr.toString()).toBe(0)
		// Z3 exits successfully even for sat and unknown. Check each obligation.
		expect(output.split(/\r?\n/)).toEqual(['unsat', 'unsat', 'unsat', 'unsat'])
	})
}
