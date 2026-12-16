import Statoblast.Minimum

/-! Add two prospective guarantees to the 13 direct facts. A required
included transaction has one fixed window. The same payload must be sent
and included. For this comparison no separate promise concerns send time. -/
namespace Statoblast.Alternatives
open Minimum Minimum.Fact Lifecycle Minimality Progress

inductive Input
  | direct (a : Fact)
  | send
  | includeCall
  deriving DecidableEq
open Input

def holds (x : Case) : Input → Prop
  | direct a => fact x a
  | send => match x with
    | .ordinary m => ASubmit m.payment.ticket
    | _ => True
  | includeCall => match x with
    | .ordinary m => AInclude m.payment.ticket
    | _ => True

def sufficesFor (offer : Path → Prop) (s : Input → Prop) :=
  ∀ x, offer (kind x) → (∀ a, s a → holds x a) → goal x

def needAll (offer : Path → Prop) (s : Input → Prop) :=
  (∀ a, offer (need a) → a ≠ arrival → s (.direct a)) ∧
  (offer .ordinary → s (.direct arrival) ∨ (s .send ∧ s .includeCall))

private theorem extra (a : Fact) (ne : a ≠ arrival) :
    holds (broken a) send ∧ holds (broken a) includeCall := by
  cases a <;> first | contradiction | exact onTime | exact ⟨trivial, trivial⟩

private def silent : Case :=
  .ordinary { Example.market with payment := Exercise.missingWorld .submission }

private theorem silence : ¬ goal silent ∧ holds silent includeCall ∧
    ∀ a, a ≠ arrival → fact silent a := by
  refine ⟨fun g => Exercise.fails .submission (necessary (g nonvacuous.1)).2.2.2.1, nobody.1, ?_⟩
  intro a ne
  have ok := (live .ordinary).2 a
  cases a with
  | arrival => contradiction
  | execution => exact fun _ h => by contradiction
  | _ => exact ok

theorem classification (offer : Path → Prop) (s : Input → Prop) :
    sufficesFor offer s ↔ needAll offer s := by
  constructor
  · intro ok
    constructor
    · intro a active ne
      apply Classical.byContradiction
      intro omitted
      apply fails a
      apply ok (broken a) (by rwa [own_path])
      rintro (b | _ | _) hb
      · exact preserves a b (fun e => omitted (e ▸ hb))
      · exact (extra a ne).1
      · exact (extra a ne).2
    · intro active
      by_cases directArrival : s (direct arrival)
      · exact .inl directArrival
      right
      constructor
      · apply Classical.byContradiction
        intro no
        apply silence.1
        apply ok silent active
        rintro (a | _ | _) ha
        · exact silence.2.2 a (fun eq => directArrival (eq ▸ ha))
        · contradiction
        · exact silence.2.1
      · apply Classical.byContradiction
        intro no
        apply fails arrival
        apply ok (broken arrival) active
        rintro (a | _ | _) ha
        · exact preserves arrival a (fun eq => directArrival (eq ▸ ha))
        · exact ⟨11, rfl, by decide, by decide⟩
        · contradiction
  · rintro ⟨core, dispatch⟩ x active facts
    apply (Minimum.classification offer (fun a => offer (need a))).mpr (fun _ h => h) x active
    intro a hit
    by_cases timing : a = arrival
    · subst a
      rcases dispatch hit with observed | ⟨sent, included⟩
      · exact facts _ observed
      cases x with
      | ordinary m => exact arrives (facts _ sent) (facts _ included)
      | fork _ => trivial
      | repair _ => simp [fact]
    · exact facts _ (core _ hit timing)

def shortest (offer : Path → Prop) : Input → Prop
  | direct a => offer (need a)
  | _ => False

