import Std

/-! Environmental interfaces. These concern the inputs and observations used
    in a particular claim. None is a global assertion about every token or key. -/
namespace Statoblast.External

section Identity
variable {Name Id Actor Request Result : Type}

/-- Name includes the semantic domain, for example genesis or a pair
    (parent, outcome). Compare only keys which the program treats as aliases
    when IDs match. Include earlier names whenever storage can still refer to them. -/
def ANames (relevant : Name → Prop) (key : Name → Id) : Prop :=
  ∀ x y, relevant x → relevant y → key x = key y → x = y

/-- Request includes recipient, authority, amount, domain, nonce, expiry and
    message. External verification is sound on the messages actually accepted.
    The code still has to construct the right message and compare it correctly. -/
def AAuthority (accepted authorized : Actor → Request → Prop) : Prop :=
  ∀ who request, accepted who request → authorized who request

/-- Relevant observations relied on as irreversible remain valid on the
    finalized chain. It is enough to preserve this projection of the history. -/
def AFinal (used : Nat → Prop) (observed finalValue : Nat → Result) : Prop :=
  ∀ i, used i → observed i = finalValue i

theorem transport {used : Nat → Prop} {observed finalValue : Nat → Result}
    (stable : AFinal used observed finalValue) {i : Nat} (relevant : used i)
    {p : Result → Prop} (localFact : p (observed i)) : p (finalValue i) := by
  rwa [← stable i relevant]

theorem authorization {relevant : Name → Prop} {key : Name → Id}
    {verified permitted : Actor → Id → Prop}
    (binding : ANames relevant key) (authority : AAuthority verified permitted)
    {who : Actor} {x y : Name} (hx : relevant x) (hy : relevant y)
    (allowed : verified who (key x)) (lookup : key x = key y) :
    x = y ∧ permitted who (key y) := by
  exact ⟨binding x y hx hy lookup, lookup ▸ authority who _ allowed⟩

theorem collision : ¬ ANames (fun _ : Bool => True) (fun _ => 0) := by
  intro h
  have contra := h true false trivial trivial rfl
  contradiction

theorem forgery :
    ¬ AAuthority (fun (_ : Unit) (_ : Unit) => True) (fun _ _ => False) :=
  fun h => h () () trivial

theorem reversal : ¬ AFinal (fun i => i = 3) (fun _ => true) (fun _ => false) := by
  intro h
  have contra := h 3 rfl
  contradiction

end Identity

/-- A signed external transfer can be accepted at most once per owner, signing
    domain and single-use nonce. Occurrences are indexed by canonical trace order. -/
def ASingleUse {Nonce : Type} (accepted : Nat → Nonce → Prop) : Prop :=
  ∀ i j n, accepted i n → accepted j n → i = j

theorem repeated : ¬ ASingleUse (fun (i : Nat) (_ : Unit) => i ≤ 1) :=
  fun h => Nat.zero_ne_one (h 0 1 () (by decide) (by decide))

/-- Amount actually obtained on an inbound call. Negative changes are possible.
    A successful return without a balance-difference check need not imply this. -/
structure Credit where
  booked : Nat
  received : Int
  extraLiabilities : Int
  otherCash : Int

def AReceipts (c : Credit) : Prop := c.received = (c.booked : Int)

/-- Further effects during this call, including callbacks, outside its modeled
    transfer. Noninterference for backing permits a fully backed nested deposit.
    Separate authority and ordering checks are still needed. -/
def AOtherEffects (c : Credit) : Prop := c.extraLiabilities ≤ c.otherCash

def afterCredit (slack : Int) (c : Credit) : Int :=
  slack + c.received - c.booked + c.otherCash - c.extraLiabilities

theorem credit_iff (slack : Int) (c : Credit) :
    0 ≤ afterCredit slack c ↔
      (c.booked : Int) - c.received + (c.extraLiabilities - c.otherCash) ≤ slack := by
  unfold afterCredit
  omega

