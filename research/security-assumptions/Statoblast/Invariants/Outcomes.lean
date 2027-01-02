import Std

/-! Properties that state what people get, added in January 2027. The other
modules in this directory hold the steps that support them. Amounts are raw
units and one record holds one universe at one time. -/
namespace Statoblast.Invariants.Outcomes

private def bps : Nat := 10000

/-- Fees owed by custody, split by who they are for. `dust` stays over. -/
def «I-FEE-BACKING» (owed claimable vesting waitingForBurn dust smallest : Nat) : Prop :=
  owed = claimable + vesting + waitingForBurn + dust ∧ dust ≤ smallest

/-- The fault that no test caught: charged fees that nobody can claim. -/
theorem stranded_fees : ¬ «I-FEE-BACKING» 496 3 0 0 493 1 := by simp [«I-FEE-BACKING»]

/-- Before the fork moves the pledge, custody holds both parts. -/
def «I-REP-CUSTODY» (held free pledged : Nat) (moved : Bool) : Prop :=
  free + (if moved then 0 else pledged) ≤ held

/-- `waiting` holds shares in earlier universes that can still move here. -/
def «I-SHARE-SUPPLY» (divisor : Nat) (wallets waiting : List Nat) : Prop :=
  wallets.sum + waiting.sum = divisor

/-- Migrating a holder's whole balance again after a top-up breaks the sum. -/
theorem repeated_migration :
    «I-SHARE-SUPPLY» 100 [100] [0] ∧ ¬ «I-SHARE-SUPPLY» 100 [190] [0] := by
  simp [«I-SHARE-SUPPLY»]

/-- What one holder's shares pay before and after somebody else's call. `fees`
is the holder's part of fees charged by `I-HOLDER-FEES`. -/
def «I-HOLDER-VALUE» (before after fees : Nat) : Prop := before ≤ after + fees + 1

/-- Fees on one share without a fork. `floor` is the pool's minimum rate. -/
def «I-HOLDER-FEES» (before after annual resolution floor paid accepted : Nat) : Prop :=
  before ≤ after + annual + resolution + 1 ∧ floor ≤ after + 1 ∧ paid ≤ accepted

/-- `shares` of any winner pay what as many complete sets pay, rounding included. -/
def «I-EQUAL-PAYOUT» (completeSet : Nat → Nat) (payout : Nat → Nat → Nat) : Prop :=
  ∀ winner shares, winner < 3 → payout winner shares = completeSet shares

/-- A final claim can be redeemed at every later time, in every state of
prices, providers and other questions. -/
def «I-REDEEMABLE» {State : Type} (finalAt : Nat) (redeems : State → Nat → Bool) : Prop :=
  ∀ state t, finalAt ≤ t → redeems state t = true

/-- Share of the pledge that takeovers may take, out of `7200 * bps`. `seconds`
counts from when owner and pool were both short. -/
def takeoverShare (seconds : Nat) (sponsored : Bool) :=
  min (7200 * bps) (seconds * bps + if sponsored then 7200 * 200 else 0)

/-- `paid` is what earlier takeovers took since the start, `next` this one. -/
def «I-TAKEOVER-LIMIT» (ownerShort poolShort sponsored : Bool) (seconds pledge paid next missing : Nat) :
    Prop :=
  0 < next → ownerShort = true ∧ poolShort = true ∧
    (paid + next) * (7200 * bps) ≤ takeoverShare seconds sponsored * (pledge + paid) ∧
    next * (7200 * bps) ≤ takeoverShare seconds sponsored * (2 * missing)

/-- At the moment both are short at most 2% can go. After two hours all can. A
whole minute adds 1/120 and parts of a minute count. -/
theorem takeover_speed :
    takeoverShare 0 true * 100 = 2 * (7200 * bps) ∧ takeoverShare 7200 false = 7200 * bps ∧
    takeoverShare 60 false * 120 = 7200 * bps ∧ 0 < takeoverShare 1 false := by decide

/-- Raising commitment, withdrawing pledged REP and finishing an exit. -/
def «I-PRICE-AGE» (windowEnd now : Nat) (allowed : Bool) : Prop :=
  allowed = true → now < windowEnd + 13 * 60

/-- Opening a child works for everybody from the due time. `steps` is fixed. -/
def «I-FORK-FINISHES» {Caller : Type} (forkTime opened now steps most : Nat)
    (opens : Caller → Bool) : Prop :=
  max forkTime opened + 63 * 86400 ≤ now → steps ≤ most ∧ ∀ caller, opens caller = true

/-- No call changes a pool's settings or code, whoever makes it. -/
def «I-FIXED-POOL» {Settings Caller : Type} (created : Settings)
    (after : Caller → List Nat → Settings) : Prop :=
  ∀ caller calls, after caller calls = created

/-- Pairs of one trading factory as (question ledger, fee). -/
def «I-GENUINE-PAIR» (pairs : List (Nat × Nat)) (fee : Nat) (genuine : Nat → Bool) : Prop :=
  (pairs.map Prod.fst).Nodup ∧ ∀ p ∈ pairs, genuine p.1 = true ∧ p.2 = fee

end Statoblast.Invariants.Outcomes
