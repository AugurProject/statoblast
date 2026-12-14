import PeriodFee

namespace Inv50.Current

/-- Numerator of one deposit's contribution to the shared schedule after
its funding checkpoint. Elapsed time saturates at expiry. -/
def contribution (fee elapsed duration : Nat) := fee * min elapsed duration

def purchase (cash principal annual duration minimum : Nat) :=
  max minimum (rounded (min cash principal * (annual * duration)) (10000 * 365 * 86400))

/-- The newer deposit releases one whole unit on its own. At exactly
one unit of holding accrual, the shared schedule releases two. -/
theorem carried_release :
    let period := 86400
    let old := purchase 365 365 10000 period 0
    let fresh := purchase 432000 432000 10000 period 0
    let before := contribution old 86368 period / period
    let total := contribution old (86368 + 73) period + contribution fresh 73 period
    old = 1 ∧ fresh = 1184 ∧ before = 0 ∧
    432000 * 10000 * 73 = 10000 * 365 * 86400 ∧
    contribution fresh 73 period / period = 1 ∧
    (total - before * period) / period = 2 := by decide

end Inv50.Current

namespace Inv59

/-- Amount requested from settlement by _sendCollateral on the normal
canonical-ledger path. Only the payout guard controls this call. -/
def pull (payout owed : Nat) := if payout = 0 then 0 else owed

theorem payout_trigger (payout owed : Nat) (positive : 0 < payout) :
    pull 0 owed = 0 ∧ pull payout owed = owed := by
  simp [pull,Nat.ne_of_gt positive]

theorem exceeds_shortfall (payout owed cash : Nat) (positive : 0 < payout)
    (excess : payout - cash < owed) : payout - cash < pull payout owed := by
  rw [(payout_trigger payout owed positive).2]
  exact excess

end Inv59
#print axioms Inv50.Current.carried_release
#print axioms Inv59.payout_trigger
#print axioms Inv59.exceeds_shortfall
