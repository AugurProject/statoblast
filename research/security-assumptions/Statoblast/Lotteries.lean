import Statoblast.Screen

/-! Exact support of rational behavioral lotteries at a two-turn node.
    All credible child outcomes at each opening are best replies there.
    Repeat outcomes according to their probability with a common denominator.
    Any supported opening can be chosen purely against those lotteries. -/
namespace Statoblast.Lotteries
open Selection

variable {A Y : Type}

def total (v : Y → Int) (ys : List Y) := (ys.map v).sum

def SupportedMix (g : Node A Y) (a : A) (y : Y) : Prop :=
  ∃ policy : A → List Y, y ∈ policy a ∧
    (∀ b, (policy b).length = (policy a).length) ∧
    (∀ b z, z ∈ policy b → g.child b z) ∧
    ∀ b, total (g.value b) (policy b) ≤ total (g.value a) (policy a)

/-- A cheap reply after every alternative makes this pair supportable.
    Or the chosen action has another best reply with strict slack, in
    which case the proposed reply can be played with small positive mass. -/
def Test (g : Node A Y) (a : A) (y : Y) :=
  g.child a y ∧
    ((∀ b, ∃ z, g.child b z ∧ g.value b z ≤ g.value a y) ∨
     (∃ x, g.child a x ∧ ∀ b, ∃ z, g.child b z ∧ g.value b z < g.value a x))

private theorem sum_const (v : Y → Int) (z : Y) (n : Nat) :
    total v (List.replicate n z) = (n : Int) * v z := by
  induction n with
  | zero => simp [total]
  | succ n ih =>
    simp only [total, List.replicate_succ, List.map_cons, List.sum_cons] at *
    rw [ih, Int.natCast_succ, Int.add_mul, Int.one_mul, Int.add_comm]

private theorem lower {v : Y → Int} {ys : List Y} {k : Int}
    (all : ∀ z ∈ ys, k ≤ v z) : (ys.length : Int) * k ≤ total v ys := by
  induction ys with
  | nil => simp [total]
  | cons y ys ih =>
    have h := all y (by simp)
    have t := ih (fun z hz => all z (by simp [hz]))
    simp only [total, List.map_cons, List.sum_cons, List.length_cons, Int.natCast_succ,
      Int.add_mul, Int.one_mul] at t ⊢
    omega

private theorem upper {v : Y → Int} {ys : List Y} {k : Int}
    (all : ∀ z ∈ ys, v z ≤ k) :
    total v ys ≤ (ys.length : Int) * k ∧
      ∀ y ∈ ys, v y < k → total v ys < (ys.length : Int) * k := by
  induction ys with
  | nil => simp [total]
  | cons y ys ih =>
    have h := all y (by simp)
    obtain ⟨le, lt⟩ := ih (fun z hz => all z (by simp [hz]))
    simp only [total, List.map_cons, List.sum_cons, List.length_cons, Int.natCast_succ,
      Int.add_mul, Int.one_mul] at le lt ⊢
    refine ⟨by omega, ?_⟩
    intro x member strict
    rcases List.mem_cons.mp member with rfl | tail
    · omega
    · have := lt x tail strict
      omega

private theorem maximum (v : Y → Int) (ys : List Y) (y : Y) (member : y ∈ ys) :
    ∃ x ∈ ys, ∀ z ∈ ys, v z ≤ v x := by
  induction ys generalizing y with
  | nil => simp at member
  | cons a xs ih =>
    by_cases small : ∀ z ∈ xs, v z ≤ v a
    · refine ⟨a, by simp, ?_⟩
      intro z found
      rcases List.mem_cons.mp found with rfl | tail
      · exact Int.le_refl _
      · exact small z tail
    obtain ⟨b, bad⟩ := Classical.not_forall.mp small
    have inside : b ∈ xs := Classical.byContradiction fun no => bad (fun yes => False.elim (no yes))
    obtain ⟨x, hit, bounds⟩ := ih b inside
    refine ⟨x, by simp [hit], ?_⟩
    intro z found
    rcases List.mem_cons.mp found with rfl | tail
    · exact Int.le_trans (Int.le_of_lt (Int.lt_of_not_ge (fun le => bad (fun _ => le)))) (bounds _ inside)
    · exact bounds _ tail

