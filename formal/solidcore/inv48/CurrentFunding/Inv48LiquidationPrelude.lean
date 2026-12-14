import Inv48ReportMinimum
import Inv32FloorHoist
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division Inv32Shapes
namespace Inv48.CurrentLiquidation
set_option maxRecDepth 262144
set_option maxHeartbeats 20000000
abbrev quotient (p u : Nat) := p*10000000/(10000000+u)
theorem quotientFits (p u : Nat) (hp : p<R) : quotient p u < R := by
  apply lt_of_le_of_lt _ hp
  apply (Nat.div_le_iff_le_mul (by omega : 0<10000000+u)).mpr
  calc
    p*10000000 ≤ p*(10000000+u) := Nat.mul_le_mul_left p (by omega)
    _ ≤ p*(10000000+u)+(10000000+u)-1 := by omega

def uncertaintyCondition : Expr := .binary .lt (.castOp .uintCleanup 256 (.var "uncertainty"))
  (.ternary (.word 1) (.word 10000000) (.word 10000000))
def uncertaintyRequire : Stmt := .requireStmt uncertaintyCondition (some "Invalid oracle uncertainty")

theorem ltValue (checked : Bool) (a b : Nat) (ha : a<R) (hb : b<R) :
    BinaryOp.apply checked .lt (.word a) (.word b) = .ok (.word (if a<b then 1 else 0)) := by
  have val (v : Nat) (h : v<R) : (SolidCore.Solidity.Shared.toEvmWord v).val.val = v := by
    change (v%R)%R = v
    simp [Nat.mod_eq_of_lt h]
  have truth : (SolidCore.Solidity.Shared.toEvmWord a < SolidCore.Solidity.Shared.toEvmWord b) ↔ a<b := by
    change (SolidCore.Solidity.Shared.toEvmWord a).val.val < (SolidCore.Solidity.Shared.toEvmWord b).val.val ↔ _
    rw [val a ha,val b hb]
  simp [BinaryOp.apply,BinaryOp.applyWord,Value.forceAbiLazy,BinaryOp.preservesFixedBytesWidth,
    SolidCore.Solidity.Shared.ltWord,SolidCore.Solidity.Shared.liftEvmBinary,
    EvmYul.UInt256.lt,truth,Bind.bind,Except.bind]
  split <;> rename_i cmp
  · simp_all []; rfl
  · simp_all [show ¬ a<b by omega]; rfl

theorem uncertaintyEval (c : Context) (r : Runtime) (u : Nat) (hu : u<R)
    (read : r.lookupLocal? "uncertainty" = some (.word u)) :
    Expr.eval c r uncertaintyCondition = pure (.word (if u<10000000 then 1 else 0),r) := by
  change Expr.evalFuel 5 c r uncertaintyCondition = _
  apply Inv32Eval.binary 4 c r .lt (by intro h; cases h) (by intro h; cases h)
  · exact Inv32Guards.clean 3 c r _ u hu (Inv32Guards.readWord 2 c r _ u read)
  · rfl
  · exact ltValue _ _ _ hu (by decide)

