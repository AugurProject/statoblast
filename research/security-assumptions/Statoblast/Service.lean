import Std

/-! Phase 1. A trace specification, not a simulator or an assumption.
    Fix one release, deployment and market per scope. The index J identifies
    an original obligation, consumer, asset, source and allowed lineage rule.
    Events at another index cannot discharge it. Each R is a complete play.
    Include blocked plays by repeating the last observation forever. -/
namespace Statoblast.Service

inductive Ask where
  | advance
  | entry (minimumShares maximumFee : Nat)
  | answer
  | redeem (minimumCash : Nat)
  | recovery (netTarget : Nat)
  deriving DecidableEq, Repr

structure Request where
  start : Nat
  through : Option Nat
  ask : Ask
  deriving DecidableEq, Repr

def inWindow (r : Request) (t : Nat) : Prop :=
  r.start ≤ t ∧ ∀ endTime, r.through = some endTime → t ≤ endTime

inductive Event (Y : Type) where
  | terminal
  | usableChild
  | issued (shares fee : Nat)
  | delivered (answer : Y)
  | paid (rawCash : Nat)
  | activated (netCash : Nat)
  deriving Repr

variable {R J Y : Type}

/-- Requests come from triggers independent of later success. Specify the
    exact request conditions at the triggering prefix. A deadline is inclusive.
    The separate price relation records economic uses in fixed raw units.
    Book value and reference answers come from independent specifications. -/
structure Scope (Run Job Answer : Type) where
  arbitrary : Run → Prop
  admitted : Run → Prop
  prefixEq : Run → Run → Nat → Prop
  due : Run → Job → Request → Prop
  event : Run → Job → Nat → Event Answer → Prop
  uses : Run → Job → Nat → Answer → Prop
  truth : Run → Job → Answer
  book : Run → Job → Nat → Nat
  valuation : Run → Job → Nat → Nat → Prop
  benchmark : Run → Job → Nat → Option Nat
  tolerance : Job → Nat
  accounting : Run → Nat → Prop
  positiveClaim : Run → Job → Nat → Prop

def FixedTriggers (s : Scope R J Y) : Prop :=
  ∀ r r' j request, s.prefixEq r r' request.start → s.due r j request → s.due r' j request

def fulfills (book : Nat) : Ask → Event Y → Prop
  | .advance, .terminal | .advance, .usableChild => True
  | .entry minShares maxFee, .issued shares fee => 0 < shares ∧ minShares ≤ shares ∧ fee ≤ maxFee
  | .answer, .delivered _ => True
  | .redeem minimum, .paid cash => minimum ≤ cash ∧ cash = book
  | .recovery floor, .activated net => floor ≤ net
  | _, _ => False

def Delivered (s : Scope R J Y) (r : R) (j : J) (req : Request) : Prop :=
  ∃ t e, inWindow req t ∧ s.event r j t e ∧ fulfills (s.book r j t) req.ask e

def Accounting (s : Scope R J Y) : Prop :=
  ∀ r, s.arbitrary r → ∀ t, s.accounting r t

def Truth (s : Scope R J Y) : Prop :=
  ∀ r, s.admitted r → ∀ j t y,
    (s.uses r j t y ∨ s.event r j t (.delivered y)) → y = s.truth r j

def Accurate (s : Scope R J Y) : Prop :=
  ∀ r, s.admitted r → ∀ j t v, s.valuation r j t v →
    ∃ b, s.benchmark r j t = some b ∧ v ≤ b + s.tolerance j ∧ b ≤ v + s.tolerance j

def Promises (s : Scope R J Y) : Prop :=
  ∀ r, s.admitted r → ∀ j req, s.due r j req → Delivered s r j req

/-- A purchase and ensuing positive claim in the same execution. Requiring
    a separate witness of a relevant due request exercises each advertised path. -/
def Opening (s : Scope R J Y) : Prop :=
  ∃ r j req lo hi t amount fee, s.admitted r ∧ s.due r j req ∧ req.ask = .entry lo hi ∧
    inWindow req t ∧ s.event r j t (.issued amount fee) ∧
    0 < amount ∧ lo ≤ amount ∧ fee ≤ hi ∧ s.positiveClaim r j t

def Exercised (s : Scope R J Y) (kind : Ask → Prop) : Prop :=
  ∃ r j req, s.admitted r ∧ s.due r j req ∧ kind req.ask

