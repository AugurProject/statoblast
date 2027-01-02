import Statoblast.GenesisSupply
import Statoblast.Progress

/-! Natural numbers represent raw units, IDs and seconds. Relations describe
successful calls on one canonical history, except where failure is explicit.
The hash and EVM semantics are parameters, not implemented by this model. -/
namespace Statoblast.Invariants.Zoltar
open External

/-- History contains only successful admissions in one universe. -/
def «I-ONE-FORK» (history : List (Nat × Nat)) := history.length ≤ 1

/-- `maxAnswer` is the question's largest valid answer, zero while unregistered. -/
def «I-FORK-QUESTION» (eligible hasToken forked : Bool) (maxAnswer endTime now : Nat) :=
  eligible = true ↔ hasToken = true ∧ forked = false ∧ 0 < maxAnswer ∧ endTime ≤ now

structure Admission where
  opening : Nat
  divisor : Nat
  burnDivisor : Nat
  debit : Nat
  remaining : Nat
  credit : Nat
  childCap : Nat

def «I-FORK-BURN» (a : Admission) :=
  1 < a.divisor ∧ 5 ≤ a.burnDivisor ∧ 0 < a.debit ∧
  a.debit = threshold a.opening a.divisor ∧ a.remaining + a.debit = a.opening ∧
  a.credit + a.debit / a.burnDivisor = a.debit

def «I-SUPPLY-SNAPSHOT» (a : Admission) :=
  a.childCap = a.remaining + a.credit

theorem haircut_bound {a : Admission} (h : «I-FORK-BURN» a) :
    5 * (a.debit - a.credit) ≤ a.debit := by
  obtain ⟨_, hb, _, _, _, hc⟩ := h
  have h₁ := Nat.mul_le_mul_right (a.debit / a.burnDivisor) hb
  have h₂ := Nat.div_mul_le_self a.debit a.burnDivisor
  rw [Nat.mul_comm a.burnDivisor] at h₁
  omega

theorem snapshot_iff {a : Admission} (h : «I-FORK-BURN» a) :
    «I-SUPPLY-SNAPSHOT» a ↔ a.childCap + a.debit / a.burnDivisor = a.opening := by
  unfold «I-SUPPLY-SNAPSHOT»
  obtain ⟨_, _, _, _, _, _⟩ := h
  omega

/-- None is the live phase. At admission the saved gross value includes
previously counted burns, and never changes in the frozen phase. -/
def «I-GENESIS-SUPPLY» (live : Nat) (saved : Option Nat) (counted reported : Nat) :=
  reported + counted = saved.getD live

theorem capture {live prior net charge : Nat}
    (read : «I-GENESIS-SUPPLY» live none prior net) (funded : charge ≤ net) (later : Nat) :
    «I-GENESIS-SUPPLY» later (some (net + prior)) (prior + charge) (net - charge) ∧
    net + prior = live := by
  simp [«I-GENESIS-SUPPLY»] at *
  omega

theorem live_from_ledger {l : GenesisSupply.Ledger} {v2 gross counted : Nat}
    (path : GenesisSupply.Reachable l) (read : GenesisSupply.getter v2 l = some gross)
    (cap : gross ≤ 11000000 * 10^18) (funded : counted ≤ gross) :
    «I-GENESIS-SUPPLY» (v2 + l.other) none counted (gross - counted) :=
  (GenesisSupply.recorded path read cap funded).2.1

def «I-CHILD-ID» (hashAbi : Nat → Nat → Nat) (parent outcome child : Nat) :=
  child = hashAbi parent outcome

theorem determinism_allows_collisions :
    let f := fun (_ _ : Nat) => 7
    «I-CHILD-ID» f 0 0 7 ∧ «I-CHILD-ID» f 0 1 7 := ⟨rfl, rfl⟩

def «I-CHILD-OUTCOME» (forkTime recordedQuestion childQuestion : Nat)
    (malformed : Nat → Nat → Bool) (outcome : Nat) :=
  0 < forkTime ∧ childQuestion = recordedQuestion ∧ malformed recordedQuestion outcome = false

/-- One successful ensureChild result by the last eligible second. -/
def «I-CHILD-READY» (a : Progress.Call (Option Nat)) (child : Nat) :=
  Progress.Effective a (fun _ result => result = some child)

theorem child_service {a : Progress.Call (Option Nat)} {child : Nat}
    (sent : Progress.ASubmit a.ticket) (included : Progress.AInclude a.ticket)
    (exec : Progress.AExecution a) (existing valid deployable : Nat → Bool)
    (ready : ∀ t, a.ticket.included = some t → existing t || (valid t && deployable t))
    (implementation : ∀ t, a.evm t =
      if existing t || (valid t && deployable t) then some child else none) :
    «I-CHILD-READY» a child := by
  obtain ⟨t, h, window⟩ := Progress.arrives sent included
  exact ⟨t, h, window, by rw [exec t h, implementation, if_pos (ready t h)]⟩

