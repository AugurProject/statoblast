import Std

/-! Trading specifications for the canonical pair and router. Quantities are
raw natural numbers. The caller restricts comparisons to the representable
domain of the named Solidity operation. A zero mathematical output models an
unsuccessful forward quote. A proposition specifies a check on a concrete
observation, not a proof that a deployed contract always performs it. -/
namespace Statoblast.Invariants.Trading

structure Shares where
  invalid : Nat
  yes : Nat
  no : Nat
  deriving DecidableEq

structure Pair where
  yes : Nat
  no : Nat
  supply : Nat

def «I-PAIR-CUSTODY» (p : Pair) (actual : Shares) : Prop :=
  actual.invalid = 0 ∧ p.yes = actual.yes ∧ p.no = actual.no

/-- Distinct LP holders. In a self-transfer the single balance is unchanged. -/
def «I-LP-TRANSFER» (p q : Pair) (sent held received held' received' : Nat)
    (same : Bool) : Prop :=
  p.yes = q.yes ∧ p.no = q.no ∧ p.supply = q.supply ∧ sent ≤ held ∧
  if same then held' = held ∧ received = held ∧ received' = held
  else held' + sent = held ∧ received' = received + sent

def ceilQuot (n d : Nat) := (n + d - 1) / d

/-- The used amounts, after rounding back from the actual LP mint. -/
def «I-LP-DEPOSIT» (p : Pair) (minted yesIn noIn maxYes maxNo : Nat) : Prop :=
  0 < p.supply ∧ 0 < minted ∧
  yesIn = ceilQuot (minted * p.yes) p.supply ∧ yesIn ≤ maxYes ∧
  noIn = ceilQuot (minted * p.no) p.supply ∧ noIn ≤ maxNo

def «I-LP-EXIT» (p : Pair) (burned yesOut noOut minYes minNo : Nat) : Prop :=
  0 < burned ∧ burned ≤ p.supply ∧
  yesOut = p.yes * burned / p.supply ∧ noOut = p.no * burned / p.supply ∧
  minYes ≤ yesOut ∧ minNo ≤ noOut ∧ yesOut ≤ p.yes ∧ noOut ≤ p.no ∧ 0 < yesOut + noOut

structure Router where
  shares : Shares
  collateral : Nat
  native : Nat
  settlementAllowance : Nat

/-- Before attached ETH or incoming callback shares, and after refund or
payout. Assumes no outside balance changes and exact allowance consumption.
The pair's ERC-1155 operator approval is not a settlement allowance. -/
def «I-ROUTER-CUSTODY» (before after : Router) (mint : Bool) : Prop :=
  after.shares = before.shares ∧ after.collateral = before.collateral ∧
  after.native = before.native ∧
  after.settlementAllowance = (if mint then 0 else before.settlementAllowance)

def «I-ROUTER-BUDGET» (cash fee budget attached pulled wrapped refund : Nat)
    (isWeth : Bool) : Prop :=
  let spent := cash + fee
  0 < cash ∧ spent ≤ budget ∧
  if attached = 0 then pulled = spent ∧ wrapped = 0 ∧ refund = 0
  else isWeth = true ∧ attached = budget ∧ pulled = 0 ∧ wrapped = spent ∧
       refund + spent = budget

def «I-REDEEM-PAYOUT» (balance credited minimum tokens native : Nat) (isWeth : Bool) : Prop :=
  balance < credited ∧ minimum ≤ credited - balance ∧
  if isWeth then native = credited - balance ∧ tokens = 0
  else tokens = credited - balance ∧ native = 0

theorem budget_conservation {cash fee budget attached pulled wrapped refund : Nat}
    {isWeth : Bool}
    (h : «I-ROUTER-BUDGET» cash fee budget attached pulled wrapped refund isWeth) :
    pulled + attached = cash + fee + refund ∧ wrapped + refund = attached := by
  unfold «I-ROUTER-BUDGET» at h
  dsimp at h
  split at h <;> omega

theorem residue_is_not_payment : ¬ «I-REDEEM-PAYOUT» 4 11 8 11 0 false := by
  intro h
  exact (by decide : ¬ 8 ≤ 11 - 4) h.2.1

def bps : Nat := 10000

def forward (x y fee a : Nat) : Nat :=
  y * (a * (bps - fee)) / (x * bps + a * (bps - fee))

def backward (x y fee q : Nat) : Nat :=
  ceilQuot (q * (x * bps)) ((y - q) * (bps - fee))

def «I-SWAP-PRODUCT» (x y x' y' : Nat) : Prop := x * y ≤ x' * y'

