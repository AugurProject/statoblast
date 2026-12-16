import Mathlib.Data.BitVec
import Mathlib.Tactic.Ring

namespace Inv48.KernelBitVec
set_option maxRecDepth 65536
set_option maxHeartbeats 2000000

/-- An odd word and its modular negation share only their low bit. -/
theorem oddLowbit (o : BitVec 256) (odd : o &&& 1 = 1) : o &&& (-o) = 1 := by
  have oddNat : o.toNat % 2 = 1 := by
    have h := congrArg BitVec.toNat odd
    simpa [Nat.and_one_is_mod] using h
  have nz : 0 < o.toNat := by omega
  have negNat : (-o).toNat = 2 ^ 256 - 1 - (o.toNat - 1) := by
    rw [BitVec.toNat_neg]
    have := o.isLt
    rw [Nat.mod_eq_of_lt (by omega)]
    omega
  apply BitVec.eq_of_getLsbD_eq
  intro i hi
  simp only [BitVec.getLsbD, BitVec.toNat_and, Nat.testBit_and, negNat]
  rw [Nat.sub_sub, Nat.add_comm 1]
  rw [Nat.testBit_two_pow_sub_succ (by have := o.isLt; omega)]
  cases i with
  | zero => simp [Nat.testBit_zero, oddNat]; omega
  | succ i =>
    have halves : (o.toNat - 1) / 2 = o.toNat / 2 := by omega
    simp only [Nat.testBit_add_one, halves]
    simp
    intro h _
    exact h
#print axioms oddLowbit

/-- A positive word has a bit absent from its predecessor. -/
theorem lowbitPositive (d : BitVec 256) (positive : 0 < d.toNat) : 0 < (d &&& -d).toNat := by
  have negNat : (-d).toNat = 2 ^ 256 - ((d.toNat - 1) + 1) := by
    rw [BitVec.toNat_neg]
    have := d.isLt
    rw [Nat.mod_eq_of_lt (by omega)]
    omega
  by_contra failure
  have zero : (d &&& -d).toNat = 0 := by omega
  have smaller : d.toNat ≤ d.toNat - 1 := by
    apply Nat.le_of_testBit
    intro i bit
    have bound : i < 256 := by
      by_contra h
      have := Nat.testBit_lt_two_pow (x := d.toNat) (i := i) (lt_of_lt_of_le d.isLt (Nat.pow_le_pow_right (by decide) (by omega)))
      simp_all
    have z := congrArg (fun n : Nat => n.testBit i) zero
    simp only [BitVec.toNat_and, Nat.testBit_and, negNat] at z
    rw [Nat.testBit_two_pow_sub_succ (by have := d.isLt; omega)] at z
    simpa [bit, bound] using z
  omega
#print axioms lowbitPositive

theorem narrowNeg (x : BitVec 256) : (-x).setWidth 4 = -(x.setWidth 4) := by
  apply eq_neg_of_add_eq_zero_left
  rw [← BitVec.setWidth_add _ _ (by decide)]
  simp

theorem narrowSub (x y : BitVec 256) : (x - y).setWidth 4 = x.setWidth 4 - y.setWidth 4 := by
  rw [sub_eq_add_neg, BitVec.setWidth_add _ _ (by decide : 4 ≤ 256), narrowNeg, sub_eq_add_neg]

/-- The Newton seed error is divisible by sixteen: authenticate the four low
bits by kernel reduction, then reconstruct the full word with a shift. -/
theorem initialKernel (d : BitVec 256) (odd : d &&& 1 = 1) :
    ∃ k : BitVec 256, 1 - d * ((3 * d) ^^^ 2) = 16 * k := by
  let e := 1 - d * ((3 * d) ^^^ 2)
  have finite : ∀ a : BitVec 4, a &&& 1 = 1 → 1 - a * ((3 * a) ^^^ 2) = 0 := by decide
  have odd4 : d.setWidth 4 &&& 1 = 1 := by
    have h := congrArg (BitVec.setWidth 4) odd
    simpa using h
  have small : e.setWidth 4 = 0 := by
    dsimp [e]
    rw [narrowSub, BitVec.setWidth_mul (i := 4) (w := 256) _ _ (by decide)]
    simp only [BitVec.setWidth_xor, BitVec.setWidth_mul (i := 4) (w := 256) _ _ (by decide)]
    exact finite _ odd4
  have modulo : e.toNat % 16 = 0 := by
    have h := congrArg BitVec.toNat small
    simpa using h
  refine ⟨e >>> 4, ?_⟩
  change e = 16 * (e >>> 4)
  apply BitVec.eq_of_toNat_eq
  simp only [BitVec.toNat_mul, BitVec.toNat_ushiftRight, Nat.shiftRight_eq_div_pow]
  change e.toNat = (16 * (e.toNat / 16)) % 2 ^ 256
  have multiple : 16 * (e.toNat / 16) = e.toNat := by omega
  rw [multiple, Nat.mod_eq_of_lt e.isLt]
#print axioms initialKernel

end Inv48.KernelBitVec