def Functions (s : Scope R J Y) (advertised : (Ask → Prop) → Prop) : Prop :=
  FixedTriggers s ∧ (∀ r, s.admitted r → s.arbitrary r) ∧ Opening s ∧
  (∀ kind, advertised kind → Exercised s kind) ∧
  Accounting s ∧ Promises s ∧ Truth s ∧ Accurate s

/-- Fix job identifiers and valuation uses independently of the observed
trace. One run must actually exercise a purchase, an answer and a redemption.
Other advertised customers may exercise their requests in other runs. -/
def Baseline (s : Scope R J Y) (advertised : (Ask → Prop) → Prop)
    (jobs : J → Ask → Prop) (priced : J → Prop) : Prop :=
  Functions s advertised ∧
  (∃ r buy resolve redeem q a x lo hi floor,
    s.admitted r ∧ s.due r buy q ∧ q.ask = .entry lo hi ∧
    s.due r resolve a ∧ a.ask = .answer ∧
    s.due r redeem x ∧ x.ask = .redeem floor ∧
    q.start ≤ a.start ∧ a.start ≤ x.start) ∧
  (∀ j ask, jobs j ask → ∃ r req, s.admitted r ∧ s.due r j req ∧ req.ask = ask) ∧
  (∀ j, priced j → ∃ r t v, s.admitted r ∧ s.valuation r j t v)

theorem timely {s : Scope R J Y} (service : Promises s)
    {r : R} {j : J} {req : Request} (play : s.admitted r) (due : s.due r j req)
    (answer : req.ask = .answer) :
    ∃ t y, inWindow req t ∧ s.event r j t (.delivered y) := by
  obtain ⟨t, e, window, event, done⟩ := service r play j req due
  rw [answer] at done
  cases e <;> simp only [fulfills] at done
  all_goals try contradiction
  exact ⟨t, _, window, event⟩

theorem due_answer {s : Scope R J Y} (service : Promises s) (truth : Truth s)
    {r : R} {j : J} {req : Request} (play : s.admitted r) (due : s.due r j req)
    (answer : req.ask = .answer) :
    ∃ t, inWindow req t ∧ s.event r j t (.delivered (s.truth r j)) := by
  obtain ⟨t, y, window, event⟩ := timely service play due answer
  have same := truth r play j t y (.inr event)
  exact ⟨t, window, same ▸ event⟩

theorem due_recovery {s : Scope R J Y} (service : Promises s)
    {r : R} {j : J} {req : Request} {floor : Nat}
    (play : s.admitted r) (due : s.due r j req)
    (recovery : req.ask = .recovery floor) :
    ∃ t cash, inWindow req t ∧ s.event r j t (.activated cash) ∧ floor ≤ cash := by
  obtain ⟨t, e, window, event, done⟩ := service r play j req due
  rw [recovery] at done
  cases e <;> simp only [fulfills] at done
  all_goals try contradiction
  exact ⟨t, _, window, event, done⟩

def silent : Scope Unit Unit Bool where
  arbitrary := fun _ => True
  admitted := fun _ => True
  prefixEq := fun _ _ _ => True
  due := fun _ _ r => r = ⟨0, none, .answer⟩
  event := fun _ _ _ _ => False
  uses := fun _ _ _ _ => False
  truth := fun _ _ => true
  book := fun _ _ _ => 0
  valuation := fun _ _ _ _ => False
  benchmark := fun _ _ _ => none
  tolerance := fun _ => 0
  accounting := fun _ _ => True
  positiveClaim := fun _ _ _ => False

theorem silence : Truth silent ∧ ¬ Promises silent := by
  constructor
  · intro _ _ _ _ _ h
    cases h <;> contradiction
  · intro p
    obtain ⟨_, _, _, event, _⟩ := p () trivial () ⟨0, none, .answer⟩ rfl
    contradiction

def wrong : Scope Unit Unit Bool :=
  { silent with event := fun _ _ t e => t = 0 ∧ e = .delivered false }

theorem on_time_but_wrong : Promises wrong ∧ ¬ Truth wrong := by
  constructor
  · intro r _ j req due
    change req = ⟨0, none, .answer⟩ at due
    subst req
    exact ⟨0, .delivered false, by simp [inWindow], ⟨rfl, rfl⟩, trivial⟩
  · intro correct
    have impossible : false = true := correct () trivial () 0 false (.inr ⟨rfl, rfl⟩)
    contradiction

end Statoblast.Service