/-- Applied to a successful exact-output or exact-input execution with its
actual debit and delivery. The limit is respectively a maximum or minimum. -/
def «I-SWAP-LIMITS» (x y fee requested limit debit delivery : Nat) (exactOut : Bool) : Prop :=
  0 < x ∧ 0 < debit ∧ 0 < delivery ∧ delivery < y ∧ fee < bps ∧
  if exactOut then delivery = requested ∧ debit = backward x y fee requested ∧ debit ≤ limit
  else debit = requested ∧ delivery = forward x y fee requested ∧ limit ≤ delivery

structure Window where
  now : Nat
  ends : Nat
  resolved : Bool
  forked : Bool
  operational : Bool

/-- Observations at the lifecycle guard of a successful opening, addition or swap. -/
def «I-TRADING-WINDOW» (w : Window) : Prop :=
  w.now < w.ends ∧ w.resolved = false ∧ w.forked = false ∧ w.operational = true

/-- For fixed balances, allowances, deadlines, slippage, recipient behavior
and execution conditions, changing only the market phase cannot disable removal. -/
def «I-EXIT-WINDOW» (canRemove : Window → Bool) : Prop :=
  ∀ w, canRemove w = true

theorem closure_independent {otherGuards : Bool} (passes : otherGuards = true) :
    «I-EXIT-WINDOW» (fun _ => otherGuards) := fun _ => passes

theorem activity_would_block_exit : ¬ «I-EXIT-WINDOW» Window.operational := by
  intro h
  exact Bool.false_ne_true (h ⟨1, 2, false, false, false⟩)

def «I-MIN-INPUT» (x y fee q : Nat) : Prop :=
  ∀ a, q ≤ forward x y fee a ↔ backward x y fee q ≤ a

private theorem ceiling_le {n d a : Nat} (hd : 0 < d) :
    ceilQuot n d ≤ a ↔ n ≤ a * d := by
  unfold ceilQuot
  rw [Nat.div_le_iff_le_mul hd]
  omega

/-- This comparison also accounts for the fallback path with wide products. -/
theorem least_input {x y fee q : Nat} (hx : 0 < x) (hq : q < y) (hf : fee < bps) :
    «I-MIN-INPUT» x y fee q := by
  intro a
  have pos := Nat.mul_pos hx (by decide : 0 < bps)
  have rem := Nat.mul_pos (Nat.sub_pos_of_lt hq) (Nat.sub_pos_of_lt hf)
  unfold forward backward
  rw [Nat.le_div_iff_mul_le (by omega), ceiling_le rem, Nat.mul_add]
  have step : a * ((y - q) * (bps - fee)) + q * (a * (bps - fee)) =
      y * (a * (bps - fee)) := by
    rw [← Nat.mul_assoc a, Nat.mul_comm a (y - q), Nat.mul_assoc,
      ← Nat.add_mul, Nat.sub_add_cancel (Nat.le_of_lt hq)]
  omega

/-- An affordable output leaves at least the original product even before
counting any additional donations made in the callback. -/
theorem product_of_quote {x y fee a q : Nat} (hq : q < y) (hf : fee < bps)
    (paid : backward x y fee q ≤ a) : «I-SWAP-PRODUCT» x y (x + a) (y - q) := by
  have rem := Nat.mul_pos (Nat.sub_pos_of_lt hq) (Nat.sub_pos_of_lt hf)
  have bound := Nat.le_trans ((ceiling_le rem).mp paid)
    (Nat.mul_le_mul_left a (Nat.mul_le_mul_left (y - q) (Nat.sub_le bps fee)))
  rw [← Nat.mul_assoc q, Nat.mul_comm q x, ← Nat.mul_assoc a] at bound
  have h := Nat.le_of_mul_le_mul_right bound (by decide : 0 < bps)
  unfold «I-SWAP-PRODUCT»
  rw [Nat.add_mul]
  have sum : x * (y - q) + x * q = x * y := by
    rw [← Nat.mul_add, Nat.sub_add_cancel (Nat.le_of_lt hq)]
  omega

theorem swap_preserves_product {x y fee request limit debit delivery : Nat} {exactOut : Bool}
    (h : «I-SWAP-LIMITS» x y fee request limit debit delivery exactOut) :
    «I-SWAP-PRODUCT» x y (x + debit) (y - delivery) := by
  obtain ⟨hx, _, _, hq, hf, side⟩ := h
  apply product_of_quote hq hf
  split at side
  · rw [side.1, side.2.1]
    exact Nat.le_refl _
  · apply (least_input hx hq hf debit).mp
    rw [side.1, side.2.1]
    exact Nat.le_refl _

