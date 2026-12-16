namespace Trading8310

/-- Pair balances for the three canonical IDs in batch order. -/
structure Shares where
  invalid : Nat
  yes : Nat
  no : Nat

def quarantine (pre sink : Shares) : Shares × Shares :=
  if pre.invalid = 0 ∧ pre.yes = 0 ∧ pre.no = 0 then (pre,sink)
  else (⟨pre.invalid-pre.invalid,pre.yes-pre.yes,pre.no-pre.no⟩,
    ⟨sink.invalid+pre.invalid,sink.yes+pre.yes,sink.no+pre.no⟩)

theorem swept (pre sink : Shares) :
    quarantine pre sink = (⟨0,0,0⟩,⟨sink.invalid+pre.invalid,sink.yes+pre.yes,sink.no+pre.no⟩) := by
  cases pre
  simp [quarantine]
  rintro rfl rfl rfl
  simp

/-- LP balances grouped into lock and all other addresses. Under the
ordinary-transfer assumption there is no debit authorized by the lock. -/
inductive History : Nat → Nat → Nat → Nat → Prop
  | start (locked circulating : Nat) : History locked circulating locked circulating
  | issue {l c a b} (prior : History l c a b) (toLock other : Nat) :
      History l c (a+toLock) (b+other)
  | send {l c a b} (prior : History l c a b) (x : Nat) (enough : x ≤ b) :
      History l c (a+x) (b-x)
  | remove {l c a b} (prior : History l c a b) (x : Nat) (enough : x ≤ b) :
      History l c a (b-x)

theorem locked {l c a b : Nat} (run : History l c a b) (initial : 1000 ≤ l) :
    l ≤ a ∧ 1000 ≤ a ∧ a+b ≠ 0 ∧ a+b-b ≥ 1000 := by
  induction run <;> omega

/-- The returned amount always names the second mint, including when both
mints credit the lock. Predeployment balances are absent from this scale. -/
theorem initialMints (yes no : Nat) (same : Bool) (large : 1000 < min yes no) :
    let scale := if yes < no then yes else no
    let returned := scale - 1000
    let first := 1000 + (if same then returned else 0)
    let other := if same then 0 else returned
    returned + 1000 = min yes no ∧ first+other = min yes no ∧
    (same = true → first = scale) ∧
    ∀ a b, History first other a b → 1000 ≤ a ∧ a+b ≠ 0 := by
  dsimp only
  cases same <;> simp only [Bool.false_eq_true,↓reduceIte] <;> split <;>
    refine ⟨by omega,by omega,by intro h; cases h <;> omega,?_⟩ <;>
    intro a b run <;> have keep := locked run (by omega) <;> omega

/-- Normalize Yes/No to long/opposite for the selected direction. The
mint is measured by balance differences and need not equal cash spent. -/
theorem entry (before after : Shares) (longYes : Bool) (swapOut : Nat)
    (invalid : before.invalid < after.invalid)
    (yes : after.yes-before.yes = after.invalid-before.invalid)
    (no : after.no-before.no = after.invalid-before.invalid) :
    let m := after.invalid-before.invalid
    let long := if longYes then after.yes else after.no
    let opposite := if longYes then after.no else after.yes
    after.invalid-m = before.invalid ∧
    long+swapOut-(m+swapOut) = (if longYes then before.yes else before.no) ∧
    opposite-m = (if longYes then before.no else before.yes) := by
  cases longYes <;> simp <;> omega

/-- Successful exit at an unchanged quote. Redemption output is measured
independently of the complete set count. -/
theorem exit (m quote supplied before after minimum : Nat)
    (limit : m+quote ≤ supplied) (positive : 0 < after-before) (floor : minimum ≤ after-before) :
    let refund := supplied-(m+quote)
    supplied-quote-m = refund ∧ supplied-refund = m+quote ∧
    (0 < refund ↔ m+quote < supplied) ∧ before+minimum ≤ after ∧ before < after := by
  dsimp only
  omega

end Trading8310
#print axioms Trading8310.swept
#print axioms Trading8310.locked
#print axioms Trading8310.initialMints
#print axioms Trading8310.entry
#print axioms Trading8310.exit
