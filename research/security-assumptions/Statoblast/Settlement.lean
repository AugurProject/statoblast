import Std

/-! A small settlement projection, not a bytecode semantics.
    Credits are already funded, net claims after the book's pricing rule.
    Entitlement identifiers must distinguish questions, branches and acquisitions.
    The model separates an in-protocol transfer check from external observations. -/

namespace Statoblast.Settlement

structure Movement where
  ok : Bool
  seenDebit : Int
  seenCredit : Int
  realDebit : Int
  realCredit : Int
  deriving DecidableEq, Repr

/-- On a nonzero, completed collateral transfer the two before/after differences
    must match the request. Zero is modeled separately as an internal no-op. -/
def passes (m : Movement) (amount : Nat) : Bool :=
  m.ok && m.seenDebit == (amount : Int) && m.seenCredit == (amount : Int)

/-- External observation fidelity on the transfers actually used. This does
    not require that a token accept a request, or that its raw level be known. -/
def ADelta (m : Movement) : Prop :=
  m.realDebit = m.seenDebit ∧ m.realCredit = m.seenCredit

def Exact (m : Movement) (amount : Nat) : Prop :=
  m.realDebit = (amount : Int) ∧ m.realCredit = (amount : Int)

/-- Availability is about the token's response under a supported request,
    after allowance and funding checks. It is not a safety premise. -/
def ADelivery (m : Movement) (amount : Nat) : Prop :=
  m.ok = true ∧ Exact m amount

theorem checked_iff {m : Movement} {n : Nat} (h : ADelta m) :
    passes m n = true ↔ ADelivery m n := by
  simp [passes, ADelivery, Exact, h.1, h.2, and_assoc]

theorem checked_exact {m : Movement} {n : Nat} (h : ADelta m)
    (accepted : passes m n = true) : Exact m n :=
  ((checked_iff h).mp accepted).2

/-- A successful observation constrains only the changes, not all reported levels.
    Constants can be wrong and cancel. -/
theorem offset_cancels (before after offset : Int) :
    (before + offset) - (after + offset) = before - after := by omega

def honest (amount : Nat) : Movement := ⟨true, amount, amount, amount, amount⟩

theorem incompatible_can_revert_safely :
    ∃ m : Movement, ADelta m ∧ passes m 10 = false ∧ ¬ ADelivery m 10 :=
  ⟨⟨true, 10, 9, 10, 9⟩, by simp [ADelivery, ADelta, Exact, passes]⟩

theorem misleading_measurement :
    ∃ m : Movement, passes m 10 = true ∧ ¬ Exact m 10 ∧ ¬ ADelta m :=
  ⟨⟨true, 10, 10, 10, 9⟩, by simp [ADelivery, ADelta, Exact, passes]⟩

/-- For this projection a key is an indivisible claim lot. Distinct acquisitions
    by the same holder are not the same lot. -/
structure Key where
  branch : Nat
  question : Nat
  lot : Nat
  deriving DecidableEq, Repr

structure Claim where
  controller : Nat
  units : Nat
  deriving DecidableEq, Repr

inductive Status where
  | unused
  | live (claim : Claim)
  | consumed
  deriving DecidableEq, Repr

structure Book where
  status : Key → Status
  allocated : Nat
  released : Nat
  reserve : Nat

def empty : Book := ⟨fun _ => .unused, 0, 0, 0⟩

inductive Op where
  | allocate (k : Key) (c : Claim)
  | redeem (k : Key) (c : Claim) (caller : Nat)

/-- Stuttering represents a rejected call with rollback. Book allocation itself
    does not establish that the real pool has the tokens. -/
inductive Step : Book → Op → Book → Prop where
  | stutter (s a) : Step s a s
  | fund (s k c) (newKey : s.status k = .unused) :
      Step s (.allocate k c)
        ⟨fun j => if j = k then .live c else s.status j,
         s.allocated + c.units, s.released, s.reserve + c.units⟩
  | pay (s k c who) (live : s.status k = .live c) (authorized : who = c.controller)
        (covered : c.units ≤ s.reserve) :
      Step s (.redeem k c who)
        ⟨fun j => if j = k then .consumed else s.status j,
         s.allocated, s.released + c.units, s.reserve - c.units⟩