/-- For one owner and parent, entries are indexed by child, never summed over siblings. -/
def «I-MIGRATION-CAP» (credit : Nat) (minted : Nat → Nat) :=
  ∀ c, minted c ≤ credit

/-- Strictly increasing answers select distinct children. `amount` gives the
mint requested for each one. -/
def «I-CHILD-REP» (before after : Nat → Nat) (selected : List Nat)
    (amount : Nat → Nat) (parentBefore parentAfter prepared : Nat) :=
  (∀ c ∈ selected, 0 < amount c) ∧ selected ≠ [] ∧ selected.Nodup ∧
  parentAfter + prepared = parentBefore ∧
  ∀ c, after c = before c + if c ∈ selected then amount c else 0

theorem sibling_credit :
    let m := fun c : Nat => if c ∈ [1,2] then 7 else 0
    «I-CHILD-REP» (fun _ => 0) m [1,2] (fun _ => 7) 7 0 7 ∧
      «I-MIGRATION-CAP» 7 m ∧ m 1 + m 2 > 7 := by
  refine ⟨⟨by decide, by decide, by decide, rfl, fun c => (Nat.zero_add _).symm⟩, ?_, by decide⟩
  intro c
  dsimp only
  split <;> decide

structure Supply where
  initial : Nat
  issued : Nat
  burned : Nat
  outstanding : Nat
  theoretical : Nat
  balances : List Nat

def «I-CHILD-SUPPLY» (s : Supply) :=
  s.outstanding = s.balances.sum ∧ s.outstanding + s.burned = s.issued ∧
  s.theoretical + s.burned = s.initial ∧ s.issued ≤ s.initial

def «I-MINT-CAPACITY» (s : Supply) :=
  s.outstanding ≤ s.theoretical ∧ s.theoretical - s.outstanding = s.initial - s.issued

theorem capacity {s : Supply} (h : «I-CHILD-SUPPLY» s) : «I-MINT-CAPACITY» s := by
  unfold «I-CHILD-SUPPLY» at h
  unfold «I-MINT-CAPACITY»
  omega

theorem headroom_alone_insufficient :
    let s : Supply := ⟨10, 4, 1, 3, 9, [2]⟩
    «I-MINT-CAPACITY» s ∧ ¬ «I-CHILD-SUPPLY» s := by
  simp [«I-MINT-CAPACITY», «I-CHILD-SUPPLY»]

/-- Supply effects abstract over which holder is debited or credited. -/
inductive Move : Supply → Supply → Prop
  | mint (s : Supply) (n : Nat) (fits : s.issued + n ≤ s.initial) :
      Move s {s with issued := s.issued + n, outstanding := s.outstanding + n, balances := n :: s.balances}
  | burn (s : Supply) (n : Nat) (bs : List Nat) (paid : bs.sum + n = s.balances.sum) :
      Move s {s with burned := s.burned + n, outstanding := s.outstanding - n, theoretical := s.theoretical - n, balances := bs}
  | transfer (s : Supply) (bs : List Nat) (paid : bs.sum = s.balances.sum) :
      Move s {s with balances := bs}

theorem preserved {s t : Supply} (h : «I-CHILD-SUPPLY» s) (step : Move s t) :
    «I-CHILD-SUPPLY» t := by
  cases step <;> simp [«I-CHILD-SUPPLY»] at * <;> omega

theorem initialized (cap : Nat) : «I-CHILD-SUPPLY» ⟨cap, 0, 0, 0, cap, []⟩ := by
  simp [«I-CHILD-SUPPLY»]

def «I-THRESHOLD-STEPS» (s d : Nat) :=
  let step := 1 + (s - 1) % d
  threshold (s - step) d < threshold s d ∧
    ∀ k, k < step → threshold (s - k) d = threshold s d

theorem steps {s d : Nat} (hs : 0 < s) (hd : 0 < d) : «I-THRESHOLD-STEPS» s d := by
  let q := (s-1) / d
  have div : d * q + (s-1) % d = s-1 := Nat.div_add_mod _ _
  have rem := Nat.mod_lt (s-1) hd
  have bucket : ∀ x, d * q < x → x ≤ d * q + d → threshold x d = q+1 := by
    intro x lo hi
    have low : ¬ threshold x d ≤ q := by rw [threshold_iff hd, Nat.mul_comm]; omega
    have high : threshold x d ≤ q+1 := by
      rw [threshold_iff hd, Nat.mul_comm, Nat.mul_add, Nat.mul_one]; omega
    omega
  have orig := bucket s (by omega) (by omega)
  constructor
  · rw [orig, Nat.lt_succ_iff, threshold_iff hd, Nat.mul_comm q]
    omega
  · intro k hk
    rw [orig]
    exact bucket _ (by omega) (by omega)

end Statoblast.Invariants.Zoltar
