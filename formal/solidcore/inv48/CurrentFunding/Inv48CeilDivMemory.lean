import Inv48MemoryExecution
import Inv48MinimaCeilEval
import Inv03Expressions
import Inv32Midpoint
open SolidCore.Solidity.Source EvmCompiler.Simulation
open Inv32Division Inv32Actions Inv32Scalar Inv32QuoteExpr Inv32FloorStart Inv32FloorFastPath
open Inv03.Bodies Inv32Shapes Inv48.MinimaCeil
namespace Inv48.CurrentCeilDiv
set_option maxRecDepth 65536
set_option maxHeartbeats 5000000

def ceilKey := "__internal___library_Math_ceilDiv(uint256,uint256)#[SolidCore.Solidity.Ty.uint 256, SolidCore.Solidity.Ty.uint 256]"
def double (x : Pattern Expr) := clean (clean x)
def pred := double (Expr_binary BinaryOp_sub (wvar "a") (num 1))
def div := double (Expr_binary BinaryOp_div pred (wvar "b"))
def factor := double (Expr_binary BinaryOp_add div (num 1))
def panic := block [block [decl "_ic_arg_0" (Option_some (Expr_ternary (num 1) (num 18) (num 18))),
  Stmt_captureReturn (seq []) (Stmt_internalCall (seq []) (lit Inv32Bodies.Panic.key) (seq [varP "_ic_arg_0"]))]]
def convert := block [Stmt_varDecl Ty_bool (lit "_ic_arg_0") (Option_some (Expr_binary BinaryOp_gt (wvar "a") (num 0))),
  decl Inv32CeilFlags.toU Option_none,Stmt_captureReturn (seq [lit Inv32CeilFlags.toU]) (Stmt_internalCall
    (seq [lit Inv32CeilFlags.toU]) (lit Inv32Bodies.ToUint.key) (seq [varP "_ic_arg_0"])),assign tmp (varP Inv32CeilFlags.toU)]
def ceilShape := block [param "a",param "b",Stmt_skip,block [
  Stmt_ifElse (Expr_binary BinaryOp_eq (wvar "b") (num 0)) panic Stmt_skip,
  Stmt_unchecked (block [decl "_sol_hoist_1" (Option_some factor),decl tmp Option_none,convert,
    ret (double (Expr_binary BinaryOp_mul copied (wvar "_sol_hoist_1")))])]]

def frame (x : Nat) : Frame := [("a",.word x),("b",.word 100),("_ret0",.word 0)]
def mul := Inv32NewtonBody.twice (Inv32Product.mulF (castCopy "_sol_hoist_0") (w "_sol_hoist_1"))

theorem productValue (x : Nat) (small : x<R) (env : Env)
    (A : env "_sol_hoist_0" = some (boolWord (decide (0<x))))
    (B : env "_sol_hoist_1" = some (predWord x/100+1)) :
    mul.run false env = some (Inv03.ceilQuot x 100) := by
  let a := boolWord (decide (0<x))
  let b := predWord x/100+1
  have ha : a<R := by dsimp [a]; cases decide (0<x) <;> decide
  have hb : b<R := (scaledFactor x small).1
  have one : a = if x=0 then 0 else 1 := by cases x <;> simp [a,boolWord]
  have value : a*b = Inv03.ceilQuot x 100 := one ▸ (scaledFactor x small).2
  have fits : a*b<R := by rw [one]; split <;> simp only [Nat.zero_mul,Nat.one_mul] <;> first | exact hb | decide
  have m := Inv32Execution.mul (bv a) (bv b)
  simp only [BitVec.toNat_mul,BitVec.toNat_ofNat,Nat.mod_eq_of_lt ha,Nat.mod_eq_of_lt hb,Nat.mod_eq_of_lt fits] at m
  have op : BinaryOp.apply false .mul (.word a) (.word b) = .ok (.word (a*b)) := by
    simp [BinaryOp.apply,Value.forceAbiLazy,BinaryOp.preservesFixedBytesWidth,m,Bind.bind,Except.bind]
  rw [←value]
  apply Inv32ProductValues.cleanup _ _ _ _ fits; apply Inv32ProductValues.cleanup _ _ _ _ fits
  have X := castValue false env "_sol_hoist_0" a ha A
  have Y := Inv32ProductValues.cleanup (localWord "_sol_hoist_1") false env b hb B
  simp [Inv32Product.mulF,binary,w,X,Y,op,projectWord]

