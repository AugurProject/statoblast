import Statoblast.Service
import Statoblast.Minimality
import Statoblast.Capital
import Statoblast.Outcomes
import Statoblast.Monitoring

/-! A deliberately small end-to-end instance of Service.Functions. One
    existing market, one first purchase, two public opportunities, the whole
    winning balance exercised by its original owner. No fork or intervening
    transfers. Natural stages 0,1,2 are ordered phases, not elapsed seconds.
    The price promise concerns the raw mark on one specified lot. -/
namespace Statoblast.Lifecycle

open Service Outcomes Outcomes.Duel Settlement

inductive Job
  | buy | decision | exercise
  deriving DecidableEq

structure Play where
  opener : Move
  reply : Move → Move

structure Market where
  -- Post-checkpoint purchase snapshot. Demand includes other commitments.
  cash : Nat
  fee : Nat
  minShares : Nat
  maxFee : Nat
  balance : Nat
  allowance : Nat
  demand : Nat
  positions : List Capital.Position
  multiplier : Nat
  report : Prices.Report
  lot : Prices.Order
  venue : Prices.Market
  reported : Nat
  used : Nat
  marketValue : Nat
  tolerance : Nat
  validUse : Prices.ValidUse lot report reported used
  positiveMultiplier : 0 < multiplier
  validPositions : ∀ a ∈ positions, 0 < a.commitment ∧ a.retained ≤ a.commitment
  principalPull : Movement
  feePull : Movement
  receiverCode : Bool
  acceptsBatch : Bool
  -- Already admitted public game. Each of the two funded turns can execute.
  reference : Outcome
  rules : Rules
  logScaled : Nat
  economy : Economy
  sizes : Sizes rules economy.x
  elapsed : Nat
  -- The post-fee book is fixed before exercise. One positive net claim.
  payment : Minimality.Exercise.World

def mark (m : Market) := Prices.value m.report m.lot

def Room (m : Market) :=
  m.demand + m.cash ≤ Capital.active (Prices.upper (Prices.price m.report)) m.multiplier m.positions

def Qualified (m : Market) :=
  0 < m.cash ∧ m.minShares ≤ m.cash ∧ m.fee ≤ m.maxFee ∧
  Capital.Funded m.balance m.allowance m.cash m.fee ∧ Room m

def Collectible (m : Market) :=
  ADelta m.principalPull ∧ ADelivery m.principalPull m.cash ∧
  (m.fee ≠ 0 → ADelta m.feePull ∧ ADelivery m.feePull m.fee) ∧
  Capital.AReceiver m.receiverCode m.acceptsBatch

def Issued (m : Market) :=
  0 < m.cash ∧ m.minShares ≤ m.cash ∧ m.fee ≤ m.maxFee ∧
  Capital.Funded m.balance m.allowance m.cash m.fee ∧
  m.cash ≤ Capital.capacity (Prices.upper (Prices.price m.report)) m.multiplier m.demand m.positions ∧
  passes m.principalPull m.cash = true ∧ (m.fee ≠ 0 → passes m.feePull m.fee = true) ∧
  (m.receiverCode = true → m.acceptsBatch = true)

theorem issues {m : Market} (q : Qualified m) (token : Collectible m) : Issued m := by
  obtain ⟨cash, shares, fee, funded, room⟩ := q
  obtain ⟨delta, transfer, feeTransfer, receiver⟩ := token
  exact ⟨cash, shares, fee, funded, (Capital.reservation_iff cash).mpr room,
    (checked_iff delta).mpr transfer, fun h => (checked_iff (feeTransfer h).1).mpr
      (feeTransfer h).2, receiver⟩

def result (m : Market) (p : Play) : Result :=
  read m.rules (Boundary.rounded m.rules m.logScaled) m.elapsed (book m.rules m.economy.x p.opener (p.reply p.opener))

def credited (m : Market) : Nat := m.payment.token.realCredit.toNat

def exercised (m : Market) : Prop :=
  Progress.Effective (Minimality.Exercise.call m.payment) (fun _ ok => ok = true)

def request (m : Market) : Job → Request
  | .buy => ⟨0, some 0, .entry m.minShares m.maxFee⟩
  | .decision => ⟨1, some 1, .answer⟩
  | .exercise => ⟨2, some 2, .redeem 0⟩