/-- A minimal exact-output input can overshoot when used as exact input. -/
theorem overshoot : backward 1 4 0 1 = 1 ∧ forward 1 4 0 1 = 2 := by decide

def «I-TRADE-SPLIT» (x y fee a b : Nat) : Prop :=
  let first := forward x y fee a
  first + forward (x + a) (y - first) fee b ≤ forward x y fee (a + b)

def «I-REVERSE-TRADE» (x y fee a : Nat) : Prop :=
  let first := forward x y fee a
  forward (y - first) (x + a) fee first ≤ a

/-- Returning the full output restores y. Nondecreasing products on both
legs suffice for the reverse bound independently of the precise fee. -/
theorem reverse_bound {x y a returned midX midY : Nat} (hy : 0 < y)
    (one : «I-SWAP-PRODUCT» x y midX midY)
    (two : «I-SWAP-PRODUCT» midX midY (x + a - returned) y)
    (funded : returned ≤ x + a) : returned ≤ a := by
  have h := Nat.le_of_mul_le_mul_right (Nat.le_trans one two) hy
  omega

private theorem below_reserve {x y : Nat} (hx : 0 < x) (hy : 0 < y)
    (fee a : Nat) : forward x y fee a < y := by
  have pos := Nat.mul_pos hx (by decide : 0 < bps)
  unfold forward
  rw [Nat.div_lt_iff_lt_mul (by omega), Nat.mul_add y]
  exact Nat.lt_add_of_pos_left (Nat.mul_pos hy pos)

theorem reverse_trade {x y fee : Nat} (hx : 0 < x) (hy : 0 < y) (hf : fee < bps)
    (a : Nat) : «I-REVERSE-TRADE» x y fee a := by
  let q := forward x y fee a
  let r := forward (y - q) (x + a) fee q
  have hq : q < y := below_reserve hx hy fee a
  have hr : r < x + a := below_reserve (by omega) (by omega) fee q
  have one := product_of_quote hq hf ((least_input hx hq hf a).mp (Nat.le_refl _))
  have two := product_of_quote hr hf
    ((least_input (by omega : 0 < y - q) hr hf q).mp (Nat.le_refl _))
  unfold «I-SWAP-PRODUCT» at two
  rw [Nat.sub_add_cancel (Nat.le_of_lt hq), Nat.mul_comm (y - q), Nat.mul_comm y] at two
  exact reverse_bound hy one two (Nat.le_of_lt hr)

theorem trade_split {x y fee : Nat} (hx : 0 < x) (hy : 0 < y) (hf : fee < bps)
    (a b : Nat) : «I-TRADE-SPLIT» x y fee a b := by
  let q := forward x y fee a
  let r := forward (x + a) (y - q) fee b
  have hq : q < y := below_reserve hx hy fee a
  have hr : r < y - q := below_reserve (by omega) (by omega) fee b
  have first := (least_input hx hq hf a).mp (Nat.le_refl _)
  have second := (least_input (by omega : 0 < x + a) hr hf b).mp (Nat.le_refl _)
  have both : q + r < y := by omega
  apply (least_input hx both hf (a + b)).mpr
  unfold backward at *
  rw [ceiling_le (Nat.mul_pos (Nat.sub_pos_of_lt hq) (Nat.sub_pos_of_lt hf))] at first
  rw [ceiling_le (Nat.mul_pos (Nat.sub_pos_of_lt hr) (Nat.sub_pos_of_lt hf))] at second
  rw [ceiling_le (Nat.mul_pos (Nat.sub_pos_of_lt both) (Nat.sub_pos_of_lt hf))]
  have extra : a * (r * (bps - fee)) ≤ r * (a * bps) := by
    rw [Nat.mul_left_comm a r]
    exact Nat.mul_le_mul_left _ (Nat.mul_le_mul_left _ (Nat.sub_le _ _))
  have eq : a * ((y - q) * (bps - fee)) =
      a * ((y - q - r) * (bps - fee)) + a * (r * (bps - fee)) := by
    rw [← Nat.mul_add, ← Nat.add_mul, Nat.sub_add_cancel (Nat.le_of_lt hr)]
  rw [eq] at first
  rw [Nat.add_mul x, Nat.mul_add r] at second
  rw [Nat.add_mul q, Nat.add_mul a, ← Nat.sub_sub]
  omega

def price (y n : Nat) := bps * n / (y + n)

