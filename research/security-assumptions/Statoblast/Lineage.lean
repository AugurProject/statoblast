import Std

/-! Projection of one pool, one question and one selected descendant path.
    Times are mathematical seconds. Only fresh successful branch activations
    count as edges. Other coordinator guards can further restrict this model. -/
namespace Statoblast.Lineage

def weeks9 : Nat := 9 * 7 * 86400
def limit : Nat := 2^48 - 1

structure Answer where
  outcome : Nat
  finalAfter : Nat

/-- Active clock anchor. The origin uses (0, 0). An unforked source can
also be anchored at an opening transaction instead of its activation. -/
structure Anchor where
  wall : Nat
  pool : Nat
  fixed : Option Answer

/-- Natural subtraction clamps a pre-activation fork to the first active second. -/
def frozen (a : Anchor) (fork : Nat) := a.pool + (fork - a.wall)

def window (a : Anchor) (fork activation : Nat) : Prop :=
  max fork a.wall + weeks9 ≤ activation ∧ activation ≤ limit

/-- `choice` is absent for a fork about another question. -/
def child (a : Anchor) (fork activation : Nat) (choice : Option Nat) : Anchor :=
  let stamp := frozen a fork
  ⟨activation, stamp + 1, a.fixed.orElse fun _ => choice.map fun side => ⟨side, stamp⟩⟩

inductive Path (a : Anchor) : Nat → Anchor → Prop
  | here : Path a 0 a
  | next {n b f t} (prior : Path a n b) (ok : window b f t) (choice : Option Nat) :
      Path a (n + 1) (child b f t choice)

variable {a b : Anchor} {n : Nat}

theorem preforked (fork t : Nat) (choice : Option Nat) (early : fork ≤ a.wall) :
    (child a fork t choice).pool = a.pool + 1 := by
  simp [child, frozen, Nat.sub_eq_zero_of_le early]

theorem bounds (path : Path a n b) :
    a.pool + n ≤ b.pool ∧ a.wall + n * weeks9 ≤ b.wall ∧
    (0 < n → b.wall ≤ limit) := by
  induction path with
  | here => simp
  | next prior ok choice ih =>
    unfold window at ok
    simp only [child, frozen, Nat.succ_mul]
    omega

private theorem zero_path (path : Path a 0 b) : b = a := by
  cases path
  rfl

theorem depth_bound (path : Path a n b) : n ≤ 51711305 := by
  have h := bounds path
  simp only [weeks9, limit, show (2^48 : Nat) = 281474976710656 by decide] at h
  omega

/-- At the representation boundary even unlimited callers cannot help. -/
theorem exhausted (late : limit < a.wall + weeks9) (path : Path a n b) : n = 0 := by
  have h := bounds path
  unfold weeks9 at late h
  omega

/-- The continuation copies the opening's curve start. This is a timing
bound only. An inherited threshold tie can still require an own fork. -/
def curveStart (source : Anchor) := source.pool + 3 * 86400

theorem carried_horizon (path : Path a n b) (many : 52 * 86400 ≤ n) :
    curveStart a + 7 * 7 * 86400 ≤ b.pool := by
  have h := (bounds path).1
  unfold curveStart
  omega

theorem fixed_descendants {f t side : Nat} (fresh : a.fixed = none)
    (path : Path (child a f t (some side)) n b) :
    b.fixed = some ⟨side, frozen a f⟩ ∧ frozen a f < b.pool := by
  induction path with
  | here => simp [child, fresh, Option.orElse]
  | next prior ok choice ih =>
    constructor
    · simp [child, ih.1, Option.orElse]
    · exact Nat.lt_trans ih.2 (by simp only [child, frozen]; omega)

/-- A trace can observe the same active tip many times. Intermediate
preparations do not move it. Index observations before individual calls. -/
structure Frame where
  tip : Anchor
  wall : Nat
  fork : Option Nat