def event (m : Market) (p : Play) (j : Job) (t : Nat) (e : Event Outcome) : Prop :=
  Issued m ∧ match j with
  | .buy => t = 0 ∧ e = .issued m.cash m.fee
  | .decision => t = 1 ∧ ∃ y, result m p = .won y ∧ e = .delivered y
  | .exercise => t = 2 ∧ (∃ y, result m p = .won y) ∧ exercised m ∧ e = .paid (credited m)

/-- Accounting for just these two transfers and one indivisible payout.
    The reserve reduction for holding fees is the difference to the net book.
    Other users' claims and distribution of the fees are outside this model. -/
def Reconciled (m : Market) (p : Play) (t : Nat) :=
  (Issued m → Exact m.principalPull m.cash ∧ (m.fee ≠ 0 → Exact m.feePull m.fee)) ∧
  (∀ amount, event m p .exercise t (.paid amount) →
    Exact m.payment.token m.payment.amount ∧ amount = m.payment.amount ∧
    amount + (m.cash - m.payment.amount) = m.cash ∧
    ∀ u amount', event m p .exercise u (.paid amount') → u = t ∧ amount' = amount)

def scope (m : Market) : Scope Play Job Outcome where
  arbitrary := fun _ => True
  admitted := fun p => SubgamePerfect m.economy p.opener p.reply
  prefixEq := fun _ _ _ => True
  due := fun _ j r => r = request m j
  event := event m
  uses := fun p j t y => event m p j t (.delivered y)
  truth := fun _ _ => m.reference
  book := fun _ _ _ => m.payment.amount
  valuation := fun _ j t v => j = .buy ∧ t = 0 ∧ v = mark m
  benchmark := fun _ _ _ => m.venue m.lot m.used
  tolerance := fun _ => m.tolerance
  accounting := Reconciled m
  positiveClaim := fun _ j t => j = Job.buy ∧ t = 0 ∧ Issued m ∧ 0 < m.payment.amount

/-- The target is independent of request and event generation. -/
def jobs (m : Market) (j : Job) (ask : Ask) : Prop :=
  match j with
  | .buy => ask = .entry m.minShares m.maxFee
  | .decision => ask = .answer
  | .exercise => ask = .redeem 0

def advertised (m : Market) (kind : Ask → Prop) := ∃ j a, jobs m j a ∧ kind a

def Works (m : Market) := Baseline (scope m) (advertised m) (jobs m) (· = .buy)

theorem job_iff (m : Market) (j : Job) (a : Ask) :
    jobs m j a ↔ a = (request m j).ask := by cases j <;> rfl

theorem coverage {m : Market} (core : Functions (scope m) (advertised m)) : Works m := by
  obtain ⟨p, _, _, _, _, _, _, _, play, _⟩ := core.2.2.1
  refine ⟨core, ?_, ?_, ?_⟩
  · exact ⟨p, .buy, .decision, .exercise, request m .buy, request m .decision,
      request m .exercise, m.minShares, m.maxFee, 0, play, rfl, rfl, rfl, rfl,
      rfl, rfl, by simp [request], by simp [request]⟩
  · intro j ask job
    exact ⟨p, request m j, play, rfl, ((job_iff m j ask).mp job).symm⟩
  · rintro j rfl
    exact ⟨p, 0, mark m, play, rfl, rfl, rfl⟩

theorem payout {m : Market} (paid : Minimality.Exercise.Paid m.payment) :
    exercised m ∧ Exact m.payment.token m.payment.amount ∧ credited m = m.payment.amount := by
  obtain ⟨u, blockTime, window, result, exactPay⟩ := paid
  exact ⟨⟨u, blockTime, window, result⟩, exactPay, by simp [credited, exactPay.2]⟩

/-- The accounting implication still holds with no submission, inclusion,
    accurate price or willingness to report. Only completed movements matter. -/
theorem arbitrary_safety {m : Market} (cashDelta : ADelta m.principalPull)
    (feeDelta : m.fee ≠ 0 → ADelta m.feePull)
    (payDelta : ADelta m.payment.token)
    (exec : Progress.AExecution (Minimality.Exercise.call m.payment))
    (net : m.payment.amount ≤ m.cash) :
    Accounting (scope m) := by
  intro p _ t
  change Reconciled m p t
  constructor
  · rintro ⟨_, _, _, _, _, principal, fee, _⟩
    exact ⟨checked_exact cashDelta principal, fun h => checked_exact (feeDelta h) (fee h)⟩
  · rintro amount ⟨_, time, _, action, same⟩
    obtain ⟨u, arrived, _, ok⟩ := action
    rw [exec u arrived] at ok
    change Minimality.Exercise.model m.payment = true at ok
    have checked := (Bool.and_eq_true _ _).mp ok
    have real := checked_exact payDelta checked.2
    have exactCredit : credited m = m.payment.amount := by simp [credited, real.2]
    have eq : amount = m.payment.amount := (Event.paid.inj same).trans exactCredit
    refine ⟨real, eq, by omega, ?_⟩
    rintro u amount' ⟨_, second, _, _, duplicate⟩
    exact ⟨second.trans time.symm, Event.paid.inj (duplicate.trans same.symm)⟩

