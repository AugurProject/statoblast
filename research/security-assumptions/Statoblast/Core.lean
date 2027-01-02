import Statoblast.Invariants.Auction

/-! The twelve assumptions of docs/reference/security-model.html. Times are in
seconds, amounts in raw units and multipliers in basis points. Each definition
states what must be true outside the contracts. The theorems show what some of
them give and what fails without them, for the model only. -/
namespace Statoblast.Core
open Statoblast.Forks
open Statoblast.Invariants.Auction

def minute : Nat := 60
def day : Nat := 86400

/-- Genuine contracts. `genuine` lists the addresses the deployment created. -/
def «A1» {Address : Type} (used genuine : Address → Prop) := ∀ a, used a → genuine a

/-- Working chain. Every block follows the rules, records stay and block time
follows real time within `drift`. -/
def «A2» {State Record : Type} (rules : State → State → Prop) (state : Nat → State)
    (recorded : State → Record → Prop) (stamp wall : Nat → Nat) (drift : Nat) :=
  (∀ n, rules (state n) (state (n + 1))) ∧
  (∀ n m r, n ≤ m → recorded (state n) r → recorded (state m) r) ∧
  ∀ n, stamp n ≤ wall n + drift ∧ wall n ≤ stamp n + drift

/-- Urgent transactions land. `urgent` ones pay the market fee. -/
def «A3» {Tx : Type} (urgent : Tx → Prop) (sent included : Tx → Nat) :=
  ∀ t, urgent t → sent t ≤ included t ∧ included t ≤ sent t + 4 * minute

/-- One transfer, and one account's balance over a period without transfers. -/
structure Token where
  requested : Nat
  debited : Nat
  credited : Nat
  idleBefore : Nat
  idleAfter : Nat
  refuses : Bool
  callsOut : Bool
  acceptsZeroApproval : Bool

/-- Plain collateral token. -/
def «A4» (t : Token) :=
  t.debited = t.requested ∧ t.credited = t.requested ∧ t.idleBefore ≤ t.idleAfter ∧
  t.refuses = false ∧ t.callsOut = false ∧ t.acceptsZeroApproval = true

/-- For the router, WETH gives one unit for one unit of ETH and back. -/
def «A4-WETH» (wrap unwrap : Nat → Nat) := ∀ x, wrap x = x ∧ unwrap x = x

/-- Known REP supply of the first universe. `free` is REP somebody gets without
paying and `late` is REP that appears after the first fork. -/
def «A5» (reported actual free late negligible : Nat) :=
  reported = actual ∧ actual ≤ 11000000 * 10^18 ∧ free ≤ negligible ∧ late ≤ negligible

/-- One clear answer, in time, for everyone who will stake on the truth. -/
def «A6» {Person Answer : Type} (honest : Person → Prop) (reads : Person → Answer)
    (truth : Answer) (endTime factsPublic : Nat) (reaction : Person → Nat) :=
  ∀ p, honest p → reads p = truth ∧ factsPublic + reaction p ≤ endTime + 3 * day

/-- Somebody files. `none` means that nobody made the call. -/
def «A7» {Call : Type} (due : Call → Prop) (done : Call → Option Nat) (last : Call → Nat) :=
  ∀ c, due c → ∃ t, done c = some t ∧ t ≤ last c

/-- Stake that stops a false side from winning: one unit more than it has, or
the limit of 2.5% of the supply at which the game can no longer end. -/
def limitStake (supply : Nat) := (supply + 39) / 40
def enoughStake (supply falseRep : Nat) := min (falseRep + 1) (limitStake supply)

/-- Somebody defends the truth. `attacks` holds the false side's REP on each
attacked question of one universe. -/
def «A8» (supply unpledgedRep : Nat) (attacks : List Nat) (answered closes : Nat → Nat) :=
  (attacks.map (enoughStake supply)).sum ≤ unpledgedRep ∧
  ∀ i, i < attacks.length → answered i < closes i

/-- The reported price is within 5% of the market. -/
def near (price market : Nat) := 95 * market ≤ 100 * price ∧ 100 * price ≤ 105 * market