def body : Stmt :=
  SolidCore.Solidity.Source.Stmt.block
    [SolidCore.Solidity.Source.Stmt.assign
       (SolidCore.Solidity.Source.LValue.var "price")
       (SolidCore.Solidity.Source.Expr.castOp
         (SolidCore.Solidity.Source.CastKind.uintCleanup)
         256
         (SolidCore.Solidity.Source.Expr.var "price")),
     SolidCore.Solidity.Source.Stmt.assign
       (SolidCore.Solidity.Source.LValue.var "uncertainty")
       (SolidCore.Solidity.Source.Expr.castOp
         (SolidCore.Solidity.Source.CastKind.uintCleanup)
         256
         (SolidCore.Solidity.Source.Expr.var "uncertainty")),
     SolidCore.Solidity.Source.Stmt.skip,
     SolidCore.Solidity.Source.Stmt.block
       [SolidCore.Solidity.Source.Stmt.requireStmt
          (SolidCore.Solidity.Source.Expr.binary
            (SolidCore.Solidity.Source.BinaryOp.lt)
            (SolidCore.Solidity.Source.Expr.castOp
              (SolidCore.Solidity.Source.CastKind.uintCleanup)
              256
              (SolidCore.Solidity.Source.Expr.var "uncertainty"))
            (SolidCore.Solidity.Source.Expr.ternary
              (SolidCore.Solidity.Source.Expr.word 1)
              (SolidCore.Solidity.Source.Expr.word 10000000)
              (SolidCore.Solidity.Source.Expr.word 10000000)))
          (some "Invalid oracle uncertainty"),
        SolidCore.Solidity.Source.Stmt.varDecl (SolidCore.Solidity.Source.Ty.uint256) "_sol_hoist_0" none,
        SolidCore.Solidity.Source.Stmt.block
          [SolidCore.Solidity.Source.Stmt.varDecl
             (SolidCore.Solidity.Source.Ty.uint256)
             "_ic_arg_0"
             (some (SolidCore.Solidity.Source.Expr.castOp
                (SolidCore.Solidity.Source.CastKind.uintCleanup)
                256
                (SolidCore.Solidity.Source.Expr.var "price"))),
           SolidCore.Solidity.Source.Stmt.varDecl
             (SolidCore.Solidity.Source.Ty.uint256)
             "_ic_arg_1"
             (some (SolidCore.Solidity.Source.Expr.ternary
                (SolidCore.Solidity.Source.Expr.word 1)
                (SolidCore.Solidity.Source.Expr.word 10000000)
                (SolidCore.Solidity.Source.Expr.word 10000000))),
           SolidCore.Solidity.Source.Stmt.varDecl
             (SolidCore.Solidity.Source.Ty.uint256)
             "_ic_arg_2"
             (some (SolidCore.Solidity.Source.Expr.castOp
                (SolidCore.Solidity.Source.CastKind.uintCleanup)
                256
                (SolidCore.Solidity.Source.Expr.castOp
                  (SolidCore.Solidity.Source.CastKind.uintCleanup)
                  256
                  (SolidCore.Solidity.Source.Expr.binary
                    (SolidCore.Solidity.Source.BinaryOp.add)
                    (SolidCore.Solidity.Source.Expr.ternary
                      (SolidCore.Solidity.Source.Expr.word 1)
                      (SolidCore.Solidity.Source.Expr.word 10000000)
                      (SolidCore.Solidity.Source.Expr.word 10000000))
                    (SolidCore.Solidity.Source.Expr.castOp
                      (SolidCore.Solidity.Source.CastKind.uintCleanup)
                      256
                      (SolidCore.Solidity.Source.Expr.var "uncertainty")))))),
           SolidCore.Solidity.Source.Stmt.varDecl
             (SolidCore.Solidity.Source.Ty.uint256)
             "_ret___library_Math_mulDiv_0"
             none,
           SolidCore.Solidity.Source.Stmt.captureReturn
             ["_ret___library_Math_mulDiv_0"]
             (SolidCore.Solidity.Source.Stmt.internalCall
               ["_ret___library_Math_mulDiv_0"]
               "__internal___library_Math_mulDiv(uint256,uint256,uint256)#[SolidCore.Solidity.Ty.uint 256, SolidCore.Solidity.Ty.uint 256, SolidCore.Solidity.Ty.uint 256]"
               [SolidCore.Solidity.Source.Expr.var "_ic_arg_0",
                SolidCore.Solidity.Source.Expr.var "_ic_arg_1",
                SolidCore.Solidity.Source.Expr.var "_ic_arg_2"]),
           SolidCore.Solidity.Source.Stmt.assign
             (SolidCore.Solidity.Source.LValue.var "_sol_hoist_0")
             (SolidCore.Solidity.Source.Expr.var "_ret___library_Math_mulDiv_0")],
        SolidCore.Solidity.Source.Stmt.returnValues
          [SolidCore.Solidity.Source.Expr.castOp
             (SolidCore.Solidity.Source.CastKind.uintCleanup)
             256
             (SolidCore.Solidity.Source.Expr.castOp
               (SolidCore.Solidity.Source.CastKind.uintCast)
               256
               (SolidCore.Solidity.Source.Expr.var "_sol_hoist_0"))]]]

