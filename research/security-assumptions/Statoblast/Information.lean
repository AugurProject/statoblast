import Std

/-! A result consumer sees a transcript up to its last effective decision.
    The transcript may include credible signals conveyed by other participants.
    This file separates informational possibility from incentives to report. -/
namespace Statoblast.Information

variable {W O Y : Type}

/-- Environments in scope are represented by W. The accepted answers in a world
    are specified independently of declarations and payouts. -/
def AAnswer (accept : W → Y → Prop) : Prop :=
  ∀ w, ∃ y, accept w y ∧ ∀ z, accept w z → z = y

def ASeparate (see : W → O) (truth : W → Y) : Prop :=
  ∀ u v, see u = see v → truth u = truth v

/-- A weaker target with several acceptable results. Pairwise overlap alone
    need not give a common action for a whole information set. -/
def ACommon (see : W → O) (accept : W → Y → Prop) : Prop :=
  ∀ o, (∃ w, see w = o) → ∃ y, ∀ w, see w = o → accept w y

def Works (see : W → O) (accept : W → Y → Prop) (policy : O → Y) : Prop :=
  ∀ w, accept w (policy (see w))

theorem common_iff [Nonempty Y] (see : W → O) (accept : W → Y → Prop) :
    ACommon see accept ↔ ∃ policy, Works see accept policy := by
  constructor
  · intro h
    have all : ∀ o, ∃ y, ∀ w, see w = o → accept w y := by
      intro o
      by_cases existsWorld : ∃ w, see w = o
      · exact h o existsWorld
      · exact ⟨Classical.choice (inferInstance : Nonempty Y), fun w eq => False.elim (existsWorld ⟨w, eq⟩)⟩
    exact ⟨fun o => Classical.choose (all o), fun w => Classical.choose_spec (all (see w)) w rfl⟩
  · rintro ⟨p, works⟩ o _
    refine ⟨p o, ?_⟩
    rintro w rfl
    exact works w

theorem separation_iff [Nonempty Y] (see : W → O) (truth : W → Y) :
    ASeparate see truth ↔ ∃ p : O → Y, ∀ w, p (see w) = truth w := by
  constructor
  · intro h
    apply (common_iff see (fun w y => y = truth w)).mp
    rintro o ⟨w, rfl⟩
    exact ⟨truth w, fun v e => h w v e.symm⟩
  · rintro ⟨p, correct⟩ u v eq
    rw [← correct u, ← correct v, eq]

theorem exact_has_answer (truth : W → Y) : AAnswer (fun w y => y = truth w) :=
  fun w => ⟨truth w, rfl, fun _ e => e⟩

/-- An earlier observation may be enough, so every refinement is enough.
    A later observation may arrive after the useful decision. -/
theorem refineObservation {O' : Type} {early : W → O} {richer : W → O'}
    {truth : W → Y} (h : ASeparate early truth)
    (refines : ∀ u v, richer u = richer v → early u = early v) :
    ASeparate richer truth := fun u v eq => h u v (refines u v eq)

theorem indistinguishable {see : W → O} {truth : W → Y} {u v : W}
    (same : see u = see v) (different : truth u ≠ truth v)
    (policy : O → Y) :
    policy (see u) ≠ truth u ∨ policy (see v) ≠ truth v := by
  by_cases a : policy (see u) = truth u
  · exact Or.inr fun b => different (a.symm.trans ((congrArg policy same).trans b))
  · exact Or.inl a

/-- If either answer could be true at the same observation, a randomized
    binary policy has worst-case error at least one half. Probabilities are
    integer masses over a common scale. -/
theorem randomization_bound {yes no total : Nat}
    (mass : yes + no = total) :
    total ≤ 2 * yes ∨ total ≤ 2 * no := by omega

theorem error_floor_sharp (total : Nat) :
    ∃ yes no : Nat, yes + no = total ∧
      ∀ a b : Nat, a + b = total → max yes no ≤ max a b := by
  refine ⟨total / 2, total - total / 2, by omega, ?_⟩
  intro a b mass
  have bound := randomization_bound mass
  omega

theorem differentAnswers : ¬ ASeparate (fun _ : Bool => ()) id := by
  intro h
  have contra := h true false rfl
  contradiction

theorem optionalUniqueness :
    ACommon (fun _ : Bool => ()) (fun _ (_ : Bool) => True) ∧
    ¬ AAnswer (fun (_ : Bool) (_ : Bool) => True) := by
  constructor
  · exact fun _ _ => ⟨true, fun _ _ => trivial⟩
  · intro h
    obtain ⟨y, _, unique⟩ := h true
    exact Bool.noConfusion ((unique true trivial).trans (unique false trivial).symm)

/-- In a two-world complete-information game, the two states have exactly
    the same equilibrium correspondences whenever all unilateral preference
    comparisons and feasible deviations are identical. -/
structure Game (Profile Player : Type) where
  deviates : Player → Profile → Profile → Prop
  utility : Player → Profile → Int

variable {P I : Type}

def Nash (g : Game P I) (p : P) : Prop :=
  ∀ i q, g.deviates i p q → g.utility i q ≤ g.utility i p

def SameComparisons (g h : Game P I) : Prop :=
  ∀ i p q, (g.deviates i p q ∧ g.utility i p < g.utility i q) ↔
    (h.deviates i p q ∧ h.utility i p < h.utility i q)

theorem sameEquilibria {g h : Game P I} (eq : SameComparisons g h) (p : P) :
    Nash g p ↔ Nash h p := by
  constructor
  · intro best i q feasible
    apply Int.le_of_not_gt
    intro gain
    obtain ⟨dev, better⟩ := (eq i p q).mpr ⟨feasible, gain⟩
    exact Int.not_lt.mpr (best i q dev) better
  · intro best i q feasible
    apply Int.le_of_not_gt
    intro gain
    obtain ⟨dev, better⟩ := (eq i p q).mp ⟨feasible, gain⟩
    exact Int.not_lt.mpr (best i q dev) better

theorem commonEquilibriumObstruction {g h : Game P I} {x y : Y}
    (distinct : x ≠ y) (eq : SameComparisons g h) (existsEq : ∃ p, Nash g p)
    (result : P → Y) :
    ¬ ((∀ p, Nash g p → result p = x) ∧ (∀ p, Nash h p → result p = y)) := by
  obtain ⟨p, best⟩ := existsEq
  intro both
  exact distinct ((both.1 p best).symm.trans (both.2 p ((sameEquilibria eq p).mp best)))

end Statoblast.Information
