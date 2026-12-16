import Statoblast.Register

namespace Statoblast.Strategy
/- Histories include private observations and recommendations. Rows are
   unnormalized deviation gains (after tolerance) and other linear constraints.
   A list with repetitions is a rational distribution up to normalization.
   Integer nonnegative multipliers can be represented by repeated rows. -/
variable {H R : Type}
def total (xs : List H) (f : H → Int) := (xs.map f).sum
def feasible (g : R → H → Int) (xs : List H) := ∀ r, total xs (g r) ≤ 0

theorem swap (rows : List R) (xs : List H) (g : R → H → Int) :
    total xs (fun x => total rows (fun r => g r x)) =
    total rows (fun r => total xs (g r)) := by
  induction xs with
  | nil =>
    induction rows with
    | nil => rfl
    | cons r rs ih => simp only [total,List.map_nil,List.sum_nil,List.map_cons,List.sum_cons,Int.zero_add] at *; exact ih
  | cons x xs ih =>
    simp only [total,List.map_cons,List.sum_cons] at *
    rw [ih]
    clear ih
    induction rows with
    | nil => simp
    | cons r rs hr =>
      simp only [List.map_cons,List.sum_cons] at *
      omega

theorem nonpos (xs : List H) (f : H → Int) (ok : ∀ x, f x ≤ 0) : total xs f ≤ 0 := by
  induction xs with
  | nil => simp [total]
  | cons x xs ih =>
    have := ok x
    simp only [total,List.map_cons,List.sum_cons] at *
    omega

theorem strict (xs : List H) (f : H → Int) (ok : ∀ x, 0 ≤ f x)
    (x : H) (mem : x ∈ xs) (pos : 0 < f x) : 0 < total xs f := by
  induction xs with
  | nil => contradiction
  | cons y ys ih =>
    have low : 0 ≤ total ys f := by
      clear ih mem
      induction ys with
      | nil => simp [total]
      | cons z zs hz =>
        have := ok z
        simp only [total,List.map_cons,List.sum_cons] at *
        omega
    have := ok y
    simp only [List.mem_cons] at mem
    simp only [total,List.map_cons,List.sum_cons] at *
    rcases mem with e|e
    · subst y; omega
    · have := ih e; omega

/-- Eliminate harmful histories even if different deviations lose on good
    histories. A certificate can depend on the environment and fault set. -/
theorem eliminate (xs : List H) (g : R → H → Int) (rows : List R)
    (ok : feasible g xs) (safe : H → Prop)
    (cover : ∀ x, 0 ≤ total rows (fun r => g r x))
    (separate : ∀ x, ¬ safe x → 0 < total rows (fun r => g r x)) :
    ∀ x ∈ xs, safe x := by
  intro x mem
  apply Classical.byContradiction
  intro bad
  have h := strict xs _ cover x mem (separate x bad)
  rw [swap] at h
  exact Int.not_lt.mpr (nonpos rows _ ok) h

/-- One agent in a coalition may veto. Use exact feasible packages including
    transfers. The full row set includes silence, cancellation and dual use. -/
structure Pact (I P : Type) where
  member : P → I → Prop
  possible : P → Prop
  harmful : P → Prop
  gain : P → I → Int

variable {I P : Type}
def improves (a : Pact I P) (p : P) :=
  (∀ i, a.member p i → 0 ≤ a.gain p i) ∧ ∃ i, a.member p i ∧ 0 < a.gain p i

theorem veto (a : Pact I P) :
    (∀ p, a.possible p → a.harmful p → ¬ improves a p) ↔
    ∀ p, a.possible p → a.harmful p →
      (∃ i, a.member p i ∧ a.gain p i < 0) ∨ ∀ i, a.member p i → a.gain p i ≤ 0 := by
  constructor
  · intro sec p hp bad
    by_cases v : ∃ i, a.member p i ∧ a.gain p i < 0
    · exact Or.inl v
    right
    intro i hi
    apply Int.le_of_not_gt
    intro h
    exact sec p hp bad ⟨fun j hj => Int.le_of_not_gt (fun z => v ⟨j,hj,z⟩),i,hi,h⟩
  · rintro h p hp bad ⟨all, i, hi, pos⟩
    rcases h p hp bad with ⟨j,hj,neg⟩ | none
    · exact Int.not_lt.mpr (all j hj) neg
    · exact Int.not_lt.mpr (none i hi) pos

/-- A componentwise upper bound preserves a possible Pareto improvement. -/
theorem upper (a : Pact I P) (gain : P → I → Int)
    (le : ∀ p i, gain p i ≤ a.gain p i)
    (p : P) (ok : improves {a with gain := gain} p) : improves a p := by
  obtain ⟨h,i,hi,pos⟩ := ok
  exact ⟨fun j hj => Int.le_trans (h j hj) (le p j),i,hi,Int.lt_of_lt_of_le pos (le p i)⟩

