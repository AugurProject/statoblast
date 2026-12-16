import Inv48Minimum

namespace Inv48.Main8310

/-- Arithmetic projection after the getter results have been decoded and
the checked collateral-side addition has succeeded. -/
def quote (floor rep price uncertainty : Nat) : Option Nat :=
  if price = 0 then none
  else if price * 10^7 / (10^7 + uncertainty) = 0 then none
  else if Inv03.ceilQuot (rep * 10^18) price < 2^256 then
    some (minimum floor rep price)
  else none

/-- The constructor calls maximumPriorityFee before setting uncertainty.
No pair of unsigned protocol and reporter fees admits zero uncertainty. -/
theorem constructor_boundary (protocol reporter uncertainty : Nat)
    (fees : protocol + reporter < uncertainty) (floor rep : Nat) :
    0 < uncertainty ∧ quote floor rep 0 uncertainty = none ∧
      quote floor rep 1 uncertainty = none := by
  have zero : 1 * 10^7 / (10^7 + uncertainty) = 0 := Nat.div_eq_of_lt (by omega)
  exact ⟨by omega, by simp [quote], by simp [quote,zero]⟩

theorem domain (floor rep p u : Nat) :
    quote floor rep p u ≠ none ↔
      0 < p ∧ 0 < p * 10^7 / (10^7 + u) ∧ rep * 10^18 ≤ (2^256 - 1) * p := by
  by_cases hp : p = 0
  · simp [hp,quote]
  have fit : Inv03.ceilQuot (rep * 10^18) p < 2^256 ↔ rep * 10^18 ≤ (2^256 - 1) * p := by
    rw [← Inv03.ceil_le _ _ _ (Nat.pos_of_ne_zero hp)]
    omega
  unfold quote
  rw [ite_eq_right hp, ← fit]
  split <;> simp_all <;> omega

theorem least_and_monotone (floor rep p u amount : Nat)
    (run : quote floor rep p u = some amount) :
    (∀ a, amount ≤ a ↔ floor ≤ a ∧ rep * 10^18 ≤ a * p) ∧
    ∀ q, p ≤ q → ∃ b, quote floor rep q u = some b ∧ b ≤ amount := by
  obtain ⟨hp,liq,fit⟩ := (domain floor rep p u).mp (by simp [run])
  have eq : amount = minimum floor rep p := by
    unfold quote at run
    split at run <;> simp_all
  rw [eq]
  refine ⟨fun a => sufficient _ _ _ a hp, ?_⟩
  intro q rise
  have hq := Nat.lt_of_lt_of_le hp rise
  have liquid := Nat.lt_of_lt_of_le liq (Nat.div_le_div_right (Nat.mul_le_mul_right (10^7) rise))
  have fits := (Inv03.ceil_le _ _ _ hq).mpr
    (Nat.le_trans fit (Nat.mul_le_mul_left (2^256 - 1) rise))
  have bound : Inv03.ceilQuot (rep * 10^18) q < 2^256 := by omega
  exact ⟨_, by simp [quote,Nat.ne_of_gt hq,Nat.ne_of_gt liquid,bound], monotonePrice _ _ _ _ hp rise⟩

/-- For either request route the quote uses supplied collateral, even if it
exceeds the returned minimum. The initial transfer is independently minimal. -/
theorem transfer (floor rep p u amount supplied : Nat)
    (run : quote floor rep p u = some amount) (enough : amount ≤ supplied) :
    rep ≤ Inv03.ceilQuot (supplied * p) (10^18) ∧
    ∀ a, Inv03.ceilQuot (supplied * p) (10^18) ≤ a ↔ supplied * p ≤ a * 10^18 := by
  have backed := (((least_and_monotone _ _ _ _ _ run).1 supplied).mp enough).2
  exact ⟨Nat.le_of_mul_le_mul_right
    (Nat.le_trans backed ((initialRep supplied p _).mp (Nat.le_refl _))) (by decide),
    initialRep supplied p⟩

end Inv48.Main8310
#print axioms Inv48.Main8310.constructor_boundary
#print axioms Inv48.Main8310.domain
#print axioms Inv48.Main8310.least_and_monotone
#print axioms Inv48.Main8310.transfer
