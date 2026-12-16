import Inv40Thresholds
namespace Inv40.Admission8310

/-- Zoltar._forkThresholdAttoRep rounds the quotient up exactly when
there is a remainder. The bound also excludes a checked increment overflow. -/
theorem threshold (s d : Nat) (configured : 1 < d) :
    (∀ k, fork s d ≤ k ↔ s ≤ k*d) ∧ (fork s d = 0 ↔ s = 0) ∧ fork s d ≤ s := by
  have pos : 0 < d := by omega
  have zero := fork_le s d 0 pos
  simp only [Nat.zero_mul] at zero
  exact ⟨fun k => fork_le s d k pos, by omega,
    (fork_le s d s pos).mpr (Nat.le_mul_of_pos_right s pos)⟩

/-- The current source writes S - H directly into childSupplyCapAttoRep.
It equals the post-admission parent supply plus the net credit, including
when a fractional haircut rounds to zero. -/
theorem admission (s d b : Nat) (configured : 1 < d) (minimum : 5 ≤ b) :
    let t := fork s d
    let h := t / b
    let credit := t - h
    5*h ≤ t ∧ credit + h = t ∧ s - h = s - t + credit ∧ s - h ≤ s := by
  have enough := (threshold s d configured).2.2
  have bound := Nat.mul_le_mul_right (fork s d / b) minimum
  have fit := Nat.div_mul_le_self (fork s d) b
  rw [Nat.mul_comm] at fit
  dsimp only
  omega

/-- A successful genesis retirement increases burnedGenesisAttoRep.
The captured gross baseline no longer follows the live external supply. -/
theorem genesis (gross burned d : Nat) (solvent : burned ≤ gross) (configured : 1 < d) :
    let s := gross - burned
    let t := fork s d
    s + burned = gross ∧ burned + t ≤ gross ∧ s + burned - (burned + t) = s - t := by
  have enough := (threshold (gross - burned) d configured).2.2
  dsimp only
  omega

end Inv40.Admission8310
#print axioms Inv40.Admission8310.threshold
#print axioms Inv40.Admission8310.admission
#print axioms Inv40.Admission8310.genesis
