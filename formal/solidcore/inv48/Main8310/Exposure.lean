import Bounds

namespace Inv48.Main8310

/-- Production getter arithmetic. The constructor of a pool subtracts its
configured floor from maxUint128 before accepting its minimum commitment. -/
def collateralSide (base exposure : Nat) := base + Inv03.ceilQuot exposure 100
def repSide (exposure : Nat) := Inv03.ceilQuot exposure 100

theorem helper_bounds (base collateral rep : Nat)
    (floorBound : base < 2^128) (collateralWord : collateral < 2^256)
    (repWord : rep < 2^256) :
    collateralSide base collateral < 2^256 ∧ repSide rep < 2^256 := by
  unfold collateralSide repSide Inv03.ceilQuot
  omega

/-- Quote with checked addition and full-width input exposures. -/
def fromGetters (base collateral rep price uncertainty : Nat) : Option Nat :=
  if collateralSide base collateral < 2^256 then
    quote (collateralSide base collateral) (repSide rep) price uncertainty
  else none

theorem rejection_boundary (base collateral rep price uncertainty : Nat)
    (floorBound : base < 2^128) (collateralWord : collateral < 2^256)
    (repWord : rep < 2^256) :
    fromGetters base collateral rep price uncertainty ≠ none ↔
      0 < price ∧ 0 < price * 10^7 / (10^7 + uncertainty) ∧
        repSide rep * 10^18 ≤ (2^256 - 1) * price := by
  rw [fromGetters, ite_eq_left (helper_bounds _ _ _ floorBound collateralWord repWord).1, domain]

theorem fixed_exposures (base collateral rep p u amount : Nat)
    (success : fromGetters base collateral rep p u = some amount) :
    amount < 2^256 ∧
    (∀ a, amount ≤ a ↔ collateralSide base collateral ≤ a ∧ repSide rep * 10^18 ≤ a * p) ∧
    ∀ q, p ≤ q → ∃ b, fromGetters base collateral rep q u = some b ∧ b ≤ amount := by
  unfold fromGetters at *
  split at success
  · rename_i fits
    have result := least_and_monotone _ _ _ _ _ success
    have bound := ((domain _ _ _ _).mp (by rw [success]; simp)).2.2
    refine ⟨?_, result.1, ?_⟩
    · have h := (result.1 (2^256-1)).mpr ⟨by omega,bound⟩
      omega
    · intro q rise
      rw [ite_eq_left fits]
      exact result.2 q rise
  · contradiction

/-- Characterize the two uint128 width checks on the funding legs.
The halt and bounty guards may independently prevent submission. -/
def fundingLegs (base collateral rep p u supplied : Nat) : Option (Nat × Nat) := do
  let minimum ← fromGetters base collateral rep p u
  let initial := Inv03.ceilQuot (supplied * p) (10^18)
  if minimum ≤ supplied ∧ supplied < 2^128 ∧ initial < 2^128 then
    some (supplied, initial)
  else none

theorem legs (base collateral rep p u supplied weth initial : Nat)
    (success : fundingLegs base collateral rep p u supplied = some (weth,initial)) :
    weth = supplied ∧ weth < 2^128 ∧ initial < 2^128 ∧ repSide rep ≤ initial ∧
    (∀ a, initial ≤ a ↔ supplied * p ≤ a * 10^18) := by
  unfold fundingLegs at success
  cases h : fromGetters base collateral rep p u with
  | none => simp [h] at success
  | some amount =>
    simp only [h, bind, Option.bind] at success
    split at success
    · rename_i bounds
      obtain ⟨rfl,rfl⟩ := Prod.mk.inj (Option.some.inj success)
      unfold fromGetters at h
      split at h
      · exact ⟨rfl,bounds.2.1,bounds.2.2,transfer _ _ _ _ _ _ h bounds.1⟩
      · contradiction
    · contradiction

/-- The nonintegral price distinguishes upward rounding on supplied collateral
from both rounding down and charging against the minimum. -/
theorem examples :
    fromGetters 7 11 101 (10^18) 1 = some 8 ∧
    fromGetters 7 11 (2^256-1) 2 1 = none ∧
    fromGetters 7 11 101 (5*10^17+1) 1 = some 8 ∧
    fundingLegs 7 11 101 (5*10^17+1) 1 8 = some (8,5) ∧
    fundingLegs 7 11 101 (5*10^17+1) 1 10 = some (10,6) := by decide

end Inv48.Main8310
#print axioms Inv48.Main8310.helper_bounds
#print axioms Inv48.Main8310.rejection_boundary
#print axioms Inv48.Main8310.fixed_exposures
#print axioms Inv48.Main8310.legs
#print axioms Inv48.Main8310.examples