theorem reconciles {m : Market} (token : Collectible m)
    (net : m.payment.amount ≤ m.cash) (paid : Minimality.Exercise.Paid m.payment) :
    Accounting (scope m) := by
  intro p _ t
  change Reconciled m p t
  constructor
  · intro _
    exact ⟨token.2.1.2, fun h => (token.2.2.1 h).2.2⟩
  · rintro amount ⟨_, time, _, _, same⟩
    have cash := (payout (m := m) paid).2
    have eq : amount = m.payment.amount := (Event.paid.inj same).trans cash.2
    refine ⟨cash.1, eq, by omega, ?_⟩
    rintro u amount' ⟨_, second, _, _, duplicate⟩
    exact ⟨second.trans time.symm, Event.paid.inj (duplicate.trans same.symm)⟩

def DuelInputs (m : Market) :=
  delay + duration ≤ m.elapsed ∧
  0 < m.economy.firstFee ∧ 0 < m.economy.fee ∧
  EntryValue m.economy m.reference ∧ ExposureGap m.economy m.reference

/-- Diagnostics for this fixed lifecycle. The last three conditions describe
intermediate results to derive, never external premises in the catalog. -/
def Solved (m : Market) :=
  (∃ p, (scope m).admitted p) ∧
  (∀ p, (scope m).admitted p → result m p = .won m.reference)

def Quoted (m : Market) :=
  ∃ b, m.venue m.lot m.used = some b ∧ Prices.Within (mark m) b m.tolerance

def Diagnostic (m : Market) :=
  Qualified m ∧ Collectible m ∧ m.payment.amount ≤ m.cash ∧
  Minimality.Exercise.Paid m.payment ∧ Solved m ∧ Quoted m

theorem sufficient {m : Market} (conditions : Diagnostic m) : Works m := by
  obtain ⟨q, token, net, paid, ⟨⟨player, eq⟩, closes⟩, ⟨b, market, price⟩⟩ := conditions
  have issued := issues q token
  have collected := payout (m := m) paid
  apply coverage
  refine ⟨fun _ _ _ _ _ due => due, fun _ _ => trivial, ?_, ?_, reconciles token net paid, ?_, ?_, ?_⟩
  · exact ⟨player, .buy, request m .buy, m.minShares, m.maxFee, 0, m.cash, m.fee, eq,
      rfl, rfl, by simp [inWindow, request], ⟨issued, rfl, rfl⟩, q.1, q.2.1, q.2.2.1,
      rfl, rfl, issued, m.payment.positive⟩
  · rintro kind ⟨j, a, job, h⟩
    rw [(job_iff m j a).mp job] at h
    exact ⟨player, j, request m j, eq, rfl, h⟩
  · intro p play j req due
    change req = request m j at due
    subst req
    have answer : result m p = .won m.reference := closes p play
    cases j with
    | buy =>
      exact ⟨0, .issued m.cash m.fee, by simp [inWindow, request], ⟨issued, rfl, rfl⟩,
        q.1, q.2.1, q.2.2.1⟩
    | decision =>
      exact ⟨1, .delivered m.reference, by simp [inWindow, request],
        ⟨issued, rfl, m.reference, answer, rfl⟩, trivial⟩
    | exercise =>
      exact ⟨2, .paid (credited m), by simp [inWindow, request],
        ⟨issued, rfl, ⟨m.reference, answer⟩, collected.1, rfl⟩, Nat.zero_le _, collected.2.2⟩
  · intro p play j t y used
    have recorded : event m p j t (.delivered y) := used.elim id id
    have correct : result m p = .won m.reference := closes p play
    change y = m.reference
    cases j <;> simp [event, correct] at recorded
    exact recorded.2.2
  · rintro p _ j t v ⟨_, _, eq⟩
    change v = mark m at eq
    subst v
    exact ⟨b, market, price⟩

