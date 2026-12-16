import Std

/-! Specifications for registry, history and observation interfaces. A natural
number key denotes an ABI value. Callers supply the actual hash, recorded rows,
and initialized state. No cryptographic injectivity follows from these laws. -/
namespace Statoblast.Invariants.Records

def «I-QUESTION-REGISTRY» {Question : Type} (hash : Question → Nat) (q : Question)
    (id : Nat) (before after : List (Nat × Question))
    (malformed : Nat → Nat → Bool) (name : Nat → Nat → String) :=
  id = hash q ∧ id ∉ before.map Prod.fst ∧ after = before ++ [(id,q)] ∧
  ∀ row ∈ after, ∀ answer, malformed row.1 answer = true ↔ name row.1 answer = "Malformed"

def «I-SCALAR-LABELS» (ticks : Nat) (lo hi : Int) (label : Nat → String) (value : Nat → Int) :=
  value 0 = lo ∧ value ticks = hi ∧
  ∀ i j, i < j → j ≤ ticks → label i ≠ label j ∧ value i ≤ value j

/-- None represents the lookup's absence sentinel. -/
abbrev Item := Nat × Nat
def «I-HISTORY-LOOKUP» (rows : List Item) (t : Nat) (below above : Option Item) :=
  (match below with
   | none => ∀ x ∈ rows, t < x.1
   | some b => b ∈ rows ∧ b.1 ≤ t ∧ ∀ x ∈ rows, x.1 ≤ t → x.1 ≤ b.1) ∧
  (match above with
   | none => ∀ x ∈ rows, x.1 < t
   | some a => a ∈ rows ∧ t ≤ a.1 ∧ ∀ x ∈ rows, t ≤ x.1 → a.1 ≤ x.1)

def «I-HISTORY-NODES» (oldLast newLast head : Nat) (row : Item)
    (before after : Nat → List Item) :=
  head ≤ oldLast ∧ newLast = oldLast + 1 ∧ after newLast = row :: before head ∧
  (∀ x ∈ before head, x.1 < row.1) ∧ ∀ id, id ≤ oldLast → after id = before id

abbrev Word := BitVec 256
abbrev Pair := Word × Word
def plus (x y : Pair) : Pair := (x.1 + y.1, x.2 + y.2)

structure Queries where
  point : Nat → Pair
  inclusive : Nat → Pair

def «I-MATURITY-ORDER» (oldRoot newRoot t : Nat) (delta : Pair)
    (before after : Nat → Queries) :=
  after oldRoot = before oldRoot ∧
  (t = 0 → newRoot = oldRoot) ∧
  ∀ k, (after newRoot).point k =
    (if t ≠ 0 ∧ k = t then plus ((before oldRoot).point k) delta else (before oldRoot).point k) ∧
    (after newRoot).inclusive k =
    (if t ≠ 0 ∧ t ≤ k then plus ((before oldRoot).inclusive k) delta else (before oldRoot).inclusive k)

theorem exchange (x a b : Pair) : plus (plus x a) b = plus (plus x b) a := by
  simp only [plus, Prod.mk.injEq, BitVec.add_assoc]
  rw [BitVec.add_comm a.1 b.1, BitVec.add_comm a.2 b.2]
  exact ⟨rfl, rfl⟩

theorem undo (x a : Pair) : plus (plus x a) (-a.1, -a.2) = x := by
  simp [plus, BitVec.add_assoc, BitVec.add_neg_eq_sub, BitVec.add_sub_cancel]

def «I-DEPLOYMENT-MASK» (slots : List Nat) (hasCode : Nat → Bool) (mask : Word) :=
  slots.length ≤ 256 ∧ ∀ i : Fin 256, mask.getLsbD i.val =
    ((slots[i.val]?).map hasCode).getD false

/-- One chain. Local identifiers include the emitter. Quantity is in the
event's raw asset units. A replacement is compared at the same final block. -/
structure Projection where
  poolCashAndTime : Nat → Option (Nat × Nat)
  bidLotsFillRefund : Nat → Nat → Option (Nat × Nat × Nat)
  reportPending : Nat → Nat → Bool
  gameEscrow : Nat → Nat → Nat
  shareBalance : Nat → Nat → Nat → Nat

def «I-EVENT-REPLAY» (canonical replayed afterReorg : Projection) :=
  replayed = canonical ∧ afterReorg = replayed

/-- Logs here are already ordered, deduplicated and filtered by block hash. -/
theorem replay_suffix {State Log : Type} (step : State → Log → State) (initial : State)
    (common replacement : List Log) :
    replacement.foldl step (common.foldl step initial) =
      (common ++ replacement).foldl step initial := (List.foldl_append).symm

abbrev NonceKey := Nat × Nat × Nat
def «I-NONCE-SCOPE» (key : NonceKey) (used next : NonceKey → Bool)
    (permit permitNext : Nat → Nat → Nat) :=
  used key = false ∧ next key = true ∧ permitNext = permit ∧
    ∀ other, other ≠ key → next other = used other

theorem single_use {k : NonceKey} {used next later : NonceKey → Bool} {a b c : Nat → Nat → Nat}
    (consumed : «I-NONCE-SCOPE» k used next a b) : ¬ «I-NONCE-SCOPE» k next later b c := by
  intro repeated
  exact Bool.false_ne_true (repeated.1.symm.trans consumed.2.1)

def «I-AUTH-WINDOW» (now deadline validAfter validBefore : Nat) (permit transfer : Bool) :=
  (permit = true ↔ now ≤ deadline) ∧ (transfer = true ↔ validAfter < now ∧ now < validBefore)

/-- Persistent contract state and emitted logs only. Excludes gas and the
transaction sender's protocol nonce. Caught nested failures are separate. -/
def «I-ATOMICITY» {State Log : Type} (before after : State) (emitted : List Log) :=
  after = before ∧ emitted = []

end Statoblast.Invariants.Records