def «I-PRICE-SYMMETRY» (y n k : Nat) : Prop :=
  price y n + price n y = (if (bps * n) % (y + n) = 0 then bps else bps - 1) ∧
  price (k * y) (k * n) = price y n ∧ price (k * n) (k * y) = price n y

theorem price_scaling (y n : Nat) {k : Nat} (hk : 0 < k) :
    price (k * y) (k * n) = price y n := by
  unfold price
  rw [← Nat.mul_add, Nat.mul_left_comm bps k n, Nat.mul_div_mul_left _ _ hk]

theorem price_symmetry {y n k : Nat} (positive : 0 < y + n) (hk : 0 < k) :
    «I-PRICE-SYMMETRY» y n k := by
  refine ⟨?_, price_scaling _ _ hk, price_scaling _ _ hk⟩
  unfold price
  rw [Nat.add_comm n y]
  have left := Nat.div_add_mod (bps * n) (y + n)
  have right := Nat.div_add_mod (bps * y) (y + n)
  have combined : (y + n) * (bps * n / (y + n) + bps * y / (y + n)) +
      bps * n % (y + n) + bps * y % (y + n) = (y + n) * bps := by
    rw [Nat.mul_add, Nat.mul_comm (y + n) bps, Nat.mul_add bps]
    omega
  have modN := Nat.mod_lt (bps * n) positive
  have modY := Nat.mod_lt (bps * y) positive
  apply Nat.eq_of_mul_eq_mul_left positive
  have units : (y + n) ∣ (bps * n % (y + n) + bps * y % (y + n)) := by
    have d := Nat.dvd_sub (Nat.dvd_mul_right (y + n) bps)
      (Nat.dvd_mul_right (y + n) (bps * n / (y + n) + bps * y / (y + n)))
    rw [show (y + n) * bps - (y + n) * (bps * n / (y + n) + bps * y / (y + n)) =
      bps * n % (y + n) + bps * y % (y + n) by omega] at d
    exact d
  obtain ⟨a, ha⟩ := units
  have small : a < 2 := by
    by_cases h : a < 2
    · exact h
    have h' := Nat.mul_le_mul_left (y + n) (show 2 ≤ a by omega)
    omega
  split
  · have : a = 0 := by
      by_cases h : a = 0
      · exact h
      rw [show a = 1 by omega, Nat.mul_one] at ha
      omega
    rw [this, Nat.mul_zero] at ha
    omega
  · rw [Nat.mul_sub, Nat.mul_one]
    have : a = 1 := by
      by_cases h : a = 1
      · exact h
      rw [show a = 0 by omega, Nat.mul_zero] at ha
      omega
    rw [this, Nat.mul_one] at ha
    omega

def initial (m p : Nat) : Nat × Nat :=
  if p < 5000 then (m, m * p / (bps - p)) else (m * (bps - p) / p, m)

def «I-INITIAL-PRICE» (m p : Nat) : Prop :=
  let (y, n) := initial m p
  initial m (bps - p) = (n, y) ∧
  (p ≤ 5000 → price y n ≤ p) ∧ (5000 ≤ p → p ≤ price y n)

def «I-LP-BACKING» (p q : Pair) (liquidityChange : Bool) : Prop :=
  p.yes * p.no * q.supply^2 ≤ q.yes * q.no * p.supply^2 ∧
  (liquidityChange = true →
    p.yes * q.supply ≤ q.yes * p.supply ∧ p.no * q.supply ≤ q.no * p.supply)

/-- Per-reserve non-dilution implies product backing for liquidity changes. -/
theorem backing_of_sides {p q : Pair} (yes : p.yes * q.supply ≤ q.yes * p.supply)
    (no : p.no * q.supply ≤ q.no * p.supply) : «I-LP-BACKING» p q true := by
  refine ⟨?_, fun _ => ⟨yes, no⟩⟩
  rw [Nat.pow_two, Nat.pow_two, Nat.mul_mul_mul_comm p.yes p.no,
    Nat.mul_mul_mul_comm q.yes q.no]
  exact Nat.mul_le_mul yes no

theorem deposit_preserves_backing {p : Pair} {minted yi ni maxY maxN : Nat}
    (h : «I-LP-DEPOSIT» p minted yi ni maxY maxN) :
    «I-LP-BACKING» p ⟨p.yes + yi, p.no + ni, p.supply + minted⟩ true := by
  obtain ⟨hs, _, rfl, _, rfl, _⟩ := h
  apply backing_of_sides
  all_goals
    simp only [Nat.mul_add, Nat.add_mul]
    apply Nat.add_le_add_left
    rw [Nat.mul_comm _ minted]
    exact (ceiling_le hs).mp (Nat.le_refl _)