inductive Run : Book → Book → Prop where
  | refl (b) : Run b b
  | next {s t u a} : Run s t → Step t a u → Run s u

def Balanced (b : Book) : Prop := b.allocated = b.released + b.reserve

theorem stepBalanced {s t : Book} {op : Op} (h : Step s op t)
    (before : Balanced s) : Balanced t := by
  cases h <;> simp only [Balanced] at * <;> omega

theorem arbitraryStrategies {s : Book} (run : Run empty s) : Balanced s := by
  generalize he : empty = e at run
  induction run with
  | refl => subst e; rfl
  | next _ step ih => exact stepBalanced step ih

theorem spentStaysSpent {k : Key} {s t : Book} (h : Run s t)
    (spent : s.status k = .consumed) : t.status k = .consumed := by
  induction h with
  | refl => exact spent
  | next _ step ih =>
    cases step with
    | stutter => exact ih
    | fund j _ newKey =>
      have hne : k ≠ j := by
        intro h
        rw [← h, ih] at newKey
        contradiction
      simp [hne, ih]
    | pay j _ _ _ _ _ =>
      by_cases h : k = j <;> simp [h, ih]

theorem redemptionAuthority {s t : Book} {k : Key} {c : Claim} {who : Nat}
    (call : Step s (.redeem k c who) t) (changed : s.released < t.released) :
    s.status k = .live c ∧ who = c.controller ∧ t.status k = .consumed := by
  cases call with
  | stutter => exact False.elim ((Nat.lt_irrefl _) changed)
  | pay => simp_all

theorem noSecondPayment {s t u v : Book} {k : Key} {c d : Claim} {i j : Nat}
    (first : Step s (.redeem k c i) t) (paid : s.released < t.released)
    (later : Run t u) (second : Step u (.redeem k d j) v) :
    ¬ u.released < v.released := by
  intro paidAgain
  have locked := spentStaysSpent later (redemptionAuthority first paid).2.2
  have active := (redemptionAuthority second paidAgain).1
  rw [locked] at active
  contradiction

/-- Real reserves can additionally include unrelated deposits. Compare them to
    book reserves rather than requiring exact equality at every observation. -/
structure Snapshot where
  bookCash : Nat
  realCash : Int

def Covered (s : Snapshot) : Prop := (s.bookCash : Int) ≤ s.realCash

/-- External change *between* accounted operations, measured in raw token units. -/
def ANoShrink (delta : Int) : Prop := 0 ≤ delta

def payout (s : Snapshot) (m : Movement) (amount : Nat) (delta : Int) : Snapshot :=
  ⟨s.bookCash - amount, s.realCash - m.realDebit + delta⟩

theorem reserveSlack {s : Snapshot} {m : Movement} {amount : Nat}
    (available : amount ≤ s.bookCash) (checks : passes m amount = true)
    (measure : ADelta m) (delta : Int) :
    Covered (payout s m amount delta) ↔ (s.bookCash : Int) - s.realCash ≤ delta := by
  have d := (checked_exact measure checks).1
  simp only [Covered, payout]
  omega

theorem noShrinkSufficient {s : Snapshot} {m : Movement} {amount : Nat}
    (ready : Covered s) (available : amount ≤ s.bookCash)
    (checks : passes m amount = true) (measure : ADelta m)
    {delta : Int} (stable : ANoShrink delta) :
    Covered (payout s m amount delta) := by
  apply (reserveSlack available checks measure delta).mpr
  unfold ANoShrink at stable
  unfold Covered at ready
  omega

theorem shrinkCounterexample :
    ¬ Covered (payout ⟨10, 10⟩ (honest 4) 4 (-1)) := by unfold Covered; decide

theorem shrinkNotAlwaysFatal :
    Covered (payout ⟨10, 11⟩ (honest 4) 4 (-1)) := by unfold Covered; decide

end Statoblast.Settlement
