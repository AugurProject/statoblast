import Clock8310

namespace Inv15.Main8310

/-- getForkSchedule starts the eight-week choice window at the later of
the native fork and parent activation. One week of recapitalization follows. -/
def deadline (fork activation : Nat) := max fork activation + 8*7*86400 + 7*86400

/-- Successful child activations along an arbitrary finite ancestry. An
origin passes its native fork timestamp through unchanged. An active parent
uses the first active second even if its native fork preceded activation. -/
inductive Branch : Nat → Nat → Prop
  | originChild (fork activation : Nat) (finalizable : deadline fork 0 ≤ activation) :
      Branch activation fork
  | child {parent inherited} (active : Branch parent inherited)
      (fork activation : Nat) (finalizable : deadline fork parent ≤ activation) :
      Branch activation (forward true true parent inherited fork)

theorem anchor {a i : Nat} (branch : Branch a i) : i < a := by
  induction branch with
  | originChild fork activation finalizable =>
    unfold deadline at finalizable
    omega
  | child active fork activation finalizable ih =>
    unfold deadline at finalizable
    simp [forward]
    omega

/-- The inferred anchor makes both subtractions safe. The native-to-logical
direction cannot exhaust uint48 before native time itself does. -/
theorem native_history {a i : Nat} (branch : Branch a i) (wall : Nat)
    (start : a-1 ≤ wall) (word : wall < 2^48) :
    i ≤ a-1 ∧ forward true false a i wall ≤ wall ∧
      inverse a i (forward true false a i wall) = wall := by
  have base := anchor branch
  have equation := running a i wall base start
  have bounded : forward true false a i wall ≤ wall := by omega
  exact ⟨by omega,bounded,(native_roundtrip _ _ _ base start word (by omega)).1⟩

theorem logical_history {a i : Nat} (branch : Branch a i) (logical : Nat)
    (start : i ≤ logical) (nativeWord : inverse a i logical < 2^48) :
    forward true false a i (inverse a i logical) = logical := by
  have base := anchor branch
  have logicalWord : logical < 2^48 := by unfold inverse at nativeWord; omega
  exact (logical_roundtrip _ _ _ base start logicalWord nativeWord).1

/-- A pre-activation fork fixes reporting at the first active second.
The historical display conversion of that same instant is the plateau. -/
theorem early_fork (a i fork now : Nat) (positive : 0 < fork)
    (early : fork < a) (past : fork ≤ now) :
    current a i fork now = i + 1 ∧ forward true false a i fork = i := by
  simp [current, Nat.ne_of_gt positive, Nat.min_eq_left past, forward, early,
    Nat.sub_eq_zero_of_le (Nat.le_of_lt early)]

end Inv15.Main8310
#print axioms Inv15.Main8310.anchor
#print axioms Inv15.Main8310.native_history
#print axioms Inv15.Main8310.logical_history
#print axioms Inv15.Main8310.early_fork