theorem exit_preserves_backing {p : Pair} {burned yo no minY minN : Nat}
    (h : «I-LP-EXIT» p burned yo no minY minN) :
    «I-LP-BACKING» p ⟨p.yes - yo, p.no - no, p.supply - burned⟩ true := by
  obtain ⟨_, _, rfl, rfl, _⟩ := h
  apply backing_of_sides
  all_goals
    simp only [Nat.mul_sub, Nat.sub_mul]
    exact Nat.sub_le_sub_left (Nat.div_mul_le_self _ _) _

def «I-LOCKED-LIQUIDITY» (p : Pair) (locked : Nat) : Prop :=
  1000 ≤ locked ∧ locked ≤ p.supply

def «I-ENTRY-SHARES» (minted sold swapOut invalid long minimum : Nat) : Prop :=
  0 < minted ∧ sold = minted ∧ invalid = minted ∧ long = minted + swapOut ∧ minimum ≤ long

def «I-EXIT-SHARES» (x y fee m invalid supplied spent refund : Nat) : Prop :=
  0 < m ∧ m < y ∧ invalid = m ∧ spent = m + backward x y fee m ∧
  spent + refund = supplied

def «I-INITIAL-SUPPLY» (prefunded sentToSink : Shares)
    (yesIn noIn returned locked supply : Nat) (sameRecipient : Bool) : Prop :=
  let scale := min yesIn noIn
  prefunded = sentToSink ∧ 1000 < scale ∧ returned + 1000 = scale ∧
  locked = (if sameRecipient then scale else 1000) ∧ supply = scale

theorem initial_lock {pre sink : Shares} {y n returned locked supply : Nat} {same : Bool}
    (h : «I-INITIAL-SUPPLY» pre sink y n returned locked supply same) :
    «I-LOCKED-LIQUIDITY» ⟨y, n, supply⟩ locked := by
  unfold «I-INITIAL-SUPPLY» at h
  unfold «I-LOCKED-LIQUIDITY»
  dsimp at *
  split at h <;> omega

/-- The cheaper side of the initial deposit uses floor division. -/
private theorem low_price {m p : Nat} (hp : p < bps) :
    price m (m * p / (bps - p)) ≤ p := by
  let n := m * p / (bps - p)
  have bound : (bps - p) * n ≤ p * m := by
    rw [Nat.mul_comm p m]
    exact Nat.mul_div_le _ _
  have split : (bps - p) * n + p * n = bps * n := by
    rw [← Nat.add_mul, Nat.sub_add_cancel (Nat.le_of_lt hp)]
  change bps * n / (m + n) ≤ p
  apply Nat.div_le_of_le_mul
  rw [Nat.mul_comm (m + n), Nat.mul_add p]
  omega

private theorem high_price {m p : Nat} (hm : 0 < m) (hp : p < bps) :
    p ≤ price (m * (bps - p) / p) m := by
  let y := m * (bps - p) / p
  have bound : p * y ≤ (bps - p) * m := by
    rw [Nat.mul_comm (bps - p) m]
    exact Nat.mul_div_le _ _
  have split : (bps - p) * m + p * m = bps * m := by
    rw [← Nat.add_mul, Nat.sub_add_cancel (Nat.le_of_lt hp)]
  change p ≤ bps * m / (y + m)
  rw [Nat.le_div_iff_mul_le (Nat.add_pos_right y hm), Nat.mul_add]
  omega

theorem initial_price {m p : Nat} (hm : 0 < m) (hp : p < bps) :
    «I-INITIAL-PRICE» m p := by
  have rev : bps - (bps - p) = p := Nat.sub_sub_self (Nat.le_of_lt hp)
  by_cases low : p < 5000
  · have other : ¬ bps - p < 5000 := by unfold bps; omega
    simp [«I-INITIAL-PRICE», initial, low, other, rev, low_price (m := m) hp, show ¬ 5000 ≤ p by omega]
  by_cases high : 5000 < p
  · have other : bps - p < 5000 := by unfold bps; omega
    simp [«I-INITIAL-PRICE», initial, low, other, rev, high_price hm hp, show ¬ p ≤ 5000 by omega]
  have middle : p = 5000 := by omega
  subst p
  have h := low_price (m := m) hp
  have g := high_price hm hp
  have eq : m * 5000 / 5000 = m := Nat.mul_div_cancel _ (by decide)
  have sub : bps - 5000 = 5000 := by decide
  simp [sub, eq] at h g
  simp [«I-INITIAL-PRICE», initial, sub, eq, h, g]

end Statoblast.Invariants.Trading