private theorem actual_and_checked {movement : Movement} {n : Nat}
    (checked : passes movement n = true) (real : Exact movement n) :
    ADelta movement ∧ ADelivery movement n := by
  simp [passes] at checked
  exact ⟨⟨real.1.trans checked.1.2.symm, real.2.trans checked.2.symm⟩, checked.1.1, real⟩

theorem necessary {m : Market} (works : Works m) : Diagnostic m := by
  obtain ⟨_, _, opening, _, accounting, promises, truth, accurate⟩ := works.1
  obtain ⟨p, j, _, _, _, t, _, _, play, _, _, _, _, _, _, _, claim⟩ := opening
  have issued : Issued m := claim.2.2.1
  obtain ⟨pos, quantity, fee, funded, room, checkBuy, checkFee, receiver⟩ := claim.2.2.1
  have ledger : Reconciled m p 2 := accounting p trivial 2
  obtain ⟨principal, fees⟩ := ledger.1 issued
  obtain ⟨_, e, _, event, _⟩ := promises p play .exercise (request m .exercise) rfl
  obtain ⟨_, _, winner, called, _⟩ := event
  obtain ⟨u, arrived, window, ok⟩ := called
  have payoutEvent : Lifecycle.event m p .exercise 2 (.paid (credited m)) :=
    ⟨issued, rfl, winner, ⟨u, arrived, window, ok⟩, rfl⟩
  obtain ⟨exactPayment, eq, conservation, _⟩ := ledger.2 _ payoutEvent
  refine ⟨⟨pos, quantity, fee, funded, (Capital.reservation_iff pos).mp room⟩,
    ⟨(actual_and_checked checkBuy principal).1, (actual_and_checked checkBuy principal).2,
     fun h => actual_and_checked (checkFee h) (fees h), receiver⟩,
    by omega, ⟨u, arrived, window, ok, exactPayment⟩, ⟨⟨p, play⟩, ?_⟩, ?_⟩
  · intro other admitted
    obtain ⟨_, _, ⟨_, _, y, winner, same⟩⟩ :=
      due_answer promises truth admitted (j := .decision) (req := request m .decision) rfl rfl
    have correct : y = m.reference := (Event.delivered.inj same).symm
    exact correct ▸ winner
  · exact accurate p play .buy 0 (mark m) ⟨rfl, rfl, rfl⟩

theorem works_iff (m : Market) : Works m ↔ Diagnostic m := ⟨necessary, sufficient⟩

theorem service_from_mark {m : Market} (q : Qualified m) (token : Collectible m)
    (net : m.payment.amount ≤ m.cash) (game : DuelInputs m)
    (paid : Minimality.Exercise.Paid m.payment)
    (market : m.venue m.lot m.used = some m.marketValue)
    (price : Prices.Within (mark m) m.marketValue m.tolerance) :
    Works m := by
  obtain ⟨clock, first, second, entry, gap⟩ := game
  obtain ⟨⟨a, reply, eq⟩, closes⟩ :=
    equilibrium_closes (Boundary.rounded m.rules m.logScaled) m.sizes clock first second entry gap
  exact sufficient ⟨q, token, net, paid,
    ⟨⟨⟨a, reply⟩, eq⟩, fun p play => closes p.opener p.reply play⟩,
    m.marketValue, market, price⟩

/-- Replace the scalar price and payment conclusions by a prospective
    price-monitoring policy and one of the minimal exercise routes. -/
theorem from_inputs {m : Market} (q : Qualified m) (token : Collectible m)
    (net : m.payment.amount ≤ m.cash) (game : DuelInputs m)
    {s : Minimality.Exercise.Atom → Prop}
    (route : Minimality.Exercise.Includes Minimality.Exercise.Direct s ∨
      Minimality.Exercise.Includes Minimality.Exercise.Voluntary s)
    (inputs : ∀ a, s a → Minimality.Exercise.holds m.payment a)
    {W O : Type} {p : Monitoring.Policy O} {env : W → Monitoring.Round O}
    {noise alert move : Nat}
    (sensor : Monitoring.ASensor p env noise) (assets : Monitoring.ABalances p env)
    (reserve : Monitoring.ASlot p env) (act : Monitoring.AReact p env alert)
    (send : Monitoring.ATransport p env) (law : ∀ w, Monitoring.Law p (env w))
    (w : W) (last : (env w).replaced = false)
    (same : m.report = p.report (env w).view) (order : m.lot = p.order (env w).view)
    (finalQuote : Prices.AVenue m.venue m.lot m.used m.marketValue)
    (drift : Prices.Drift (env w).benchmark m.marketValue move)
    (budget : alert + noise + move ≤ m.tolerance) :
    Works m := by
  apply service_from_mark q token net game ((Minimality.Exercise.classification s).mpr route _ inputs)
    finalQuote
  have initial := Monitoring.prospective sensor assets reserve act send law w last
  have final := Prices.within_add initial drift
  unfold mark
  rw [same, order]
  unfold Monitoring.estimate Prices.Within at final
  unfold Prices.Within
  omega

