import Inv48CloneMemory
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Inv48.CurrentClone
open Inv08 Inv08.MainClone
theorem literal (c : Context) (r : Runtime) (v : Nat) (fit : v<R) : Inv40.Reads c r (.word v) v := by
  intro n enough
  cases n with
  | zero => change 1≤0 at enough; omega
  | succ n => rw [Expr.evalFuel,show normWord v=v from Nat.mod_eq_of_lt fit]
theorem double {c : Context} {r : Runtime} {e : Source.Expr} {v : Nat}
    (x : Inv40.Reads c r e v) (fit : v<R) :
    Inv40.Reads c r (.castOp .uintCleanup 256 (.castOp .uintCleanup 256 e)) v :=
  ReleaseQuote.readClean (ReleaseQuote.readClean x fit) fit
theorem castBits {c : Context} {r : Runtime} {e : Source.Expr} {v : Nat}
    (x : Inv40.Reads c r e v) (bits : Nat) (pos : 0<bits) (width : bits≤256) (fit : v<2^bits) :
    Inv40.Reads c r (.castOp .uintCast bits e) v := by
  have bound : v<R := lt_of_lt_of_le fit (Nat.pow_le_pow_right (by decide) width)
  have casted : uintCast? bits (.word v) = .ok (.word v) := by
    simp [uintCast?,Value.forceAbiLazy,Value.asStorageWord?,pos,width,show Shared.norm v=v from Nat.mod_eq_of_lt bound,
      Nat.mod_eq_of_lt fit,Bind.bind,Except.bind]
  intro n enough
  change e.orderFuel+1≤n at enough
  cases n with
  | zero => omega
  | succ n =>
    rw [Expr.evalFuel,x n (by omega)]
    simp only [bindPure]
    change (do let w ← liftM (uintCast? bits (.word v)); pure (w,r)) = _
    rw [casted]; rfl

theorem andTrue {c : Context} {r : Runtime} {a b : Source.Expr} (A : Inv40.Reads c r a 1) (B : Inv40.Reads c r b 1) :
    Inv40.Reads c r (.binary .boolAnd a b) 1 := by
  intro fuel enough
  change a.orderFuel + b.orderFuel + 1 ≤ fuel at enough
  cases fuel with
  | zero => omega
  | succ n => exact Inv32QuoteGuard.both n c r a b true true (A n (by omega)) (B n (by omega))
theorem yes {c : Context} {r : Runtime} {a b other : Source.Expr} {v : Nat} (A : Inv40.Reads c r a 1) (B : Inv40.Reads c r b v) :
    Inv40.Reads c r (.ternary a b other) v := by
  intro fuel enough
  change a.orderFuel+b.orderFuel+other.orderFuel+1≤fuel at enough
  cases fuel with
  | zero => omega
  | succ n =>
    rw [Expr.evalFuel,A _ (by omega)]
    exact B n (by omega)

theorem readIndexOK (c : Context) (r : Runtime) (code : List Nat) (offset i : Nat) (mem : MemoryCode r code)
    (size : code.length<R) (inside : offset+i<code.length) (off : r.lookupLocal? "#extoffset"=some (.word offset))
    (ix : r.lookupLocal? "#extindex"=some (.word i)) : Inv40.Reads c r indexOK.value 1 := by
  have iw : i<R := lt_trans (by omega : i<code.length) size
  have ow : offset<R := lt_trans (by omega : offset<code.length) size
  have O := ReleaseQuote.readClean (localReads c r _ _ off) ow
  have I := ReleaseQuote.readClean (localReads c r _ _ ix) iw
  have S := ReleaseQuote.readClean (localSize c r code mem) size
  have A := ReleaseQuote.binary O S .lt (by intro h; cases h) (by intro h; cases h)
    (Inv32QuoteExpr.lt _ offset code.length ow size)
  rw [ite_eq_left (by omega : offset<code.length)] at A
  have diff := ReleaseQuote.binary S O .sub (by intro h; cases h) (by intro h; cases h)
    (Inv32QuoteExpr.subWord _ code.length offset size ow (by omega))
  have df : code.length-offset<R := lt_of_le_of_lt (Nat.sub_le _ _) size
  have B := ReleaseQuote.binary I (double diff df) .lt (by intro h; cases h) (by intro h; cases h)
    (Inv32QuoteExpr.lt _ i (code.length-offset) iw df)
  rw [ite_eq_left (by omega : i<code.length-offset)] at B
  exact andTrue A B
theorem readNextWord (c : Context) (r : Runtime) (code : List Nat) (offset i : Nat) (mem : MemoryCode r code)
    (size : code.length<R) (inside : offset+i<code.length) (hi : i<32) (off : r.lookupLocal? "#extoffset"=some (.word offset))
    (ix : r.lookupLocal? "#extindex"=some (.word i)) (w : r.lookupLocal? "#extword"=some (.word (prefixWord code offset i))) :
    Inv40.Reads c r nextWord.value (prefixWord code offset (i+1)) := by
  let v := prefixWord code offset i
  let b := byteAt code offset i
  have finalFit := prefixWordBound code offset (i+1) (by omega)
  change v*256+b<R at finalFit
  have shfit : v*256<R := lt_of_le_of_lt (Nat.le_add_right _ _) finalFit
  have bytesFit := byteBound code offset i
  have read := double (castBits (readByte c r code offset i mem size inside off ix) 8 (by decide) (by decide) bytesFit)
    (lt_trans bytesFit (by decide))
  have selected := yes (other:=Source.Expr.word 0) (readIndexOK _ _ _ _ _ mem size inside off ix) read
  have shift := ReleaseQuote.binary (localReads c r _ _ w) (literal c r 8 (by decide)) .shl
    (by intro h; cases h) (by intro h; cases h) (shiftEight c.checked v shfit)
  exact ReleaseQuote.readClean (ReleaseQuote.binary (castBits shift 256 (by decide) (by decide) shfit) selected .bitOr
    (by intro h; cases h) (by intro h; cases h) (combine c.checked v b shfit bytesFit)) finalFit
end Inv48.CurrentClone

#print axioms Inv48.CurrentClone.literal

#print axioms Inv48.CurrentClone.double

#print axioms Inv48.CurrentClone.castBits

#print axioms Inv48.CurrentClone.andTrue

#print axioms Inv48.CurrentClone.yes

#print axioms Inv48.CurrentClone.readIndexOK

#print axioms Inv48.CurrentClone.readNextWord