structure Follows (s : Nat → Frame) : Prop where
  ancestry : ∀ i j, i ≤ j → ∃ k, Path (s i).tip k (s j).tip
  persists : ∀ i j f, i ≤ j → (s i).tip = (s j).tip →
    (s i).fork = some f → (s j).fork = some f

variable {s : Nat → Frame}

/-- Finiteness of changes alone allows a permanently frozen last tip. -/
theorem stable_tip (h : Follows s) :
    ∃ i, ∀ j, i ≤ j → (s j).tip = (s i).tip := by
  suffices go : ∀ m i, limit - (s i).tip.wall ≤ m →
      ∃ k, ∀ j, k ≤ j → (s j).tip = (s k).tip from go limit 0 (by omega)
  intro m
  induction m using Nat.strongRecOn with
  | ind m ih =>
    intro i le
    by_cases same : ∀ j, i ≤ j → (s j).tip = (s i).tip
    · exact ⟨i, same⟩
    obtain ⟨j, ne⟩ := Classical.not_forall.mp same
    have later : i ≤ j := Classical.byContradiction fun h' => ne (fun hij => False.elim (h' hij))
    obtain ⟨k, path⟩ := h.ancestry i j later
    have progress := bounds path
    cases k with
    | zero => exact False.elim (ne (fun _ => zero_path path))
    | succ k =>
      apply ih (limit - (s j).tip.wall) _ j (Nat.le_refl _)
      simp only [weeks9] at progress
      omega

/-- `call j a` is an input event, an included, funded activation attempt
for the selected child of a with its prerequisites supplied. No return value
is specified. One such event can cover all observations of the same freeze. -/
def ACall (s : Nat → Frame) (call : Nat → Anchor → Prop) : Prop :=
  ∀ i f, (s i).fork = some f → ∃ j, i ≤ j ∧
    window (s i).tip f (s j).wall ∧ call j (s i).tip

/-- Independent implementation obligation, including all internal guards. -/
def Handles (s : Nat → Frame) (call : Nat → Anchor → Prop) : Prop :=
  ∀ i f, (s i).fork = some f → window (s i).tip f (s i).wall →
    call i (s i).tip → (s (i + 1)).tip ≠ (s i).tip

theorem unforked_suffix {call : Nat → Anchor → Prop}
    (h : Follows s) (cover : ACall s call) (step : Handles s call) :
    ∃ i, ∀ j, i ≤ j → (s j).tip = (s i).tip ∧ (s j).fork = none := by
  obtain ⟨i, stable⟩ := stable_tip h
  refine ⟨i, fun j after => ⟨stable j after, ?_⟩⟩
  cases fork : (s j).fork with
  | none => rfl
  | some f =>
    obtain ⟨k, later, time, event⟩ := cover j f fork
    have eq := (stable j after).trans (stable k (by omega)).symm
    rw [eq] at time event
    exact False.elim (step k f (h.persists j k f later eq fork) time event
      ((stable (k + 1) (by omega)).trans (stable k (by omega)).symm))

/-- The source forked at second one. Native time crosses the entire choice
and recapitalization schedule with nobody calling. -/
def silent (i : Nat) : Frame := ⟨⟨0, 0, none⟩, i + 1, some 1⟩

theorem stalled : Follows silent ∧ Handles silent (fun _ _ => False) ∧
    ¬ ACall silent (fun _ _ => False) ∧
    window (silent 0).tip 1 (silent weeks9).wall ∧
    (∀ i, frozen (silent i).tip 1 = 1 ∧ (silent i).fork = some 1) := by
  refine ⟨⟨fun _ _ _ => ⟨0, .here⟩, fun _ _ _ _ _ eq => eq⟩,
    fun _ _ _ _ never => False.elim never, ?_, by unfold window; decide, fun _ => ⟨rfl, rfl⟩⟩
  intro h
  obtain ⟨_, _, _, never⟩ := h 0 1 rfl
  exact never

end Statoblast.Lineage
