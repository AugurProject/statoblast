import Statoblast.External

/-! REPv2 genesis branch, with legacy REP balances partitioned by address.
See the deployment evidence in ../README.md. This models successful token
state changes, not reachability of a particular caller or an EVM interpreter. -/
namespace Statoblast.GenesisSupply
open External

inductive Bucket | zero | one | other

structure Ledger where
  issued : Nat
  zero : Nat
  one : Nat
  other : Nat

def Ledger.valid (l : Ledger) := l.issued = l.zero + l.one + l.other

def credit (l : Ledger) (b : Bucket) (n : Nat) : Ledger :=
  match b with
  | .zero => { l with zero := l.zero + n }
  | .one => { l with one := l.one + n }
  | .other => { l with other := l.other + n }

def debit (l : Ledger) (b : Bucket) (n : Nat) : Option Ledger :=
  match b with
  | .zero => if n ≤ l.zero then some { l with zero := l.zero - n } else none
  | .one => if n ≤ l.one then some { l with one := l.one - n } else none
  | .other => if n ≤ l.other then some { l with other := l.other - n } else none

inductive Reachable : Ledger → Prop
  | empty : Reachable ⟨0, 0, 0, 0⟩
  | mint {l} (prev : Reachable l) (b n) :
      Reachable (credit { l with issued := l.issued + n } b n)
  | burn {l r b n} (prev : Reachable l) (paid : debit l b n = some r) :
      Reachable { r with issued := l.issued - n }
  | transfer {l r b n} (prev : Reachable l) (paid : debit l b n = some r) (to : Bucket) :
      Reachable (credit r to n)

private theorem paid_sum {l r : Ledger} {b n} (h : l.valid)
    (paid : debit l b n = some r) :
    r.issued = l.issued ∧ r.zero + r.one + r.other + n = l.issued := by
  cases b <;> simp [debit] at paid <;> obtain ⟨_, rfl⟩ := paid <;>
    simp [Ledger.valid] at * <;> omega

theorem ledger_valid {l : Ledger} (path : Reachable l) : l.valid := by
  induction path with
  | empty => rfl
  | mint _ b _ ih => cases b <;> simp [Ledger.valid, credit] at * <;> omega
  | burn _ paid ih =>
    have := paid_sum ih paid
    simp [Ledger.valid]
    omega
  | transfer _ paid to ih =>
    have := paid_sum ih paid
    cases to <;> simp [Ledger.valid, credit] <;> omega

/-- SafeMath checks the intermediate sum before either subtraction. -/
def getter (v2 : Nat) (l : Ledger) : Option Nat :=
  let combined := v2 + l.issued
  if combined < 2^256 ∧ l.one ≤ combined ∧ l.zero ≤ combined - l.one then
    some (combined - l.one - l.zero)
  else none

/-- The independent reference counts the two eligible pools directly. -/
theorem gross_exact {l : Ledger} (path : Reachable l) (v2 : Nat)
    (fits : v2 + l.issued < 2^256) : getter v2 l = some (v2 + l.other) := by
  have h := ledger_valid path
  unfold Ledger.valid at h
  have first : l.one ≤ v2 + l.issued := by omega
  have second : l.zero ≤ v2 + l.issued - l.one := by omega
  simp [getter, fits, first, second]
  omega

/-- A completed migration from an ordinary holder transfers its legacy
balance to address 1 and mints exactly the same amount of REPv2. -/
theorem migration {l r : Ledger} {n v2 : Nat} (path : Reachable l)
    (paid : debit l .other n = some r) (fits : v2 + n + l.issued < 2^256) :
    getter (v2 + n) (credit r .one n) = getter v2 l := by
  have next := Reachable.transfer path paid .one
  simp [debit] at paid
  obtain ⟨_, rfl⟩ := paid
  rw [gross_exact next _ fits, gross_exact path _ (by omega)]
  simp [credit]
  omega

/-- The accounting result depends only on the snapshot and Zoltar guards. -/
theorem recorded {l : Ledger} {v2 gross counted : Nat}
    (path : Reachable l) (read : getter v2 l = some gross)
    (cap : gross ≤ 11000000 * 10^18) (enough : counted ≤ gross) :
    gross = v2 + l.other ∧ gross - counted + counted = v2 + l.other ∧
    gross - counted ≤ 11000000 * 10^18 := by
  have fits : v2 + l.issued < 2^256 := by
    by_cases h : v2 + l.issued < 2^256
    · exact h
    simp [getter, h] at read
  rw [gross_exact path _ fits] at read
  simp only [Option.some.injEq] at read
  omega

/-- Only the economic comparison needs continued retirement. -/
theorem supply_exact {l : Ledger} {v2 gross counted retired : Nat}
    (path : Reachable l) (read : getter v2 l = some gross)
    (cap : gross ≤ 11000000 * 10^18) (enough : counted ≤ gross)
    (burn : ARetired ⟨gross, v2 + l.other, counted, retired⟩) :
    let g : Genesis := ⟨gross, v2 + l.other, counted, retired⟩
    supply g = reference g ∧ ∀ d, threshold (supply g) d = threshold (reference g) d := by
  have eq := (recorded path read cap enough).1
  simp [ARetired] at burn
  simp [supply, reference, burn, eq]

theorem overflow : getter (2^256 - 1) ⟨1, 0, 1, 0⟩ = none := by decide

theorem mainnet_sample :
    getter 2699915805936058714696546
      ⟨11000000000000000000000000, 6062264508956429190113, 9099347416536160753909262,
        11000000000000000000000000 - 6062264508956429190113 - 9099347416536160753909262⟩ =
      some 4594506124890941531597171 := by decide

end Statoblast.GenesisSupply