/-- Nonanticipation. At indistinguishable histories a common action must
    satisfy every required job. A policy exists exactly under this condition. -/
theorem common {O A : Type} [Nonempty A] (obs : H → O) (passes : H → A → Prop) :
    (∃ policy : O → A, ∀ h, passes h (policy (obs h))) ↔
    ∀ o, ∃ a, ∀ h, obs h = o → passes h a := by
  constructor
  · rintro ⟨p,h⟩ o
    exact ⟨p o, fun x e => e ▸ h x⟩
  · intro h
    exact ⟨fun o => Classical.choose (h o),fun x => Classical.choose_spec (h (obs x)) x rfl⟩

/-- Waiting for new evidence can be profitable under the prior yet lose
    against a partial signal. Counts are probabilities with denominator 6. -/
theorem clue :
    6 * 2 < 3 * (14 - 8) ∧ 6 * 2 = 2 * (14 - 8) ∧
    0 < 2 * (14 - 8) := by decide

end Statoblast.Strategy

namespace Statoblast.Strategy
/- Each component is one universe. A funded market clears when its
    executable bid covers a seller's reservation threshold. Adoption
    can add demand only in an already active market. -/
variable {U I P : Type}
structure Market (U : Type) where
  independent : U → Nat
  ask : U → Nat
  extra : (U → Prop) → U → Nat
  inactive : ∀ (a : U → Prop) u, ¬ a u → extra a u = 0

def consistent (m : Market U) (active : U → Prop) :=
  ∀ u, active u ↔ m.ask u ≤ m.independent u + m.extra active u

theorem least (m : Market U) :
    consistent m (fun u => m.ask u ≤ m.independent u) := by
  intro u
  constructor
  · intro h; omega
  · intro h
    apply Classical.byContradiction
    intro no
    rw [m.inactive _ _ no] at h
    omega

theorem necessaryBid (m : Market U) (u : U) :
    (∀ a, consistent m a → a u) ↔ m.ask u ≤ m.independent u := by
  constructor
  · intro h; exact h _ (least m)
  · intro h a ok; apply (ok u).mpr; omega

/-- No need for a common alternative across distinguishable histories.
    For overlapping observations a controller must use the same action. -/
theorem distinguish {H O : Type} (obs : H → O) (truth : H → Bool) :
    (∃ p : O → Bool, ∀ h, p (obs h) = truth h) ↔
    ∀ x y, obs x = obs y → truth x = truth y := by
  constructor
  · rintro ⟨p,h⟩ x y eq; rw [← h x,← h y,eq]
  · intro sep
    apply (common obs (fun x a => a = truth x)).mpr
    intro o
    by_cases h : ∃ x, obs x = o
    · obtain ⟨x,hx⟩ := h
      exact ⟨truth x,fun y hy => sep x y (hx.trans hy.symm)⟩
    · exact ⟨false,fun y hy => False.elim (h ⟨y,hy⟩)⟩

end Statoblast.Strategy

namespace Statoblast.Strategy

inductive State | normal | left | right deriving DecidableEq
open State

/-- Two differently informed actions. Each can lose on an individual
    failure history. Together they gain on every failure and never lose
    in sum. The two rows are calculated after conditioning. -/
def trade : Bool → State → Int
  | _, normal => 0
  | true, left | false, right => 3
  | _, _ => -2

theorem jointExclusion (xs : List State) (ok : feasible trade xs) :
    ∀ x ∈ xs, x = normal := by
  apply eliminate xs trade [true,false] ok
  · intro x; cases x <;> decide
  · intro x h; cases x <;> first | contradiction | decide

theorem nonempty : feasible trade [normal] := by
  intro r; cases r <;> decide

/-- An agent with indistinguishable states can be obedient on average
    even though a different action would help at each realized state. -/
def opposite (r s : Bool) : Int := if r = s then 1 else -1
theorem cancellation :
    (∀ s, ∃ r, 0 < opposite r s) ∧ feasible opposite [true,false] := by
  exact ⟨fun s => ⟨s,by simp [opposite]⟩, by intro r; cases r <;> decide⟩

/-- The two acts each need one dissenter to sacrifice. The binding
    equiprobable lottery gains one half for both members. -/
def bet (p : Option Bool) (i : Bool) : Int :=
  match p with
  | none => 1
  | some b => if i = b then 4 else -2

def deal (lotteries : Bool) : Pact Bool (Option Bool) :=
  ⟨fun _ _ => True, fun p => p ≠ none ∨ lotteries = true,fun _ => True,bet⟩

theorem pooling :
    (∀ p, (deal false).possible p → ¬ improves (deal false) p) ∧
    ((deal true).possible none ∧ improves (deal true) none) ∧
    (∀ i, bet (some false) i + bet (some true) i = 2 * bet none i) := by
  refine ⟨?_,⟨Or.inr rfl,fun i _ => by simp [deal,bet], true,trivial, by decide⟩,?_⟩
  · rintro (_|b) ok h
    · simp [deal] at ok
    · have lo := h.1 (!b) trivial
      cases b <;> simp [deal,bet] at lo
  · intro i; cases i <;> decide