abbrev q := quotient
abbrev clean := Inv32FloorFastPath.cleanParam
abbrev requireU := uncertaintyRequire
def outer : List Stmt := match body with
  | .block ss => ss
  | _ => []
def inner : List Stmt := match (outer : List Stmt)[3]? with
  | some (Stmt.block ss) => ss
  | _ => []
def hoist : List Stmt := match (inner : List Stmt)[2]? with
  | some (Stmt.block ss) => ss
  | _ => []
def setup := hoist.take 4
def nested := ((hoist : List Stmt)[4]?).getD .skip
def copy := ((hoist : List Stmt)[5]?).getD .skip
def ret := ((inner : List Stmt)[3]?).getD .skip
theorem bodyShape : body =
    .block [clean "price",clean "uncertainty",.skip,
      .block [requireU,.varDecl .uint256 "_sol_hoist_0" none,
        .block (setup ++ [nested,copy]),ret]] := rfl
def entry (r : Runtime) (p u : Nat) (tail : Frame) : Runtime :=
  r.withFrame ([("price",.word p),("uncertainty",.word u)] ++ tail)

macro "locals_simp" : tactic => `(tactic|
  simp [entry,Runtime.withFrame,Runtime.pushScope,Runtime.popScope,Runtime.declareLocal,
    Runtime.lookupLocal?,Runtime.assignLocal?,LocalEnv.lookup?,LocalEnv.assign?,
    LocalEnv.declare,Frame.lookup?,Frame.assign?,Value.coerceLike?])

open Inv03.Bodies in
def bodyPattern := block [param "price",param "uncertainty",Stmt_skip,block [
  Stmt_requireStmt (Expr_binary BinaryOp_lt (wvar "uncertainty")
    (Expr_ternary (num 1) (num 10000000) (num 10000000))) (Option_some (lit "Invalid oracle uncertainty")),
  decl "_sol_hoist_0" Option_none,
  Inv03.Bodies.hoist Inv32Bodies.Floor.key Inv32FloorHoist.ret [
    ("_ic_arg_0",wvar "price"),
    ("_ic_arg_1",Expr_ternary (num 1) (num 10000000) (num 10000000)),
    ("_ic_arg_2",Inv03.Bodies.clean (Inv03.Bodies.clean (Expr_binary BinaryOp_add
      (Expr_ternary (num 1) (num 10000000) (num 10000000)) (wvar "uncertainty"))))],
  Inv03.Bodies.ret copied]]

def key := "__internal___library_OraclePriceMath_liquidationPrice(uint256,uint256)#[SolidCore.Solidity.Ty.uint 256, SolidCore.Solidity.Ty.uint 256]"
def bodyCheck (fn : InternalFunction) : Bool :=
  match fn.params,fn.returns with
  | [⟨"price",.uint256,false⟩,⟨"uncertainty",.uint256,false⟩],[⟨"_ret0",.uint256,false⟩] => bodyPattern.test fn.body
  | _,_ => false

theorem body_sound (fn : InternalFunction) (valid : bodyCheck fn=true) :
    fn.params=[⟨"price",.uint256,false⟩,⟨"uncertainty",.uint256,false⟩] ∧
      fn.returns=[⟨"_ret0",.uint256,false⟩] ∧ fn.body=body := by
  unfold bodyCheck at valid
  split at valid
  · exact ⟨by assumption,by assumption,bodyPattern.sound _ valid⟩
  · contradiction

section Execution
variable (t : FunctionTable)
theorem prologue (n : Nat) (c : Context) (r : Runtime) (p u : Nat) (tail : Frame)
    (hp : p<R) (hu : u<R) :
    Stmt.evalList (n+1) t c (entry r p u tail).pushScope
      [clean "price",clean "uncertainty",.skip] =
      pure (.normal (entry r p u tail).pushScope) := by
  have P := Inv32FloorFastPath.cleanParamExec n t c (entry r p u tail).pushScope
    "price" p hp (by locals_simp) (by locals_simp)
  have U := Inv32FloorFastPath.cleanParamExec n t c (entry r p u tail).pushScope
    "uncertainty" u hu (by locals_simp) (by locals_simp)
  have S : Stmt.eval (n+1) t c (entry r p u tail).pushScope .skip =
      pure (.normal (entry r p u tail).pushScope) := by rw [Stmt.eval]
  rw [Inv32FloorStart.seqStep _ _ _ _ _ _ _ P,
    Inv32FloorStart.seqStep _ _ _ _ _ _ _ U,
    Inv32FloorStart.seqStep _ _ _ _ _ _ _ S,Stmt.evalList]

theorem denominatorFits (u : Nat) (hu : u<10000000) : 10000000+u<R := by
  have big : 20000000<R := by decide
  omega

theorem addChecked (a b : Nat) (ha : a<R) (hb : b<R) (hs : a+b<R) :
    BinaryOp.apply true .add (.word a) (.word b) = .ok (.word (a+b)) := by
  have V : BinaryOp.applyWord true .add a b = .ok (a+b) := by
    have h := Inv32Rounding.addition a b ha hb
    rw [ite_eq_left hs] at h
    cases z : BinaryOp.applyWord true .add a b <;> simp_all [Except.toOption]
  simp [BinaryOp.apply,Value.forceAbiLazy,BinaryOp.preservesFixedBytesWidth,V,Bind.bind,Except.bind]

theorem denominatorEval (c : Context) (r : Runtime) (u : Nat) (hu : u<10000000)
    (U : r.lookupLocal? "uncertainty" = some (.word u)) (checked : c.checked=true) :
    Expr.eval c r (.castOp .uintCleanup 256 (.castOp .uintCleanup 256
      (.binary .add (.ternary (.word 1) (.word 10000000) (.word 10000000))
        (.castOp .uintCleanup 256 (.var "uncertainty"))))) =
      pure (.word (10000000+u),r) := by
  have bound := denominatorFits u hu
  have ub : u<R := by omega
  unfold Expr.eval
  apply Inv32Guards.clean _ _ _ _ _ bound
  apply Inv32Guards.clean _ _ _ _ _ bound
  apply Inv32Eval.binary _ _ _ .add (by intro h; cases h) (by intro h; cases h)
  · rfl
  · exact Inv32Guards.clean _ _ _ _ _ ub (Inv32Guards.readWord _ _ _ _ _ U)
  · rw [checked]; exact addChecked _ _ (by decide) ub bound

private theorem pb {α β : Type} (v : α) (k : α → SolI β) : pure v >>= k = k v := rfl
theorem hoistEval (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t) (n : Nat) (c : Context) (r : Runtime) (p u : Nat) (tail : Frame)
    (hp : p<R) (hu : u<10000000) (checked : c.checked=true) :
    Stmt.eval (n+15) t c
      ((entry r p u tail).pushScope.pushScope.declareLocal "_sol_hoist_0" (.word 0))
      (.block (setup ++ [nested,copy])) =
    pure (.normal ((entry r p u tail).pushScope.pushScope.declareLocal "_sol_hoist_0" (.word (q p u)))) := by
  apply Inv32FloorHoist.successAt t product floor
    n c (entry r p u tail).pushScope.pushScope "_sol_hoist_0" _ _ _
    p 10000000 (10000000+u) hp (by decide) (denominatorFits u hu) (by omega)
    (quotientFits p u hp) _ (by decide) (by decide) (by decide) (by decide)
  refine ⟨?_,?_,?_⟩
  · exact Inv32Guards.clean _ _ _ _ _ hp (Inv32Guards.readWord _ _ _ _ _ (by
      simp [Inv32FloorHoist.start,Inv32OneArg.store]; locals_simp))
  · rfl
  · apply denominatorEval _ _ u hu _ checked
    simp [Inv32FloorHoist.a1,Inv32FloorHoist.a0,Inv32FloorHoist.st2,Inv32FloorHoist.st1,Inv32FloorHoist.start,Inv32OneArg.store]
    locals_simp

theorem returnEval (n : Nat) (c : Context) (r : Runtime) (v : Nat) (hv : v<R)
    (V : r.lookupLocal? "_sol_hoist_0" = some (.word v)) :
    Stmt.eval (n+1) t c r ret = pure (.returned r [.word v]) := by
  have cast : uintCast? 256 (.word v) = .ok (.word v) := by
    simp [uintCast?,Value.forceAbiLazy,Value.asStorageWord?,SolidCore.Solidity.Shared.norm,
      show 2^256=R from rfl,Bind.bind,Except.bind]
    change v % R % R = v
    simp [Nat.mod_eq_of_lt hv]
  have ex : Expr.eval c r (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0"))) =
      pure (.word v,r) := by
    change Expr.evalFuel 4 c r _ = _
    apply Inv32Guards.clean _ _ _ _ _ hv
    rw [Expr.evalFuel,Inv32Guards.readWord _ _ _ _ _ V]
    simp only [pb,cast]
    rfl
  have vals : Expr.evalReturnList c r [.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0"))] =
      pure ([.word v],r) := by
    change Expr.evalReturnListFuel 6 c r [_] = _
    simp only [Expr.evalReturnListFuel,Expr.evalReturnValue,ex,pb]
  change Stmt.eval (n+1) t c r (.returnValues [_]) = _
  rw [Stmt.eval]
  dsimp only
  rw [vals]
  rfl

/-- Complete actual library body, including hoist copy, cast, return collection,
and both scope exits. Its entire runtime is unchanged. -/
theorem bodyEval (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t) (n : Nat) (c : Context) (r : Runtime) (p u : Nat) (tail : Frame)
    (hp : p<R) (hu : u<10000000) (checked : c.checked=true) :
    Stmt.eval (n+17) t c (entry r p u tail) body =
      pure (.returned (entry r p u tail) [.word (q p u)]) := by
  have ub : u<R := by have := denominatorFits u hu; omega
  let outside := (entry r p u tail).pushScope
  let middle := outside.pushScope
  let finished := middle.declareLocal "_sol_hoist_0" (.word (q p u))
  have guard : Stmt.eval (n+15) t c middle requireU = pure (.normal middle) := by
    change Stmt.eval (n+15) t c middle (.requireStmt uncertaintyCondition (some "Invalid oracle uncertainty")) = _
    rw [Stmt.eval]
    dsimp only
    rw [uncertaintyEval c middle u ub (by dsimp [middle,outside]; locals_simp),ite_eq_left hu]
    rfl
  have decl := Inv32FloorStart.zero (n+14) t c middle "_sol_hoist_0"
  have hoisted := hoistEval t product floor n c r p u tail hp hu checked
  have returned := returnEval t (n+14) c finished (q p u)
    (quotientFits p u hp) (by dsimp [finished,middle,outside]; locals_simp)
  have list : Stmt.evalList (n+15) t c middle
      [requireU,.varDecl .uint256 "_sol_hoist_0" none,.block (setup ++ [nested,copy]),ret] =
      pure (.returned finished [.word (q p u)]) := by
    rw [Inv32FloorStart.seqStep _ _ _ _ _ _ _ guard,
      Inv32FloorStart.seqStep _ _ _ _ _ _ _ decl,
      Inv32FloorStart.seqStep _ _ _ _ _ _ _ hoisted]
    exact Inv32FloorFastPath.stop _ _ _ _ _ _ [] _ returned
  have body := Inv32FloorFastPath.blockReturned (n+15) t c outside finished _ _ list
  rw [bodyShape]
  apply Inv32FloorFastPath.blockReturned (n+16) t c _ finished.popScope _ _
  change Stmt.evalList (n+16) t c (entry r p u tail).pushScope
    ([clean "price",clean "uncertainty",.skip] ++
      [.block [requireU,.varDecl .uint256 "_sol_hoist_0" none,.block (setup ++ [nested,copy]),ret]]) = _
  rw [Inv48.CurrentAggregateBody.seqAppend (n+16) t c _ _
    [clean "price",clean "uncertainty",.skip] [.block _] (prologue t (n+15) c r p u tail hp ub)]
  change Stmt.evalList (n+16) t c outside [.block _] = _
  exact Inv32FloorFastPath.stop _ _ _ _ _ _ [] _ body

/-- The actual two-argument library call restores the complete caller before
its scalar writeback. The floor helper allocates no memory. -/
theorem callerRun (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (fn : InternalFunction) (n : Nat) (c : Context) (r : Runtime) (p u : Nat)
    (x y : String) (targets : List String) (found : t.lookup? key=some fn)
    (checked : bodyCheck fn=true) (hp : p<R) (hu : u<10000000)
    (P : r.lookupLocal? x=some (.word p)) (U : r.lookupLocal? y=some (.word u)) :
    Stmt.eval (n+18) t c r (.internalCall targets key [.var x,.var y])=
      internalCallAssign r targets [.word (quotient p u)] := by
  obtain ⟨ps,rs,bd⟩ := body_sound fn checked
  let empty := {r with locals:=[]}
  have args : Expr.evalRefArgList c r [.var x,.var y]=pure ([.word p,.word u],r) := by
    change Expr.evalRefArgListFuel 3 c r [.var x,.var y]=_
    simp only [Expr.evalRefArgListFuel,Inv32ProductCall.wordArg _ _ _ _ P,
      Inv32ProductCall.wordArg _ _ _ _ U,Inv48.CurrentClone.bindPure]
  have enter : internalCallEnter? fn [.word p,.word u] r=
      some (entry empty p u [("_ret0",.word 0)],r.locals) := by
    unfold internalCallEnter? InternalFunction.initialFrame? InternalFunction.returnDefaultBindings
    rw [ps,rs]
    simp [BindingDecl.bindArgsRef?,BindingDecl.bindArgRef?,BindingDecl.bindArg?,
      BindingDecl.defaultBinding,Ty.coerceValue?,Ty.defaultValue,entry,empty,Runtime.withFrame]
  have ev := bodyEval t product floor n {c with checked:=true} empty p u [("_ret0",.word 0)] hp hu rfl
  rw [← bd] at ev
  rw [Inv32Internal.call _ _ _ _ _ _ _ _ _ _ _ _ _ args found enter ev]
  have restore : {entry empty p u [("_ret0",.word 0)] with locals:=r.locals}=r := rfl
  have coerce : coerceReturnBindingsRef fn.returns (entry empty p u [("_ret0",.word 0)])
      [.word (quotient p u)]=.ok [.word (quotient p u)] := by
    rw [rs]
    simp [coerceReturnBindingsRef,coerceReturnBindingsRef.coerce,Runtime.derefMemoryValueDeep,
      Runtime.derefMemoryValueWithFuel,Ty.coerceValue?,Bind.bind,Except.bind]
  simp only [internalCallFinish,List.isEmpty_cons,Bool.false_eq_true,ite_false,coerce,restore]

/-- Successful execution supplies the uncertainty guard from this body, rather
than an independent assumption about the immutable's value. -/
theorem uncertaintyFromRun (n : Nat) (c : Context) (r final : Runtime) (u : Nat)
    (hu : u<R) (read : r.lookupLocal? "uncertainty"=some (.word u))
    (trace : Interaction.Transcript)
    (run : Interaction.Executes (Stmt.eval (n+1) t c r uncertaintyRequire)
      trace (.ok (.normal final))) : u<10000000 := by
  change Interaction.Executes (Stmt.eval (n+1) t c r (.requireStmt uncertaintyCondition (some "Invalid oracle uncertainty"))) trace (.ok (.normal final)) at run
  rw [Stmt.eval] at run
  dsimp only at run
  rw [uncertaintyEval c r u hu read] at run
  by_cases good : u<10000000
  · exact good
  · rw [ite_eq_right good] at run
    cases run

theorem ordered_execution (fuel table context runtime statements trace final)
    (run : Inv48.MainExecution.Ordered fuel table context runtime statements trace final) :
    Interaction.Executes (Stmt.evalList fuel table context runtime statements) trace (.ok (.normal final)) := by
  induction run with
  | nil => rw [Stmt.evalList]; exact .done _
  | cons step tail ih =>
    rw [Stmt.evalList]
    exact Interaction.Executes.bind_ok step ih

theorem observed_uncertainty (n : Nat) (c : Context) (r final : Runtime) (p u : Nat)
    (tail : Frame) (hp : p<R) (hu : u<R) (trace : Interaction.Transcript) (raw : List Value)
    (run : Interaction.Executes (Stmt.eval (n+4) t c (entry r p u tail) body)
      trace (.ok (.returned final raw))) : u<10000000 := by
  open Inv48.MainExecution in
    rw [bodyShape] at run
    obtain ⟨outer,_,actual⟩ := block_returned _ _ _ _ _ _ _ _ run
    obtain ⟨before,first,last,_,prior,inner⟩ := minimum_list_return _ _ _ _
      [clean "price",clean "uncertainty",.skip] (.block _) _ _ _
      (by intro s h; simp only [List.mem_cons,List.mem_nil_iff,or_false] at h
          rcases h with rfl | rfl | rfl
          · exact .assignment _ _
          · exact .assignment _ _
          · exact .skip) actual
    have pre := prologue t (n+2) c r p u tail hp hu
    have ordered := ordered_execution _ _ _ _ _ _ _ prior
    rw [pre] at ordered
    cases ordered
    obtain ⟨inside,_,innerRun⟩ := block_returned _ _ _ _ _ _ _ _ inner
    obtain ⟨before,a,b,_,prior,last⟩ := minimum_list_return _ _ _ _
      [requireU,.varDecl .uint256 "_sol_hoist_0" none,.block (setup++[nested,copy])] ret _ _ _
      (by intro s h
          simp only [List.mem_cons,List.mem_nil_iff,or_false] at h
          rcases h with rfl | rfl | rfl
          · exact .guard _ _
          · exact .declaration _ _ _
          · apply MinimumPrelude.block
            intro s h
            change s ∈ [_,_,_,_,_,_] at h
            simp only [List.mem_cons,List.mem_nil_iff,or_false] at h
            rcases h with rfl | rfl | rfl | rfl | rfl | rfl
            · exact .declaration _ _ _
            · exact .declaration _ _ _
            · exact .declaration _ _ _
            · exact .declaration _ _ _
            · exact .capture _ _
            · exact .assignment _ _) innerRun
    obtain ⟨next,guardTrace,rest,_,guard,_⟩ := ordered_head _ _ _ _ _ _ _ _ prior
    exact uncertaintyFromRun t (n+1) c _ next u hu (by locals_simp) guardTrace guard

/-- The guarded observed uncertainty and checked addition select the real
floor quotient. Both body scopes close and the entire entered runtime is kept. -/
theorem observed_result (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (n : Nat) (c : Context) (r final : Runtime) (p u : Nat) (tail : Frame)
    (hp : p<R) (hu : u<R) (checked : c.checked=true)
    (trace : Interaction.Transcript) (raw : List Value)
    (run : Interaction.Executes (Stmt.eval (n+17) t c (entry r p u tail) body)
      trace (.ok (.returned final raw))) :
    u<10000000 ∧ trace=[] ∧ final=entry r p u tail ∧ raw=[.word (quotient p u)] := by
  have bound := observed_uncertainty t (n+13) c r final p u tail hp hu trace raw run
  rw [bodyEval t product floor n c r p u tail hp bound checked] at run
  cases run
  exact ⟨bound,rfl,rfl,rfl⟩

/-- A real scalar return cannot touch an older allocated quote cell or any
other caller binding. This is the call's actual writeback, after both callee
scope exits and return coercion. -/
theorem caller_frame (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (fn : InternalFunction) (n : Nat) (c : Context) (r after : Runtime) (p u old : Nat)
    (x y target : String) (found : t.lookup? key=some fn) (checked : bodyCheck fn=true)
    (hp : p<R) (hu : u<10000000)
    (P : r.lookupLocal? x=some (.word p)) (U : r.lookupLocal? y=some (.word u))
    (destination : r.lookupLocal? target=some (.word old))
    (trace : Interaction.Transcript)
    (run : Interaction.Executes (Stmt.eval (n+18) t c r (.internalCall [target] key [.var x,.var y]))
      trace (.ok (.normal after))) :
    trace=[] ∧ after.lookupLocal? target=some (.word (quotient p u)) ∧
      after.memory=r.memory ∧ after.nextMemory=r.nextMemory ∧
      after.nextMemoryByte=r.nextMemoryByte ∧
      ∀ other, other≠target → after.lookupLocal? other=r.lookupLocal? other := by
  rw [callerRun t product floor fn n c r p u x y [target] found checked hp hu P U] at run
  obtain ⟨_,assigned⟩ := Inv48.MainExecution.assign_normal_writeback _ _ _ _ _ rfl run
  obtain ⟨memory,locals⟩ := Inv48.MainExecution.single_word_return_frame r target old (quotient p u) after destination assigned
  have write : r.assignLocal? target (.word (quotient p u))=some after := by
    simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] at assigned
    change (match r.assignLocal? target (.word (quotient p u)) with
      | some updated => some updated | none => none)=some after at assigned
    cases found : r.assignLocal? target (.word (quotient p u)) <;> simp_all
  have counters := Inv48.MainExecution.assign_word_allocation _ _ _ _ _ destination write
  have value := Inv48.MainExecution.assign_word_lookup _ _ _ _ _ destination write
  have empty : trace=[] := by
    unfold internalCallAssign at run
    rw [assigned] at run
    cases run
    rfl
  exact ⟨empty,value,memory,counters.1,counters.2,locals⟩

end Execution
end Inv48.CurrentLiquidation

#eval match SolidCore.Solidity.TypeCheck.CheckedInput.contract
    SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => "FAIL liquidation translation"
  | .ok model => match model.core.table.lookup? Inv48.CurrentLiquidation.key with
    | none => "FAIL liquidation registration"
    | some fn => if Inv48.CurrentLiquidation.bodyCheck fn then "CURRENT_LIQUIDATION_BODY_PASS"
        else "FAIL liquidation body"
#print axioms Inv48.CurrentLiquidation.quotientFits
#print axioms Inv48.CurrentLiquidation.ltValue
#print axioms Inv48.CurrentLiquidation.uncertaintyEval
#print axioms Inv48.CurrentLiquidation.body_sound
#print axioms Inv48.CurrentLiquidation.prologue
#print axioms Inv48.CurrentLiquidation.denominatorFits
#print axioms Inv48.CurrentLiquidation.addChecked
#print axioms Inv48.CurrentLiquidation.denominatorEval
#print axioms Inv48.CurrentLiquidation.hoistEval
#print axioms Inv48.CurrentLiquidation.returnEval
#print axioms Inv48.CurrentLiquidation.bodyEval
#print axioms Inv48.CurrentLiquidation.callerRun
#print axioms Inv48.CurrentLiquidation.uncertaintyFromRun
#print axioms Inv48.CurrentLiquidation.ordered_execution
#print axioms Inv48.CurrentLiquidation.observed_uncertainty
#print axioms Inv48.CurrentLiquidation.observed_result

#print axioms Inv48.CurrentLiquidation.caller_frame