namespace Example

def market : Market where
  cash := 11
  fee := 1
  minShares := 11
  maxFee := 1
  balance := 12
  allowance := 12
  demand := 0
  positions := [⟨50, 20, 20⟩]
  multiplier := 10500
  report := Monitoring.plan.report ()
  lot := Monitoring.plan.order ()
  venue := fun order _ => if order.lotRep = 12000 then some 10000 else none
  reported := 0
  used := 500
  marketValue := 10000
  tolerance := 500
  validUse := by unfold Prices.ValidUse; decide
  positiveMultiplier := by decide
  validPositions := by simp
  principalPull := honest 11
  feePull := honest 1
  receiverCode := false
  acceptsBatch := false
  reference := .yes
  rules := Boundary.rules
  logScaled := 17 * 693147
  economy := Duel.Examples.game 8 2 20
  sizes := Duel.Examples.positive.1
  elapsed := delay + duration
  payment := Minimality.Exercise.good

/-- The same report faces either a matching quote or a conflicting observation.
The same policy can act in the latter case before the round closes. -/
def observer : Monitoring.Policy Bool :=
  ⟨fun _ => Monitoring.plan.report (), fun _ => Monitoring.plan.order (),
   fun alarm => if alarm then 12000 else 10000, fun _ => 0, fun _ => 11500, fun _ => 20⟩

def env (alarm : Bool) : Monitoring.Round Bool :=
  ⟨alarm, if alarm then 12000 else 10000, fun _ => ⟨30000, 30000⟩, fun _ => 2,
   fun _ => 2, fun _ _ => some 100, alarm, if alarm then some 100 else none, false, alarm⟩

theorem alert_exercised :
    ¬ Prices.Within (Monitoring.estimate observer true) (env true).benchmark 500 ∧
    Prices.Executable (observer.report true) (Monitoring.attempt observer (env true)) ∧
    (env true).replaced = true := by
  refine ⟨?_, ⟨?_, rfl, 100, rfl, by decide, by decide⟩, rfl⟩
  · unfold Prices.Within
    decide
  · unfold Prices.Resources
    decide

/-- The benchmark, messages, price service slot and receipts can coexist.
    This is a witness in the reduced game, not a deployment trace. -/
theorem functions : Works market := by
  apply from_inputs (s := Minimality.Exercise.Direct) (p := observer)
    (env := env) (noise := 0) (alert := 500) (move := 0) (w := false)
  · unfold Qualified Capital.Funded Room
    decide
  · simp [Collectible, market, ADelta, ADelivery, Exact, honest, Capital.AReceiver]
  · decide
  · refine ⟨Nat.le_refl _, by decide, by decide, ?_, ?_⟩
    · unfold EntryValue
      decide
    · intro i
      cases i <;> decide
  · exact .inl fun _ selected => selected
  · exact fun a _ => Minimality.Exercise.nonempty.2 a
  · intro w
    cases w <;> unfold Prices.Within <;> decide
  · intro w
    cases w <;> unfold Prices.Resources <;> decide
  · intro w
    cases w <;> exact ⟨100, rfl, by decide, by decide⟩
  · intro w alert
    cases w
    · exact False.elim (alert (by unfold Prices.Within; decide))
    · rfl
  · intro w
    dsimp only
    intro sent
    cases w
    · contradiction
    · exact .inr rfl
  · intro w
    cases w
    · exact ⟨fun h => by contradiction, fun h => by have := h.2.1; contradiction⟩
    · exact ⟨fun _ => rfl, fun _ => rfl⟩
  · rfl
  · rfl
  · rfl
  · rfl
  · unfold Prices.Drift Prices.Within
    decide
  · decide

end Example
end Statoblast.Lifecycle
