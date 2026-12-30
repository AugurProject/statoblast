import type { useCapitalTestFixture } from '../statoblast/securityPoolCapitalTestFixture'

/** `SecurityPoolUnderwriterLedger.totals` by name. */
export async function capitalTotals(fixture: Pick<ReturnType<typeof useCapitalTestFixture>, 'client' | 'capital'>) {
	const [rep, commitment, healthy] = await fixture.client().readContract({ ...fixture.capital, functionName: 'totals' })
	return { rep, commitment, healthy }
}