private theorem needed {g : Node A Y} {a : A} {y : Y} (ok : SupportedMix g a y) :
    Test g a y := by
  obtain ⟨policy, hit, size, credible, optimal⟩ := ok
  obtain ⟨x, used, high⟩ := maximum (g.value a) (policy a) y hit
  obtain ⟨bound, strict⟩ := upper high
  have pos : 0 < (policy a).length := List.length_pos_of_mem hit
  refine ⟨credible a y hit, ?_⟩
  have upperY := high y hit
  rcases (by omega : g.value a y = g.value a x ∨ g.value a y < g.value a x) with tie | worse
  · left
    intro b
    apply Classical.byContradiction
    intro none
    have lo : ∀ z ∈ policy b, g.value a x + 1 ≤ g.value b z := by
      intro z present
      have gt := Int.lt_of_not_ge (fun le => none ⟨z, credible b z present, le⟩)
      omega
    have more := lower lo
    rw [size, Int.mul_add, Int.mul_one] at more
    have choice := optimal b
    omega
  · right
    refine ⟨x, credible a x used, ?_⟩
    intro b
    apply Classical.byContradiction
    intro none
    have lo : ∀ z ∈ policy b, g.value a x ≤ g.value b z :=
      fun z present => Int.le_of_not_gt (fun lt => none ⟨z, credible b z present, lt⟩)
    have more := lower lo
    rw [size] at more
    have choice := optimal b
    have small := strict y hit worse
    omega

private theorem mix {g : Node A Y} {a : A} {y x : Y} (cy : g.child a y)
    (cx : g.child a x) (cheap : ∀ b, ∃ z, g.child b z ∧ g.value b z < g.value a x) :
    SupportedMix g a y := by
  classical
  let n := (g.value a x - g.value a y).toNat
  let z := fun b => Classical.choose (cheap b)
  let policy := fun b => if b = a then y :: List.replicate n x else List.replicate (n+1) (z b)
  have actual : policy a = y :: List.replicate n x := by simp [policy]
  refine ⟨policy, by simp [actual], ?_, ?_, ?_⟩
  · intro b
    simp [policy]
    split <;> simp
  · intro b w member
    by_cases same : b = a
    · rw [same, actual] at member
      rw [same]
      rcases List.mem_cons.mp member with rfl | tail
      · exact cy
      · rw [(List.mem_replicate.mp tail).2]
        exact cx
    · simp only [policy, if_neg same] at member
      rw [(List.mem_replicate.mp member).2]
      exact (Classical.choose_spec (cheap b)).1
  · intro b
    by_cases same : b = a
    · rw [same]; exact Int.le_refl _
    have other : policy b = List.replicate (n+1) (z b) := if_neg same
    have diff : g.value b (z b) ≤ g.value a x - 1 := by
      have sharp : g.value b (z b) < g.value a x := (Classical.choose_spec (cheap b)).2
      omega
    have bound := Int.mul_le_mul_of_nonneg_left diff (Int.ofNat_nonneg (n+1))
    rw [other, actual, sum_const]
    change _ ≤ g.value a y + total (g.value a) (List.replicate n x)
    rw [sum_const]
    apply Int.le_trans bound
    rw [Int.mul_sub, Int.mul_one, Int.natCast_succ, Int.add_mul, Int.one_mul]
    unfold n
    omega

theorem support_iff (g : Node A Y) (a : A) (y : Y) : SupportedMix g a y ↔ Test g a y := by
  constructor
  · exact needed
  rintro ⟨cy, pure | ⟨x, cx, cheap⟩⟩
  · have existsPlan : Supported g 0 a y := by
      apply supported_iff.mpr
      simpa using And.intro cy pure
    obtain ⟨plan, ⟨credible, best⟩, rfl⟩ := existsPlan
    refine ⟨fun b => [plan b], by simp, fun _ => rfl, ?_, ?_⟩
    · intro b z mem
      simp only [List.mem_singleton] at mem
      exact mem.symm ▸ credible b
    · intro b
      simpa [total] using best b
  · exact mix cy cx cheap

open Outcomes Outcomes.Duel Screen Lifecycle

def node (g : Economy) : Node Move Move := ⟨Best g, firstPay g⟩

