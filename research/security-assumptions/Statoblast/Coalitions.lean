import Std

/-! Compare *whole* policies in common transferable utility units. Positive
    signed components increase the coalition's value. An accounting partition
    is required, so a sale replaces the position, and internal transfers cancel.
    Each alternative and its baseline use the same distribution of worlds. -/
namespace Statoblast.Coalitions

structure Position where
  realized : Int
  retained : Int
  costs : Int
  outside : Int
  deriving Repr, DecidableEq

def Position.core (x : Position) := x.realized + x.retained - x.costs
def Position.total (x : Position) := x.core + x.outside

structure Scenario where
  weight : Nat
  baseline : Position
  alternative : Position
  falseUse : Bool
  deriving Repr, DecidableEq

/-- False use is assessed against the independent reference after a deviation
    from a truthful baseline. Count all worlds in the utility comparison. -/
def falseMass (worlds : List Scenario) : Nat :=
  (worlds.map fun s => if s.falseUse then s.weight else 0).sum

def weight (worlds : List Scenario) : Nat := (worlds.map Scenario.weight).sum

def delta (f : Position → Int) (worlds : List Scenario) : Int :=
  (worlds.map fun s => (s.weight : Int) * (f s.alternative - f s.baseline)).sum

def CausesFalse (worlds : List Scenario) := 0 < falseMass worlds

theorem decomposition (ws : List Scenario) :
    delta Position.total ws = delta Position.core ws + delta Position.outside ws := by
  induction ws with
  | nil => rfl
  | cons s rest ih =>
    have step : s.alternative.total - s.baseline.total =
        (s.alternative.core - s.baseline.core) + (s.alternative.outside - s.baseline.outside) := by
      unfold Position.total
      omega
    simp only [delta, List.map_cons, List.sum_cons] at *
    rw [step, Int.mul_add]
    omega

theorem core_decomposition (ws : List Scenario) :
    delta Position.core ws = delta Position.realized ws + delta Position.retained ws -
      delta Position.costs ws := by
  induction ws with
  | nil => rfl
  | cons s rest ih =>
    have step : s.alternative.core - s.baseline.core =
        (s.alternative.realized - s.baseline.realized) +
        (s.alternative.retained - s.baseline.retained) -
        (s.alternative.costs - s.baseline.costs) := by
      unfold Position.core
      omega
    simp only [delta, List.map_cons, List.sum_cons] at *
    rw [step, Int.mul_sub, Int.mul_add]
    omega

/-- Each plan in the domain names a coalition, one feasible coordinated
    deviation and its paired baseline. Use a single measure per comparison. -/
structure Game (Plan : Type) where
  feasible : Plan → Prop
  worlds : Plan → List Scenario

variable {P : Type}

def AtRisk (g : Game P) (p : P) := g.feasible p ∧ CausesFalse (g.worlds p)

def Deterred (g : Game P) := ∀ p, AtRisk g p → delta Position.total (g.worlds p) ≤ 0

def StrictLoss (g : Game P) := ∀ p, AtRisk g p → delta Position.total (g.worlds p) < 0

/-- For one coalition, one baseline and an unchanged response model. Appending
two weighted tables implements a private lottery with relative odds equal
to the total weights. Rescale if needed before applying this criterion. -/
def ClosedUnderMix (g : Game P) : Prop :=
  ∀ p q, g.feasible p → g.feasible q →
    ∃ z, g.feasible z ∧ g.worlds z = g.worlds p ++ g.worlds q

def NoGain (g : Game P) : Prop :=
  ∀ p, g.feasible p → delta Position.total (g.worlds p) ≤ 0

private theorem append_mass (p q : List Nat) : (p ++ q).sum = p.sum + q.sum := by
  induction p with
  | nil => simp
  | cons x xs ih => simp [ih, Nat.add_assoc]

private theorem append_delta (p q : List Int) : (p ++ q).sum = p.sum + q.sum := by
  induction p with
  | nil => simp
  | cons x xs ih => simp [ih, Int.add_assoc]

/-- Each extra copy retains positive false mass, while adding at least one
tick of gain to the numerator. The denominator remains positive. -/
private theorem mix_gain {g : Game P} (closed : ClosedUnderMix g) {p q : P}
    (risk : AtRisk g p) (ok : g.feasible q) (gain : 0 < delta Position.total (g.worlds q))
    (n : Nat) :
    ∃ z, AtRisk g z ∧ delta Position.total (g.worlds p) + (n : Int) ≤
      delta Position.total (g.worlds z) := by
  induction n with
  | zero => exact ⟨p, risk, by simp⟩
  | succ n ih =>
    obtain ⟨z, ⟨possible, bad⟩, lower⟩ := ih
    obtain ⟨v, feasible, combined⟩ := closed z q possible ok
    refine ⟨v, ⟨feasible, ?_⟩, ?_⟩
    · simp only [CausesFalse, falseMass, combined, List.map_append, append_mass] at bad ⊢
      omega
    · simp only [delta, combined, List.map_append, append_delta] at lower gain ⊢
      omega

