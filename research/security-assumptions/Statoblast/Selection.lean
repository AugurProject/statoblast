import Std

/-! A local test for backward induction in a perfect-information tree.
    Alternatives include silence. An admissible child result includes every
    component of continuation payoffs that the current player can value. -/
namespace Statoblast.Selection

variable {A Y : Type}

structure Node (Action Result : Type) where
  child : Action → Result → Prop
  value : Action → Result → Int

/-- A strategy fixes a credible continuation after every action, including
    unchosen ones. This definition evaluates one node with a tolerance. -/
def Rational (g : Node A Y) (ε : Nat) (a : A) (plan : A → Y) : Prop :=
  (∀ b, g.child b (plan b)) ∧ ∀ b, g.value b (plan b) ≤ g.value a (plan a) + ε

def Supported (g : Node A Y) (ε : Nat) (a : A) (y : Y) : Prop :=
  ∃ plan, Rational g ε a plan ∧ plan a = y

/-- In a finite game, the universal-existential condition says that the
    realized value plus ε clears the largest of the action-specific minima. -/
theorem supported_iff {g : Node A Y} {a : A} {y : Y} {ε : Nat} :
    Supported g ε a y ↔
      g.child a y ∧ ∀ b, ∃ z, g.child b z ∧ g.value b z ≤ g.value a y + ε := by
  constructor
  · rintro ⟨plan, ⟨credible, best⟩, rfl⟩
    exact ⟨credible a, fun b => ⟨plan b, credible b, best b⟩⟩
  · rintro ⟨child, options⟩
    classical
    let plan := fun b => if b = a then y else Classical.choose (options b)
    have chosen : plan a = y := by simp [plan]
    refine ⟨plan, ⟨?_, ?_⟩, chosen⟩
    · intro b
      by_cases eq : b = a
      · rwa [eq, chosen]
      · simp only [plan, if_neg eq]
        exact (Classical.choose_spec (options b)).1
    · intro b
      rw [chosen]
      by_cases eq : b = a
      · rw [eq, chosen]
        omega
      · simp only [plan, if_neg eq]
        exact (Classical.choose_spec (options b)).2

/-- This is a derived exclusion test on a specified game. It says precisely
    when *all* supported plays at this node satisfy the desired property. -/
theorem every_iff (g : Node A Y) (ε : Nat) (good : A → Y → Prop) :
    (∀ a y, Supported g ε a y → good a y) ↔
      ∀ a y, g.child a y → ¬ good a y →
        ∃ b, ∀ z, g.child b z → g.value a y + ε < g.value b z := by
  constructor
  · intro all a y child bad
    apply Classical.byContradiction
    intro no
    apply bad
    apply all a y
    refine supported_iff.mpr ⟨child, ?_⟩
    intro b
    apply Classical.byContradiction
    intro none
    apply no
    refine ⟨b, ?_⟩
    intro z possible
    exact Int.lt_of_not_ge (fun le => none ⟨z, possible, le⟩)
  · intro better a y reachable
    apply Classical.byContradiction
    intro bad
    obtain ⟨child, low⟩ := supported_iff.mp reachable
    obtain ⟨b, beats⟩ := better a y child bad
    obtain ⟨z, possible, le⟩ := low b
    exact (Int.not_lt.mpr le) (beats z possible)

/-- Distinct from a utility forecast. This theorem checks a barrier once
    independent upper and lower bounds on the compared continuations are known. -/
theorem excludes {g : Node A Y} {a b : A} {y : Y} {high low : Int} {ε : Nat}
    (upper : g.value a y ≤ high)
    (lower : ∀ z, g.child b z → low ≤ g.value b z)
    (gap : high + ε < low) : ¬ Supported g ε a y := by
  intro chosen
  obtain ⟨z, child, value⟩ := (supported_iff.mp chosen).2 b
  have bound := lower z child
  omega

/-! A two-stage game. The first player can settle correctly for 2, or
    delegate. The second player gets 0 on both answers, and hence is free to
    mix. The first gets 4 after a correct delegation and 0 after a wrong one. -/
namespace Mixing

def game : Node Bool Bool where
  child delegate truth := delegate = true ∨ truth = true
  value delegate truth := if delegate then (if truth then 4 else 0) else 2

theorem pure_nonempty : Supported game 0 false true := by
  apply supported_iff.mpr
  refine ⟨Or.inr rfl, ?_⟩
  intro b
  cases b
  · exact ⟨true, Or.inr rfl, by decide⟩
  · exact ⟨false, Or.inl rfl, by decide⟩

theorem every_pure (a y : Bool) (h : Supported game 0 a y) : y = true := by
  obtain ⟨possible, low⟩ := supported_iff.mp h
  obtain ⟨z, _, le⟩ := low false
  cases a <;> cases y <;> simp_all [game]

/-- Weights of a behavioral continuation policy and terminal payoffs.
    The second player's utility is identically zero at this subgame. -/
def DelegationBest (good bad : Nat) : Prop :=
  good + bad > 0 ∧ 2 * (good + bad) ≤ 4 * good ∧
  (∀ otherGood otherBad : Nat, otherGood + otherBad = good + bad →
    0 * otherGood + 0 * otherBad ≤ 0 * good + 0 * bad)

theorem mixed_can_fail : ∃ good bad, DelegationBest good bad ∧ 0 < bad ∧
    2 * (good + bad) < 4 * good := by
  exact ⟨3, 1, ⟨by decide, by decide, by intros; simp⟩, by decide, by decide⟩

end Mixing
end Statoblast.Selection