def feasiblePair (g : Economy) (q p : Move) : Bool :=
  possible g q p || (best g q p && actions.any fun x =>
    best g q x && actions.all fun a => actions.any fun z =>
      best g a z && decide (firstPay g a z < firstPay g q x))

theorem pair_iff (g : Economy) (q p : Move) :
    feasiblePair g q p = true ↔ SupportedMix (node g) q p := by
  rw [support_iff]
  simp only [feasiblePair, possible, Bool.or_eq_true, Bool.and_eq_true, List.all_eq_true,
    List.any_eq_true, best_iff, decide_eq_true_eq, Test, node, complete, true_and,
    forall_const]
  exact and_or_left.symm

def Reliable (m : Market) :=
  ∀ q p, SupportedMix (node m.economy) q p →
    read m.rules (Boundary.rounded m.rules m.logScaled) m.elapsed
      (book m.rules m.economy.x q p) = .won m.reference

def reportsMix (m : Market) : Bool :=
  actions.all fun q => actions.all fun p =>
    !feasiblePair m.economy q p ||
      decide (read m.rules (Boundary.rounded m.rules m.logScaled) m.elapsed
        (book m.rules m.economy.x q p) = .won m.reference)

theorem reports_mix_iff (m : Market) : reportsMix m = true ↔ Reliable m := by
  simp only [reportsMix, List.all_eq_true, complete, forall_const, Bool.or_eq_true,
    Bool.not_eq_true', decide_eq_true_eq, Reliable]
  constructor
  · intro test q p supported
    have eligible := (pair_iff _ _ _).mpr supported
    exact (test q p).resolve_left (by simp [eligible])
  · intro all q p
    cases h : feasiblePair m.economy q p with
    | false => exact .inl rfl
    | true => exact .inr (all q p ((pair_iff _ _ _).mp h))

theorem pure_in_mixed {g : Economy} {q p : Move} (ok : possible g q p = true) :
    SupportedMix (node g) q p :=
  (pair_iff _ _ _).mp (by simp [feasiblePair, ok])

theorem nonempty (g : Economy) : ∃ q p, SupportedMix (node g) q p := by
  obtain ⟨q, reply, rational⟩ := equilibrium g
  exact ⟨q, reply q, pure_in_mixed ((possible_iff _ _ _).mpr ⟨reply, rational, rfl⟩)⟩

theorem stronger {m : Market} (safe : Reliable m) : Solved m := by
  obtain ⟨q, reply, rational⟩ := equilibrium m.economy
  refine ⟨⟨⟨q, reply⟩, rational⟩, ?_⟩
  intro play admitted
  exact safe play.opener (play.reply play.opener)
    (pure_in_mixed ((possible_iff _ _ _).mpr ⟨play.reply, admitted, rfl⟩))

namespace Example
open Lifecycle.Example Outcome

def tied : Market :=
  { market with economy := { market.economy with
      opener := fun i => if i = yes then 2 * 10^18 else 0
      responder := fun i => if i = yes then 6 * 10^18 else 0
      fee := 6 * 10^18 } }

/-- Pure service succeeds. A positive probability of mutual silence can
nevertheless occur when the responder mixes between reporting and silence. -/
theorem separation : Works tied ∧ ¬ Reliable tied ∧
    SupportedMix (node tied.economy) none none := by
  refine ⟨(exact_screen (m := tied) (Minimality.Exercise.nonempty.2 .execution)).mp
    (by decide), ?_, (pair_iff _ _ _).mp (by decide)⟩
  rw [← reports_mix_iff]
  decide

/-- Explicit uniform four-ticket implementation of the mixed reply. -/
def policy (q : Move) : List Move :=
  match q with
  | none => [some yes, some yes, some yes, none]
  | some yes => List.replicate 4 none
  | _ => List.replicate 4 (some yes)

theorem example_policy :
    none ∈ policy none ∧ (∀ b, (policy b).length = (policy none).length) ∧
    (∀ b z, z ∈ policy b → Best tied.economy b z) ∧
    ∀ b, total (firstPay tied.economy b) (policy b) ≤ total (firstPay tied.economy none) (policy none) := by
  simp only [moves, ← best_iff, policy, List.mem_cons, List.not_mem_nil, List.mem_replicate]
  repeat' first | decide | constructor

end Example
end Statoblast.Lotteries