theorem deterrence_under_mixing {g : Game P} (closed : ClosedUnderMix g)
    (reachable : ∃ p, AtRisk g p) : Deterred g ↔ NoGain g := by
  constructor
  · intro deter q feasible
    apply Int.le_of_not_gt
    intro gain
    obtain ⟨p, risk⟩ := reachable
    obtain ⟨z, bad, lower⟩ := mix_gain closed risk feasible gain
      ((-delta Position.total (g.worlds p)).toNat + 1)
    have upper := deter z bad
    omega
  · exact fun none p risk => none p risk.1

/-- Independent external bounds in probability-weighted numerators. The
    bounds are fixed before evaluating the mechanism's net security margin. -/
def AOutside (g : Game P) (cap : P → Int) :=
  ∀ p, AtRisk g p → delta Position.outside (g.worlds p) ≤ cap p

def AInventory (g : Game P) (cap : P → Int) :=
  ∀ p, AtRisk g p → delta Position.retained (g.worlds p) ≤ cap p

def ACost (g : Game P) (floor : P → Int) :=
  ∀ p, AtRisk g p → floor p ≤ delta Position.costs (g.worlds p)

/-- A joint bound can use dependencies among inventory prices, costs and
    outside value. The realized leg is kept separate. -/
def AJoint (g : Game P) (cap : P → Int) :=
  ∀ p, AtRisk g p → delta Position.retained (g.worlds p) + delta Position.outside (g.worlds p)
      - delta Position.costs (g.worlds p) ≤ cap p

theorem separate_implies_joint {g : Game P} {out inv cost : P → Int}
    (ho : AOutside g out) (hi : AInventory g inv) (hc : ACost g cost) :
    AJoint g (fun p => inv p + out p - cost p) := by
  intro p risk
  have a := ho p risk
  have b := hi p risk
  have c := hc p risk
  dsimp only
  omega

theorem certificate {g : Game P} {cap : P → Int} (bound : AJoint g cap)
    (margin : ∀ p, AtRisk g p → delta Position.realized (g.worlds p) + cap p ≤ 0) :
    Deterred g := by
  intro p risk
  rw [decomposition, core_decomposition]
  specialize bound p risk
  specialize margin p risk
  omega

theorem strict_certificate {g : Game P} {cap : P → Int} (bound : AJoint g cap)
    (margin : ∀ p, AtRisk g p → delta Position.realized (g.worlds p) + cap p < 0) :
    StrictLoss g := by
  intro p risk
  rw [decomposition, core_decomposition]
  specialize bound p risk
  specialize margin p risk
  omega

/-- A sharp robustness test *within* a rectangular uncertainty class where
    every external increment through the cap really is possible for each plan. -/
def Robust (g : Game P) (cap : P → Int) :=
  ∀ p, AtRisk g p → ∀ e : Int, e ≤ cap p → delta Position.realized (g.worlds p) + e ≤ 0

theorem robust_iff (g : Game P) (cap : P → Int) :
    Robust g cap ↔ ∀ p, AtRisk g p → delta Position.realized (g.worlds p) + cap p ≤ 0 := by
  constructor
  · exact fun h p risk => h p risk (cap p) (Int.le_refl _)
  · intro h p risk e le
    specialize h p risk
    omega

theorem unreachable (g : Game P) (safe : ∀ p, ¬ AtRisk g p) : StrictLoss g :=
  fun p risk => False.elim (safe p risk)

/-- For any fixed finite counterfactual loss, an unrestricted additional
    payment per false use can strictly reverse the comparison. -/
theorem arbitrary_external (ws : List Scenario) (risk : CausesFalse ws) :
    ∃ b : Nat, 0 < delta Position.total ws + (b : Int) * falseMass ws := by
  let d := delta Position.total ws
  let b := (-d).toNat + 1
  refine ⟨b, ?_⟩
  have m : (1 : Int) ≤ falseMass ws := by unfold CausesFalse at risk; omega
  have le := Int.mul_le_mul_of_nonneg_left m (by omega : (0 : Int) ≤ (b : Int))
  rw [Int.mul_one] at le
  unfold b d at *
  omega

/-- Redistribution is measured in net gains relative to the same baseline. -/
def Improvement (ys : List Int) : Prop :=
  (∀ y ∈ ys, 0 ≤ y) ∧ ∃ y ∈ ys, 0 < y

