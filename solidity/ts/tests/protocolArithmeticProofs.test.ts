import { expect, test } from 'bun:test'
import { join } from 'node:path'

// The contract stress tests run without an SMT solver. Put Z3 on PATH to
// additionally check the universal integer inequalities behind those tests.
// CI's arithmetic proof job sets ZOLTAR_REQUIRE_Z3 so a missing solver fails there instead of skipping.
const solver = Bun.which('z3')
test.skipIf(!solver && process.env['ZOLTAR_REQUIRE_Z3'] !== '1')('Z3 finds no counterexamples in economics arithmetic', () => {
	if (!solver) throw new Error('Z3 is required for the arithmetic proofs')
	const path = join(import.meta.dir, '../../proofs/economics.smt2')
	const result = Bun.spawnSync([solver, '-T:15', path])
	const output = result.stdout.toString().trim()
	expect(result.exitCode, result.stderr.toString()).toBe(0)
	// Z3 exits successfully even for sat and unknown. Check each obligation.
	expect(output.split(/\r?\n/)).toEqual(['unsat', 'unsat', 'unsat', 'unsat'])
})