theorem credit_safe {slack : Int} {c : Credit} (covered : 0 ≤ slack)
    (paid : AReceipts c) (other : AOtherEffects c) : 0 ≤ afterCredit slack c := by
  unfold AReceipts at paid
  unfold AOtherEffects at other
  rw [credit_iff]
  omega

theorem shortCredit : afterCredit 0 ⟨10, 9, 0, 0⟩ < 0 := by decide
theorem extraDebt : afterCredit 0 ⟨10, 10, 1, 0⟩ < 0 := by decide
theorem slackAbsorbs : afterCredit 1 ⟨10, 9, 0, 0⟩ = 0 := by decide

/-- For an external retirement sink, track how many units it removes from
    recirculation over the horizon used in the claim. -/
structure Genesis where
  grossRead : Nat
  grossReference : Nat
  countedBurns : Nat
  retired : Nat

def AGenesis (g : Genesis) : Prop := g.grossRead = g.grossReference
def ARetired (g : Genesis) : Prop := g.retired = g.countedBurns

def supply (g : Genesis) := g.grossRead - g.countedBurns
def reference (g : Genesis) := g.grossReference - g.retired

def threshold (s divisor : Nat) :=
  s / divisor + if s % divisor = 0 then 0 else 1

theorem supply_exact {g : Genesis} (read : AGenesis g) (burn : ARetired g) :
    supply g = reference g := by rw [supply, reference, read, burn]

theorem threshold_iff {d : Nat} (positive : 0 < d) (s wallet : Nat) :
    threshold s d ≤ wallet ↔ s ≤ wallet * d := by
  have div := Nat.div_add_mod s d
  have rem := Nat.mod_lt s positive
  rw [Nat.mul_comm d] at div
  unfold threshold
  constructor
  · intro h
    split at h
    · have le := Nat.mul_le_mul_right d (show s / d ≤ wallet by omega)
      omega
    · have le := Nat.mul_le_mul_right d (show s / d + 1 ≤ wallet by omega)
      rw [Nat.add_mul, Nat.one_mul] at le
      omega
  · intro h
    have le : s / d ≤ wallet := Nat.div_le_of_le_mul (by rwa [Nat.mul_comm d])
    split
    · omega
    · have ne : s / d ≠ wallet := by
        intro eq
        rw [eq] at div
        omega
      omega

/-- At initialization the stored positive bond must be strictly below the
    live non-decision threshold. Other opening guards still apply. -/
theorem opening_size_iff {d : Nat} (hd : 0 < d) (s bond : Nat) :
    bond < threshold (threshold s d) 2 ↔ bond * 2 * d < s := by
  have a := threshold_iff (by decide : 0 < 2) (threshold s d) bond
  have b := threshold_iff hd s (bond * 2)
  omega

theorem opening_edge :
    ¬ (10^18 < threshold (threshold (40 * 10^18) 20) 2) ∧
    10^18 < threshold (threshold (40 * 10^18 + 1) 20) 2 := by decide

theorem different_bucket :
    threshold (supply ⟨101, 100, 0, 0⟩) 20 = 6 ∧
    threshold (reference ⟨101, 100, 0, 0⟩) 20 = 5 := by decide

theorem failed_retirement :
    threshold (supply ⟨101, 101, 1, 0⟩) 20 = 5 ∧
    threshold (reference ⟨101, 101, 1, 0⟩) 20 = 6 := by decide

theorem same_bucket : threshold 99 20 = threshold 100 20 := by decide

/-- Child-cap shrinkage is not strict at every positive size. -/
def haircut (s d burnDivisor : Nat) := threshold s d / burnDivisor

theorem haircut_positive_iff {d b : Nat} (hd : 0 < d) (hb : 0 < b) (s : Nat) :
    0 < haircut s d b ↔ (b - 1) * d < s := by
  have t := threshold_iff hd s (b - 1)
  have f := Nat.le_div_iff_mul_le (x := 1) (y := threshold s d) hb
  rw [Nat.one_mul] at f
  unfold haircut
  omega

theorem zero_haircut : threshold 80 20 = 4 ∧ haircut 80 20 5 = 0 := by decide

end Statoblast.External
