import Statoblast.Assumptions

/-! A diagnostic for a strategic-form game with uncertain payoffs. Policies
    are complete contingent strategies. An allowed change must be implementable
    at the information available. No projection onto a favored equilibrium. -/
namespace Statoblast.Robust

structure Game (Controller Profile : Type) where
  feasible : Profile → Prop
  change : List Controller → Profile → Profile → Prop
  distinct : ∀ members p q, change members p q → members.Nodup
  nonempty : ∀ members p q, change members p q → members ≠ []
  proper : ∀ members p q, change members p q → p ≠ q
  alternatives : ∀ members p q, change members p q → feasible q
  tolerance : List Controller → Nat
  lower : Controller → Profile → Int
  upper : Controller → Profile → Int
  consistent : ∀ i p, feasible p → lower i p ≤ upper i p

variable {I P : Type}

abbrev Utility (I P : Type) := I → P → Int

def sum (u : Utility I P) (members : List I) (p : P) :=
  (members.map fun i => u i p).sum

theorem sum_le {u v : Utility I P} (c : List I) (p : P)
    (bound : ∀ i, u i p ≤ v i p) : sum u c p ≤ sum v c p := by
  induction c with
  | nil => exact Int.le_refl _
  | cons i c ih =>
    simp only [sum, List.map_cons, List.sum_cons] at *
    exact Int.add_le_add (bound i) ih

def InBox (g : Game I P) (u : Utility I P) :=
  ∀ i, Assumptions.«A-VALUES» g.feasible (u i) (g.lower i) (g.upper i)

/-- Singleton changes give pure approximate Nash. For larger groups this
    tests ex ante transferable gains, with enforceable binding deviations. -/
def Stable (g : Game I P) (u : Utility I P) (p : P) :=
  g.feasible p ∧ ∀ c q, g.change c p q → sum u c q ≤ sum u c p + g.tolerance c

def Protected (g : Game I P) (good : P → Prop) :=
  ∀ u, InBox g u → ∀ p, Stable g u p → good p

def Escape (g : Game I P) (p : P) :=
  ∃ c q, g.change c p q ∧ sum g.upper c p + g.tolerance c < sum g.lower c q

/-- A single extremal assignment benefits every incumbent controller at p
    and disadvantages all alternative profiles simultaneously. Coalition
    totals are derived from individuals, even for overlapping coalitions. -/
theorem corner {g : Game I P} {p : P} (current : g.feasible p)
    (uncovered : ¬ Escape g p) : ∃ u, InBox g u ∧ Stable g u p := by
  classical
  let u := fun i q => if q = p then g.upper i q else g.lower i q
  have up : ∀ c, sum u c p = sum g.upper c p := by intro c; simp [sum, u]
  have low : ∀ c q, p ≠ q → sum u c q = sum g.lower c q := by
    intro c q ne
    simp [sum, u, Ne.symm ne]
  refine ⟨u, ?_, current, ?_⟩
  · intro i q legal
    have order := g.consistent i q legal
    unfold u
    split <;> omega
  · intro c q dev
    rw [up c, low c q (g.proper c p q dev)]
    exact Int.le_of_not_gt fun gain => uncovered ⟨c, q, dev, gain⟩

/-- Exact for the full rectangular uncertainty set. The necessary direction
    need not hold for a smaller set of jointly possible utility functions. -/
theorem protected_iff (g : Game I P) (good : P → Prop) :
    Protected g good ↔ ∀ p, g.feasible p → ¬ good p → Escape g p := by
  constructor
  · intro secure p feasible bad
    apply Classical.byContradiction
    intro missing
    obtain ⟨u, valid, stable⟩ := corner feasible missing
    exact bad (secure u valid p stable)
  · intro escape u valid p stable
    apply Classical.byContradiction
    intro bad
    obtain ⟨c, q, dev, strict⟩ := escape p stable.1 bad
    have before := sum_le (u := u) (v := g.upper) c p (fun i => (valid i p stable.1).2)
    have after := sum_le (u := g.lower) (v := u) c q
      (fun i => (valid i q (g.alternatives c p q dev)).1)
    have no := stable.2 c q dev
    omega

/-- A common stable profile is sufficient to avoid empty solution sets.
    This is stronger than permitting a different profile in each valuation. -/
theorem stable_for_all_iff (g : Game I P) (p : P) (feasible : g.feasible p) :
    (∀ u, InBox g u → Stable g u p) ↔
      ∀ c q, g.change c p q → sum g.upper c q ≤ sum g.lower c p + g.tolerance c := by
  constructor
  · intro all c q dev
    classical
    let u := fun i r => if r = p then g.lower i r else g.upper i r
    have valid : InBox g u := by
      intro i r legal
      have order := g.consistent i r legal
      unfold u
      split <;> omega
    have compare := (all u valid).2 c q dev
    simpa [sum, u, Ne.symm (g.proper c p q dev)] using compare
  · intro bounds u valid
    refine ⟨feasible, ?_⟩
    intro c q dev
    have before := sum_le (u := g.lower) (v := u) c p (fun i => (valid i p feasible).1)
    have after := sum_le (u := u) (v := g.upper) c q
      (fun i => (valid i q (g.alternatives c p q dev)).2)
    have le := bounds c q dev
    omega

/-- A common shift of both payoffs preserves behavior. Replacing the two
    correlated values with separate intervals may also allow a tie or reversal. -/
theorem correlation :
    (∀ shift : Int, 0 ≤ shift → shift ≤ 2 → shift < shift + 1) ∧
    ∃ a b : Int, 0 ≤ a ∧ a ≤ 2 ∧ 1 ≤ b ∧ b ≤ 3 ∧ b < a := by
  exact ⟨by intros; omega, 2, 1, by decide⟩

end Statoblast.Robust
