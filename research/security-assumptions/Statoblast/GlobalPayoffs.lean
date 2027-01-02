import Statoblast.System

/-! Complete pure policies, one service trace per profile. No fixed scale for
the level of unobserved value. Only directional differences are bounded. -/
namespace Statoblast.GlobalPayoffs
open Robust Service System

variable {I P J Y : Type}

/-- Cap on controller i's extra preference for p over q. Taking the shortest
paths through intermediate comparisons enforces the triangle law. -/
structure Limits (I P : Type) where
  d : I → P → P → Nat
  self : ∀ i p, d i p p = 0
  triangle : ∀ i p q r, d i p r ≤ d i p q + d i q r

/-- External valuation data, a relative alternative to absolute A-VALUES.
Here base is the independently valued component, u is total utility. -/
def Relative (base : Utility I P) (bound : Limits I P) (u : Utility I P) :=
  ∀ i p q, (u i p - base i p) - (u i q - base i q) ≤ bound.d i p q

def totalCap (b : Limits I P) (c : List I) (p q : P) : Int :=
  (c.map fun i => (b.d i p q : Int)).sum

def improves (g : Game I P) (base : Utility I P) (b : Limits I P) (p : P) :=
  ∃ c q, g.change c p q ∧
    sum base c p + g.tolerance c + totalCap b c p q < sum base c q

def extreme (base : Utility I P) (b : Limits I P) (p : P) : Utility I P :=
  fun i q => base i q - b.d i p q

theorem allowed (base : Utility I P) (b : Limits I P) (p : P) :
    Relative base b (extreme base b p) := by
  intro i x y
  have triangle := b.triangle i p x y
  unfold extreme
  omega

theorem difference {u base : Utility I P} {b : Limits I P}
    (h : Relative base b u) (c : List I) (p q : P) :
    sum u c p - sum u c q ≤ sum base c p - sum base c q + totalCap b c p q := by
  induction c with
  | nil => simp [sum, totalCap]
  | cons i c ih =>
    have step := h i p q
    simp only [sum, totalCap, List.map_cons, List.sum_cons] at *
    omega

theorem sharp (base : Utility I P) (b : Limits I P) (c : List I) (p q : P) :
    sum (extreme base b p) c p - sum (extreme base b p) c q =
      sum base c p - sum base c q + totalCap b c p q := by
  induction c with
  | nil => simp [sum, totalCap]
  | cons i c ih =>
    simp only [sum, totalCap, List.map_cons, List.sum_cons, extreme, b.self] at *
    omega

/-- The same adverse table works simultaneously for every coalition and
alternative at p, even when those alternatives overlap across markets. -/
theorem possible (g : Game I P) (base : Utility I P) (b : Limits I P) (p : P) :
    (∃ u, Relative base b u ∧ Stable g u p) ↔ g.feasible p ∧ ¬ improves g base b p := by
  constructor
  · rintro ⟨u, h, ok, best⟩
    refine ⟨ok, ?_⟩
    rintro ⟨c, q, change, gap⟩
    have tight := difference h c p q
    have chosen := best c q change
    omega
  · rintro ⟨ok, no⟩
    refine ⟨_, allowed base b p, ok, ?_⟩
    intro c q change
    have bound := sharp base b c p q
    have weak := Int.le_of_not_gt (fun gap => no ⟨c, q, change, gap⟩)
    omega

/-- One table denying an opportunity across all candidate plays. -/
def missing (s : Offer P J Y) (g : Game I P) (base : Utility I P)
    (b : Limits I P) (n : Need s) :=
  ∃ u, Relative base b u ∧ ∀ p, g.feasible p → Witness s p n →
    ∃ c q, g.change c p q ∧ sum u c p + g.tolerance c < sum u c q

def reliable (s : Offer P J Y) (g : Game I P) (base : Utility I P) (b : Limits I P) :=
  ∀ u, Relative base b u → Baseline (actual s g u) s.advertised s.jobs s.priced

theorem global_iff (s : Offer P J Y) (g : Game I P) (base : Utility I P) (b : Limits I P) :
    reliable s g base b ↔ FixedTriggers s.scope ∧ Accounting s.scope ∧
      (∀ p, g.feasible p → ¬ Good s p → improves g base b p) ∧
      ∀ n, ¬ missing s g base b n := by
  constructor
  · intro works
    have center : Relative base b base := by intro i p q; simp
    have initial := (baseline_iff s g base).mp (works _ center)
    refine ⟨initial.1, initial.2.1, ?_, ?_⟩
    · intro p ok bad
      apply Classical.byContradiction
      intro no
      obtain ⟨u, h, stable⟩ := (possible g base b p).mpr ⟨ok, no⟩
      exact bad (((baseline_iff s g u).mp (works u h)).2.2.1 p stable)
    · rintro n ⟨u, h, block⟩
      obtain ⟨p, st, hit⟩ := ((baseline_iff s g u).mp (works u h)).2.2.2 n
      obtain ⟨c, q, dev, gain⟩ := block p st.1 hit
      exact Int.not_lt.mpr (st.2 c q dev) gain
  · rintro ⟨fixed, books, test, live⟩ u h
    apply (baseline_iff s g u).mpr
    refine ⟨fixed, books, ?_, ?_⟩
    · intro p st
      exact Classical.byContradiction fun bad =>
        ((possible g base b p).mp ⟨u, h, st⟩).2 (test p st.1 bad)
    · intro n
      apply Classical.byContradiction
      intro none
      apply live n
      refine ⟨u, h, ?_⟩
      intro p ok hit
      apply Classical.byContradiction
      intro no
      exact none ⟨p, ⟨ok, fun c q dev => Int.le_of_not_gt fun gain =>
        no ⟨c, q, dev, gain⟩⟩, hit⟩

/-- No limits on residual valuations allows complete indifference even
when the mechanism itself charges substantial fees. -/
theorem unrestricted (s : Offer P J Y) (g : Game I P)
    (all : ∀ u, Baseline (actual s g u) s.advertised s.jobs s.priced)
    (p : P) (feasible : g.feasible p) : Good s p := by
  let zero : Utility I P := fun _ _ => 0
  have st : Stable g zero p := by
    refine ⟨feasible, ?_⟩
    intro c q _
    have same : sum zero c q = sum zero c p := rfl
    omega
  exact ((baseline_iff s g zero).mp (all zero)).2.2.1 p st

end Statoblast.GlobalPayoffs
