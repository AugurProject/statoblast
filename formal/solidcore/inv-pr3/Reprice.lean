import Completion

namespace Inv09

/-- SecurityPoolCapitalMath.repBackedAmount preserves the first rounded
division when repricing the same REP against a smaller commitment. -/
def healthyPrice (rep multiplier commitment : Nat) :=
  if commitment = 0 then 2^256 - 1
  else (rep * 10000 / multiplier) * 10^18 / commitment

/-- At successful normal return, full exits remove the leaf. Partial exits
use the same REP and multiplier in the immediate ledger replacement.
No separate post-exit health premise is needed. -/
theorem service_after_repricing
    {before after others : List Leaf} {leaf : Leaf}
    {rep multiplier remaining price demand ahead : Nat}
    (listed : before.Perm (leaf :: others))
    (served : after.Perm
      (if remaining = 0 then others else
        {leaf with commitment := remaining, price := healthyPrice rep multiplier remaining, retainedCommitment := 0} :: others))
    (stored : leaf.price = healthyPrice rep multiplier leaf.commitment)
    (target : remaining < leaf.commitment)
    (covers : ¬ Source.demandBlocked (eligibleSum price false before) demand)
    (earlier : ¬ Source.earlierBlocked (eligibleSum price false before - demand) ahead)
    (ready : ¬ Source.reductionBlocked leaf.price price
      (eligibleSum price false before - demand - ahead) (leaf.commitment - remaining)) :
    demand ≤ eligibleSum price false after := by
  refine completion_preserves_demand listed served (Nat.le_of_lt target) ?_ covers earlier ready
  intro valid partialExit
  apply Nat.le_trans valid
  rw [stored, healthyPrice, healthyPrice, ite_eq_right (by omega : leaf.commitment ≠ 0),
    ite_eq_right partialExit]
  exact boundary_price_monotone (Nat.pos_of_ne_zero partialExit) (Nat.le_of_lt target)

end Inv09
#print axioms Inv09.service_after_repricing