/-- Somebody checks the price. `market r` is the market price when that
somebody looks, at most 4 minutes after the report. `disputed` is when the dispute was sent. -/
def «A9» {Report : Type} (price market opened : Report → Nat)
    (disputed : Report → Option Nat) (funds needed : Report → Nat) :=
  ∀ r, ¬ near (price r) (market r) →
    needed r ≤ funds r ∧ ∃ t, disputed r = some t ∧ t ≤ opened r + 4 * minute

/-- A fresh price can be had within `wait` seconds of each need. -/
def «A10» (need accepted : Nat → Prop) (wait : Nat) :=
  ∀ t, need t → ∃ u, accepted u ∧ t ≤ u ∧ u ≤ t + wait

/-- Forks do not keep coming. `delays` holds the waiting time each fork adds. -/
def «A11» (delays : List Nat) (most : Nat) :=
  delays.length ≤ most ∧ ∀ d ∈ delays, d ≤ 63 * day

/-- One parent pool at a fork. `own` is the pledged REP that chose this child,
`chosen` the REP that chose any child and `commitment` what came with `own`.
`bids` is the cash this child's auction keeps. -/
structure Fork where
  cash : Nat
  pledged : Nat
  chosen : Nat
  multiplier : Nat
  ordered : 0 < chosen ∧ chosen ≤ pledged

structure Child where
  own : Nat
  commitment : Nat
  bids : Nat

def Child.cash (c : Child) (f : Fork) :=
  carried f.cash f.pledged f.chosen c.own (carryLimit c.commitment f.multiplier) + c.bids

/-- The true child is funded after a fork on the holder's own question, without
and with bidders. `owed` exceeds the cash if an older shortfall remains. -/
def «A12-OWN» (f : Fork) (owed : Nat) (c : Child) :=
  (owed = f.cash ∧ c.own = f.chosen ∧
    (c.own = f.pledged ∨ f.cash ≤ carryLimit c.commitment f.multiplier)) ∨
  owed ≤ c.cash f

/-- The children together are funded after a fork on another question. -/
def «A12-OTHER» (f : Fork) (owed : Nat) (cs : List Child) :=
  (owed = f.cash ∧ (cs.map Child.own).sum = f.chosen ∧
    (f.chosen = f.pledged ∨
      ∀ c ∈ cs, parentShare f.cash c.own f.chosen ≤ carryLimit c.commitment f.multiplier)) ∨
  owed ≤ (cs.map fun c => c.cash f).sum

/-! What the assumptions give. -/

/-- With A12 the true child holds all that is owed. -/
theorem own_fork_paid {f : Fork} {owed : Nat} {c : Child} (h : «A12-OWN» f owed c) :
    owed ≤ c.cash f := by
  rcases h with ⟨rfl, all, enough⟩ | bids
  · obtain ⟨pos, le⟩ := f.ordered
    unfold Child.cash carried
    rw [all, if_neg (by omega)]
    have whole : ∀ t, 0 < t → parentShare f.cash t t = f.cash := fun t ht => by
      simp [parentShare, Nat.mul_div_cancel _ ht]
    rcases enough with none | limit
    · rw [← all, none] at *
      have := whole f.pledged (by omega)
      omega
    · have := whole f.chosen pos
      omega
  · exact bids

private theorem larger_share {cash own chosen pledged : Nat} (pos : 0 < chosen)
    (le : chosen ≤ pledged) : parentShare cash own pledged ≤ parentShare cash own chosen :=
  Nat.div_le_div_left le pos

/-- The children together miss less than one raw unit per child. -/
theorem other_fork_paid {f : Fork} {owed : Nat} {cs : List Child}
    (h : «A12-OTHER» f owed cs) :
    owed ≤ (cs.map fun c => c.cash f).sum + cs.length := by
  rcases h with ⟨rfl, all, enough⟩ | bids
  · obtain ⟨pos, le⟩ := f.ordered
    have each : ∀ c ∈ cs, parentShare f.cash c.own f.chosen ≤ c.cash f := by
      intro c hc
      unfold Child.cash carried
      split
      · rename_i zero
        simp [parentShare, zero]
      · rcases enough with none | limit
        · rw [none]
          omega
        · have := limit c hc
          omega
    have round := rounding_from_allocations (cash := f.cash) (limit := fun _ => 0) pos all
    simp only [carried_when_all_chose] at round
    have total : ((cs.map Child.own).map fun k => parentShare f.cash k f.chosen).sum ≤
        (cs.map fun c => c.cash f).sum := by
      clear all enough round
      induction cs with
      | nil => simp
      | cons c cs ih =>
        have head := each c (by simp)
        have tail := ih fun d hd => each d (by simp [hd])
        simp only [List.map_cons, List.sum_cons] at *
        omega
    have short := round.2
    rw [List.length_map] at short
    omega
  · omega