def Reallocates (xs ys : List Int) := ys.length = xs.length ∧ ys.sum = xs.sum

/-- Only use completeness when arbitrary binding zero-sum side payments
    really can be enforced. Otherwise positive total gain is just a screen. -/
def ATransfers (xs : List Int) (possible : List Int → Prop) : Prop :=
  ∀ ys, Reallocates xs ys → possible ys

private theorem nonnegative {xs : List Int} (h : ∀ y ∈ xs, 0 ≤ y) : 0 ≤ xs.sum := by
  induction xs with
  | nil => exact Int.le_refl _
  | cons a xs ih =>
    simp only [List.mem_cons, forall_eq_or_imp] at h
    rw [List.sum_cons]
    exact Int.add_nonneg h.1 (ih h.2)

theorem improvement_positive {ys : List Int} (h : Improvement ys) : 0 < ys.sum := by
  induction ys with
  | nil => simp [Improvement] at h
  | cons x xs ih =>
    obtain ⟨nonneg, y, member, pos⟩ := h
    have head := nonneg x (by simp)
    have tail : ∀ z ∈ xs, 0 ≤ z := fun z hz => nonneg z (by simp [hz])
    rw [List.sum_cons]
    rcases List.mem_cons.mp member with rfl | later
    · have htail := nonnegative tail
      omega
    · have htail := ih ⟨tail, y, later, pos⟩
      omega

private theorem zeroSum (n : Nat) : (List.replicate n (0 : Int)).sum = 0 := by
  induction n with
  | zero => rfl
  | succ n ih => simp [List.replicate_succ, ih]

theorem transfers_iff {xs : List Int} {possible : List Int → Prop}
    (free : ATransfers xs possible) :
    (∃ ys, possible ys ∧ Reallocates xs ys ∧ Improvement ys) ↔ 0 < xs.sum := by
  constructor
  · rintro ⟨ys, _, ⟨_, same⟩, good⟩
    rw [← same]
    exact improvement_positive good
  · intro gain
    cases xs with
    | nil => contradiction
    | cons x xs =>
      let ys := (x :: xs).sum :: List.replicate xs.length (0 : Int)
      have alloc : Reallocates (x :: xs) ys := by simp [Reallocates, ys, zeroSum]
      refine ⟨ys, free ys alloc, alloc, ?_, _, List.mem_cons_self, gain⟩
      intro y mem
      rcases List.mem_cons.mp mem with rfl | tail
      · omega
      · have : y = 0 := (List.mem_replicate.mp tail).2
        omega

def origin : Position := ⟨0, 0, 0, 0⟩
def one (p : Position) : List Scenario := [⟨1, origin, p, true⟩]

theorem ties :
    Deterred (⟨fun _ => True, fun _ => one ⟨-4, 3, 1, 2⟩⟩ : Game Unit) ∧
    ¬ StrictLoss (⟨fun _ => True, fun _ => one ⟨-4, 3, 1, 2⟩⟩ : Game Unit) := by
  exact ⟨fun _ _ => by change (0 : Int) ≤ 0; decide, fun h => (by decide : ¬ (0 : Int) < 0) (h () ⟨trivial, by
    unfold CausesFalse; decide⟩)⟩

theorem profitable_lottery :
    let bad := one ⟨-1, 0, 0, 0⟩
    let safe := [Scenario.mk 1 origin ⟨2, 0, 0, 0⟩ false]
    delta Position.total bad < 0 ∧ falseMass safe = 0 ∧
    falseMass (bad ++ safe) = 1 ∧ weight (bad ++ safe) = 2 ∧
    delta Position.total (bad ++ safe) = 1 := by decide

theorem failed_attempts_count :
    delta Position.total [⟨1, origin, ⟨4, 0, 1, 0⟩, true⟩,
      ⟨4, origin, ⟨0, 0, 1, 0⟩, false⟩] = -1 := by decide

theorem shared_cost :
    delta Position.total (one ⟨5, 0, 10, 0⟩) < 0 ∧
    delta Position.total (one ⟨7, 0, 10, 0⟩) < 0 ∧
    delta Position.total (one ⟨12, 0, 10, 0⟩) > 0 := by decide

theorem compensation_needed :
    0 < ([5, -4] : List Int).sum ∧ ¬ Improvement [5, -4] ∧ Improvement [1, 0] := by
  simp [Improvement]

theorem separate_peaks :
    let a : Position := ⟨-6, 4, 0, 1⟩
    let b : Position := ⟨-6, 1, 0, 4⟩
    a.total < 0 ∧ b.total < 0 ∧
    0 < a.realized + max a.retained b.retained + max a.outside b.outside := by decide

end Statoblast.Coalitions