theorem weakest (offer : Path → Prop) :
    sufficesFor offer (shortest offer) ∧
      ∀ s, sufficesFor offer s → ∀ x, (∀ a, s a → holds x a) →
        ∀ a, shortest offer a → holds x a := by
  refine ⟨(classification _ _).mpr ⟨fun _ h _ => h, fun h => .inl h⟩, ?_⟩
  intro s ok x facts
  obtain ⟨core, dispatch⟩ := (classification _ _).mp ok
  rintro (a | _ | _) needIt <;> try contradiction
  by_cases timing : a = arrival
  · subst a
    rcases dispatch needIt with observed | ⟨sent, included⟩
    · exact facts _ observed
    cases x with
    | ordinary m => exact arrives (facts _ sent) (facts _ included)
    | fork _ => trivial
    | repair _ => simp [holds, fact]
  · exact facts _ (core _ needIt timing)

/-- Strict separation between actual arrival and the prospective ticket
conditions, even on a working service with the external inputs in place. -/
theorem late :
    Arrives Routes.lateSend.payment.ticket ∧ ¬ ASubmit Routes.lateSend.payment.ticket ∧
      Works Routes.lateSend := by
  refine ⟨⟨13, rfl, by unfold Window.inTime; decide⟩, ?_, Routes.late_but_paid.1⟩
  simp [ASubmit, Routes.lateSend, Example.market, Exercise.good, ready, window]

/-- The gate for each ordinary observation and fork decision must actually
pass on the history in question. No guard is required on the two-sale test. -/
def passes : Case → Prop
  | .ordinary m => calculated m
  | .fork c => c.bound + c.regret < c.premium
  | .repair _ => True

def delivered : Case → Prop
  | .ordinary m => Works m
  | .fork c => selected c
  | .repair f => funded f

theorem service (x : Case) : goal x ↔ (passes x → delivered x) := by
  cases x <;> simp [goal, passes, delivered]

/-- Every job must be evaluated using the actual joint history. A batch
may have dependencies, including the shared budgets within the repair case.
The necessity proof uses a single-job list, so it does not require the
ability to combine arbitrary examples into a reachable joint history. -/
def covers (offer : Path → Prop) (s : Input → Prop) :=
  ∀ xs : List Case, xs ≠ [] → (∀ x ∈ xs, offer (kind x)) →
    (∀ x ∈ xs, passes x) → (∀ a, s a → ∀ x ∈ xs, holds x a) → ∀ x ∈ xs, delivered x

theorem portfolio (offer : Path → Prop) (s : Input → Prop) :
    covers offer s ↔ needAll offer s := by
  rw [← classification]
  constructor
  · intro h x active facts
    apply (service x).mpr
    intro ok
    exact h [x] (by simp) (by simpa) (by simpa) (fun a ha => by simpa using facts a ha) x (by simp)
  · intro h xs _ active ok facts x mem
    exact (service x).mp (h x (active x mem) (fun a ha => facts a ha x mem)) (ok x mem)

/-- Choose a correct signal, access, and a response right at the worst
permitted side advantage. A tie including tolerance is enough to fail. -/
def adverse (premium bound : Int) (regret : Nat) : Choice :=
  { normal with premium, bound, regret, chosen := false, side := fun b => if b then 0 else bound }

theorem sharp (premium bound : Int) (regret : Nat) :
    (∀ c : Choice, c.premium = premium → c.bound = bound → c.regret = regret →
      (∀ a, choiceFact c a) → selected c) ↔ bound + regret < premium := by
  constructor
  · intro all
    apply Int.lt_of_not_ge
    intro low
    have facts : ∀ a, choiceFact (adverse premium bound regret) a := by
      intro a
      cases a <;> simp [choiceFact, adverse, normal, utility, feasible, Bool.forall_bool,
        Assumptions.«A-DECODE», Assumptions.«A-ACCESS», Assumptions.«A-RESPONSE»,
        Assumptions.«A-RUN»] <;> omega
    exact Bool.false_ne_true (all _ rfl rfl rfl facts).2
  · intro gap c p b r
    exact selects c (by rwa [p, b, r])

end Statoblast.Alternatives