/-- Correct and false universes. Both can sustain a one-lot quote when
    active, but the correct universe needs independent demand to start. -/
noncomputable def two (b : Nat) : Market Bool where
  independent u := if u then b else 0
  ask _ := 4
  extra a u := by classical exact if a u then (if u then 6 else 5) else 0
  inactive := by intros; simp_all

theorem startup :
    (∀ a, consistent (two 0) a) ∧
    (∀ a, consistent (two 4) a → a true) ∧
    consistent (two 4) (fun _ => True) := by
  classical
  refine ⟨?_,(necessaryBid (two 4) true).mpr (by decide),?_⟩
  · intro a u; by_cases h : a u <;> cases u <;> simp [two,h]
  · intro u; cases u <;> simp [two]

end Statoblast.Strategy

namespace Statoblast.Strategy

open Statoblast.Register
variable {X Y A O : Type}

/-- Every branch of a fixed adaptive plan remains covered when the
    successor set shrinks. The decision uses only its observation. -/
def stays (step : X → A → X → Prop) (obs : X → O) (plan : O → A)
    (good : X → Prop) : Nat → X → Prop
  | 0, x => good x
  | n+1, x => good x ∧ ∀ y, step x (plan (obs x)) y → stays step obs plan good n y

theorem transport {real allowed : X → A → X → Prop}
    (h : «A-CONTINUATIONS» real allowed) (obs : X → O) (plan : O → A)
    (good : X → Prop) (n : Nat) (x : X) :
    stays allowed obs plan good n x → stays real obs plan good n x := by
  induction n generalizing x with
  | zero => exact id
  | succ n ih =>
    rintro ⟨ok,follow⟩
    exact ⟨ok, fun y r => ih y (follow y (h _ _ _ r))⟩

/-- Restrict harmful deviation arguments only with an upper bound. -/
theorem envelope {lower actual broad : X → Y → Prop} (p : X → Y → Prop)
    (h : «A-BUNDLES» lower actual broad) (x : X)
    (safe : ∀ y, broad x y → p x y) :
    (∀ y, actual x y → p x y) ∧ (∀ y, lower x y → actual x y) :=
  ⟨fun y a => safe y ((h x y).2 a), fun y => (h x y).1⟩

/-- Two financed jobs can each be possible but impossible together. -/
theorem doubleCount : (6 ≤ 10 ∧ 5 ≤ 10) ∧ ¬ 6 + 5 ≤ 10 := by decide

end Statoblast.Strategy

namespace Statoblast.Strategy
open Statoblast.Register
variable {X A O : Type}
/-- A service path begins with a fixed outstanding obligation. Done
    includes all contracted receipts for that obligation by the cutoff. -/
def complete (step : X → A → X → Prop) (obs : X → O) (plan : O → A)
    (legal : X → A → Prop) (done : X → Prop) : Nat → X → Prop
  | 0, x => done x
  | n+1, x => done x ∨
    (legal x (plan (obs x)) ∧ (∃ y, step x (plan (obs x)) y) ∧
     ∀ y, step x (plan (obs x)) y → complete step obs plan legal done n y)

/-- No empty continuation proof. On a stalled step the rank still has
    to decrease, so an arbitrary loop cannot be treated as service. -/
theorem finish {real allowed : X → A → X → Prop}
    (h : «A-CONTINUATIONS» real allowed) (obs : X → O) (plan : O → A)
    (legal : X → A → Prop) (done : X → Prop) (rank : X → Nat)
    (base : ∀ x, rank x = 0 → done x)
    (valid : ∀ x, ¬ done x → legal x (plan (obs x)))
    (inhabited : ∀ x, ¬ done x → ∃ y, real x (plan (obs x)) y)
    (decreases : ∀ x, ¬ done x → ∀ y, allowed x (plan (obs x)) y → rank y < rank x)
    (n : Nat) (x : X) (enough : rank x ≤ n) : complete real obs plan legal done n x := by
  induction n generalizing x with
  | zero => exact base x (by omega)
  | succ n ih =>
    by_cases ok : done x
    · exact Or.inl ok
    apply Or.inr
    refine ⟨valid x ok,inhabited x ok,?_⟩
    intro y step
    have := decreases x ok y (h _ _ _ step)
    exact ih y (by omega)

theorem stalled : stays (fun (_ _ _ : Unit) => True) id id (fun _ => True) 1 () ∧
    ¬ complete (fun (_ _ _ : Unit) => True) id id (fun _ _ => True) (fun _ => False) 1 () := by
  simp [stays,complete]

end Statoblast.Strategy