theorem run (table : FunctionTable) (uintLinked : Inv32Library.LinkAt table Inv32Bodies.ToUint.key [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body) (n : Nat) (c : Context) (r : Runtime) (x : Nat) (small : x<R) :
    let src := r.withFrame (frame x)
    Stmt.eval (n+13) table c src ceilShape.value =
      pure (.returned src [.word (Inv03.ceilQuot x 100)]) := by
  let t := table
  let src := r.withFrame (frame x)
  let outer := src.pushScope
  let inner := outer.pushScope
  let pre := inner.pushScope
  let ctx := {c with checked := false}
  let bit := decide (0<x)
  let f := predWord x/100+1
  let first := pre.declareLocal "_sol_hoist_1" (.word f)
  let last := Inv32OneArg.store first "_sol_hoist_0" (boolWord bit)
  have dec := Inv32Hoist.declEval (n+8) t ctx pre "_sol_hoist_1" .uint256 add.core f
    (evalFormula add ctx pre f (by decide) (addValue _ small _ rfl rfl)) (by rw [Ty.coerceValue?])
  have conv : Stmt.eval (n+9) t ctx (Inv32OneArg.store first "_sol_hoist_0" 0) convert.value =
      pure (.normal last) := by
    apply Inv32OneArg.execute (n+6) t ctx first "_sol_hoist_0" Inv32CeilFlags.toU Inv32Bodies.ToUint.key
      .bool .uint256 (positive "a").core (boolWord bit) (boolWord bit) (by decide) (by decide)
    · exact Inv32Hoist.boolCoerce _
    · rw [Ty.defaultValue]
    · exact evalFormula (positive "a") _ _ _ (by decide) (positiveValue _ _ _ _ small rfl)
    · exact Inv32FlagCalls.toUintAt t uintLinked n ctx _ _ _ bit rfl
  have ret := Inv32CompareValues.retOne (n+8) t ctx last mul.core (Inv03.ceilQuot x 100)
    (evalFormula mul ctx last _ (by decide) (productValue _ small _ rfl rfl))
  let ss : List Stmt := [.varDecl .uint256 "_sol_hoist_1" (some add.core),.varDecl .uint256 "_sol_hoist_0" none,
    convert.value,.returnValues [mul.core]]
  have uncheckedBlock : Stmt.eval (n+11) t c inner (.unchecked (.block ss)) =
      pure (.returned inner [.word (Inv03.ceilQuot x 100)]) := by
    rw [Stmt.eval]
    apply blockReturned _ _ _ _ last
    exact (seqStep _ _ _ _ _ _ _ dec).trans ((seqStep _ _ _ _ _ _ _ (zero (n+8) t ctx first "_sol_hoist_0")).trans
      ((seqStep _ _ _ _ _ _ _ conv).trans (stop _ _ _ _ _ _ [] _ ret)))
  let cond := (Inv32WideGuards.zeroTest "b").core
  have guard := Inv32Blocks.branch (n+10) t c inner cond panic.value .skip false
    (evalFormula (Inv32WideGuards.zeroTest "b") c inner 0 (by decide)
      (Inv32WideGuards.zeroValue c.checked (locals inner) "b" 100 (by decide) rfl))
  have sk : Stmt.eval (n+10) t c inner .skip = pure (.normal inner) := by rw [Stmt.eval]
  have main := blockReturned (n+11) t c outer inner _ _ ((seqStep _ _ _ _ _ _ _ (guard.trans sk)).trans
    (stop _ _ _ _ _ _ [] _ uncheckedBlock))
  have a := cleanParamExec (n+11) t c outer "a" x small rfl (by dsimp [outer,src,frame]; write_param)
  have b := cleanParamExec (n+11) t c outer "b" 100 (by decide) rfl (by dsimp [outer,src,frame]; write_param)
  have skip : Stmt.eval (n+12) t c outer .skip = pure (.normal outer) := by rw [Stmt.eval]
  apply blockReturned _ _ _ _ outer
  exact (seqStep _ _ _ _ _ _ _ a).trans ((seqStep _ _ _ _ _ _ _ b).trans ((seqStep _ _ _ _ _ _ _ skip).trans
    (stop _ _ _ _ _ _ [] _ main)))

theorem call (table : FunctionTable) (ceilLinked : Inv32Library.LinkAt table ceilKey [.word "a",.word "b"] [.word "_ret0"] ceilShape.value) (uintLinked : Inv32Library.LinkAt table Inv32Bodies.ToUint.key [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body) (n : Nat) (c : Context) (r : Runtime) (x : Nat) (small : x<R) (s1 s2 ret : String)
    (X : r.lookupLocal? s1 = some (.word x)) (S : r.lookupLocal? s2 = some (.word 100)) :
    Stmt.eval (n+14) table c r (.internalCall [ret] ceilKey [.var s1,.var s2]) =
      internalCallAssign r [ret] [.word (Inv03.ceilQuot x 100)] := by
  obtain ⟨fn,found,ps,rs,bd⟩ := ceilLinked
  let empty := {r with locals := []}
  let src := empty.withFrame (frame x)
  have enter : internalCallEnter? fn [.word x,.word 100] r = some (src,r.locals) := by
    unfold internalCallEnter? InternalFunction.initialFrame? InternalFunction.returnDefaultBindings
    rw [ps,rs]
    simp [Inv32Library.decl,BindingDecl.bindArgsRef?,BindingDecl.bindArgRef?,BindingDecl.bindArg?,
      BindingDecl.defaultBinding,Ty.coerceValue?,Ty.defaultValue,frame,src,empty,Runtime.withFrame]
  have ev := run table uintLinked n {c with checked := true} empty x small
  rw [←bd] at ev
  rw [Inv32Internal.call _ _ _ _ _ _ _ _ _ _ _ _ _ (Inv32ProductCall.args _ _ _ _ _ _ X S) found enter ev]
  have out : coerceReturnBindingsRef fn.returns src [.word (Inv03.ceilQuot x 100)] =
      .ok [.word (Inv03.ceilQuot x 100)] := by
    rw [rs]; simp [coerceReturnBindingsRef,coerceReturnBindingsRef.coerce,Inv32Library.decl,
      Runtime.derefMemoryValueDeep,Runtime.derefMemoryValueWithFuel,Ty.coerceValue?,Bind.bind,Except.bind]
  dsimp only [src] at out
  simp only [internalCallFinish,List.isEmpty_cons,Bool.false_eq_true,ite_false,out]
  rfl

/-- The quote's exposure divisor is 100. Whole generated-body execution,
including the nested SafeCast call and unchecked zero-numerator path, yields
an actual scalar return assignment and preserves the caller's quote cell. -/
theorem call_memory (n table context runtime target old x trace after)
    (ceilLinked : Inv32Library.LinkAt table ceilKey [.word "a",.word "b"] [.word "_ret0"] ceilShape.value)
    (uintLinked : Inv32Library.LinkAt table Inv32Bodies.ToUint.key [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (small : x < R)
    (X : runtime.lookupLocal? "_ic_arg_0" = some (.word x))
    (D : runtime.lookupLocal? "_ic_arg_1" = some (.word 100))
    (destination : runtime.lookupLocal? target = some (.word old))
    (executed : Interaction.Executes (Stmt.eval (n+14) table context runtime
      (.internalCall [target] ceilKey [.var "_ic_arg_0",.var "_ic_arg_1"]))
      trace (.ok (.normal after))) :
    trace = [] ∧ after.memory = runtime.memory ∧
      ∀ other, other ≠ target → after.lookupLocal? other = runtime.lookupLocal? other := by
  rw [call table ceilLinked uintLinked n context runtime x small
    "_ic_arg_0" "_ic_arg_1" target X D] at executed
  obtain ⟨empty,assigned⟩ := Inv48.MainExecution.assign_normal_writeback _ _ _ _ _ rfl executed
  exact ⟨empty,Inv48.MainExecution.single_word_return_frame _ _ _ _ _ destination assigned⟩

def linkedBody (table : FunctionTable) : Bool :=
  (Inv32Library.metadataAt table ceilKey == some ([.word "a",.word "b"],[.word "_ret0"])) &&
    ceilShape.test ((table.lookup? ceilKey).map InternalFunction.body |>.getD .skip)

theorem linked_body_sound (table : FunctionTable) (valid : linkedBody table = true) :
    Inv32Library.LinkAt table ceilKey [.word "a",.word "b"] [.word "_ret0"] ceilShape.value := by
  simp only [linkedBody,Bool.and_eq_true,beq_iff_eq] at valid
  exact Inv48.MainExecution.checked_body _ _ _ _ _ valid.1 valid.2

/-- The REP guard interpretation is preserved through the executed ceilDiv
call, rather than supplied as a fresh post-call comparison observation. -/
theorem call_rep_guard (n table context runtime target old x trace after id a rep c d)
    (ceilLinked : Inv32Library.LinkAt table ceilKey [.word "a",.word "b"] [.word "_ret0"] ceilShape.value)
    (uintLinked : Inv32Library.LinkAt table Inv32Bodies.ToUint.key [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (small : x < R)
    (X : runtime.lookupLocal? "_ic_arg_0" = some (.word x))
    (D : runtime.lookupLocal? "_ic_arg_1" = some (.word 100))
    (destination : runtime.lookupLocal? target = some (.word old))
    (different : "quote" ≠ target)
    (binding : runtime.lookupLocal? "quote" = some (.memoryRef id))
    (cell : runtime.loadMemory? id = some (Inv48.MainExecution.quoteTuple a rep c d))
    (repFit : rep < R)
    (executed : Interaction.Executes (Stmt.eval (n+14) table context runtime
      (.internalCall [target] ceilKey [.var "_ic_arg_0",.var "_ic_arg_1"]))
      trace (.ok (.normal after))) :
    Inv48.MainExecution.AuthenticatesBound context after
      Inv48.MainExecution.pinnedRepCond rep (2^128-1) := by
  obtain ⟨_,memory,locals⟩ := call_memory _ _ _ _ _ _ _ _ _ ceilLinked uintLinked
    small X D destination executed
  apply Inv48.MainExecution.rep_guard_from_cell context after id a rep c d
    ((locals "quote" different).trans binding) _ repFit
  unfold Runtime.loadMemory? at cell ⊢
  rwa [memory]

#eval match SolidCore.Solidity.TypeCheck.CheckedInput.contract
    SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => "FAIL ceilDiv translation"
  | .ok model => if linkedBody model.core.table then "CURRENT_CEILDIV_BODY_PASS"
      else "FAIL ceilDiv body"

#print axioms linked_body_sound
#print axioms call_rep_guard
#print axioms productValue
#print axioms run
#print axioms call
#print axioms call_memory
end Inv48.CurrentCeilDiv