/-- With A3 and A9, a report nobody disputed for 8 minutes was near the market
price at the moment of the check. -/
theorem accepted_price_near {Report : Type} {price market opened included : Report → Nat}
    {disputed : Report → Option Nat} {funds needed : Report → Nat}
    (check : «A9» price market opened disputed funds needed)
    (land : ∀ r t, disputed r = some t → included r ≤ t + 4 * minute) (r : Report)
    (standing : ∀ t, disputed r = some t → opened r + 8 * minute < included r) :
    near (price r) (market r) := by
  by_cases h : near (price r) (market r)
  · exact h
  · obtain ⟨_, t, sent, early⟩ := check r h
    have := land r t sent
    have := standing t sent
    omega

/-- With the stake A8 provides, the false side is not strictly largest, or both
sides reach the limit and the game cannot end. -/
theorem lie_cannot_win (supply falseRep : Nat) :
    let truth := enoughStake supply falseRep
    falseRep < truth ∨ (limitStake supply ≤ truth ∧ limitStake supply ≤ falseRep) := by
  simp only [enoughStake]
  omega

/-- Reporting time is at most 52 days. A11 bounds the rest. -/
theorem question_ends {delays : List Nat} {most reporting : Nat}
    (few : «A11» delays most) (game : reporting ≤ 52 * day) :
    reporting + delays.sum ≤ 52 * day + most * (63 * day) := by
  obtain ⟨count, each⟩ := few
  have total : delays.sum ≤ delays.length * (63 * day) := by
    clear count game
    induction delays with
    | nil => simp
    | cons d ds ih =>
      have head := each d (by simp)
      have tail := ih fun x hx => each x (by simp [hx])
      simp only [List.sum_cons, List.length_cons, Nat.add_mul, Nat.one_mul]
      omega
  have := Nat.mul_le_mul_right (63 * day) count
  omega

/-! What fails without them. -/

/-- One tenth of the REP chose a false child and nobody bid: 90 of 100. -/
theorem false_choice : (Child.mk 90 90 0).cash ⟨100, 100, 100, 20000, by decide⟩ = 90 := by decide

/-- Half the owners of a full pool at 2x were absent: 60 of 100. -/
theorem absent_owners : (Child.mk 50 50 0).cash ⟨100, 100, 50, 20000, by decide⟩ = 60 := by decide

/-- Every REP chose, but commitment is badly spread over the children. Nothing
is missing if nobody was absent. With one absent owner the limit binds. -/
theorem spread_matters :
    let f : Fork := ⟨1000, 100, 90, 20000, by decide⟩
    (Child.mk 45 850 0).cash f + (Child.mk 45 50 0).cash f = 950 := by decide

/-- Commitment that must choose the true child in a full pool of 1,000,000 if
some owners are absent: 83.4% at 2x, 55.6% at 3x and more than all at 1.3x. -/
theorem full_pool_share :
    1000000 ≤ carryLimit 833334 20000 ∧ carryLimit 833333 20000 < 1000000 ∧
    1000000 ≤ carryLimit 555556 30000 ∧ carryLimit 555555 30000 < 1000000 ∧
    carryLimit 1000000 13000 < 1000000 := by decide

/-- Stake split over two honest answers loses although it is larger together.
With 11,000,000 REP all three stay below the limit of 275,000. -/
theorem split_truth : 250000 < 251000 ∧ 249999 < 251000 ∧ 251000 < 250000 + 249999 ∧
    251000 < limitStake 11000000 := by decide

end Statoblast.Core
