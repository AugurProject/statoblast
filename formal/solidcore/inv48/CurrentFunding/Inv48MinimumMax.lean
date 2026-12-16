import Inv48MinimumExecution
open EvmCompiler.Simulation
open SolidCore.Solidity.Source Inv32Division Inv32Scalar Inv32Product Inv32Actions
namespace Inv48.MinimumTernary
open Inv32FloorFastPath Inv32FloorStart
abbrev target := "_ret___library_SafeCast_toUint_0"
abbrev temp := "_ic_arg_0"
abbrev outName := "_sol_hoist_0"
def frame (b : Bool) (x y : BitVec 256) : Frame := [("condition",.word (boolWord b)),("a",.word x.toNat),("b",.word y.toNat),("_ret0",.word 0)]
def w (s : String) := clean (localWord s)
def answer := clean (Inv32NewtonSeed.xorF (w "b") (Inv32NewtonBody.twice (mulF
  (clean (Inv32NewtonSeed.xorF (w "a") (w "b"))) (clean (cast .uint 256 (localWord outName))))))
def value (b : Bool) (x y : BitVec 256) := (if b then x else y).toNat
def env (b : Bool) (x y : BitVec 256) : Env
  | "a" => some x.toNat
  | "b" => some y.toNat
  | "_sol_hoist_0" => some (boolWord b)
  | _ => none
theorem computes (b : Bool) (x y : BitVec 256) : answer.run false (env b x y)=some (value b x y) := by
  have A : (w "a").run false (env b x y)=some x.toNat :=
    Inv32ProductValues.cleanup _ _ _ _ x.isLt rfl
  have B : (w "b").run false (env b x y)=some y.toNat :=
    Inv32ProductValues.cleanup _ _ _ _ y.isLt rfl
  have X : (clean (Inv32NewtonSeed.xorF (w "a") (w "b"))).run false (env b x y)=some (x ^^^ y).toNat := by
    apply Inv32ProductValues.cleanup _ _ _ _ (x ^^^ y).isLt
    exact Inv32NewtonSeed.binaryValue _ _ _ _ _ _ _ _ _ A B (Inv32NewtonSeed.xorWord _ _)
  have U : (clean (cast .uint 256 (localWord outName))).run false (env b x y)=
      some (if b then 1 else 0 : BitVec 256).toNat := by cases b <;> rfl
  have P : (Inv32NewtonBody.twice (mulF (clean (Inv32NewtonSeed.xorF (w "a") (w "b")))
      (clean (cast .uint 256 (localWord outName))))).run false (env b x y)=
      some ((x ^^^ y)*(if b then 1 else 0)).toNat := by
    apply Inv32NewtonBody.double
    exact Inv32NewtonSeed.binaryValue .mul (by intro h; cases h) (by intro h; cases h)
      _ _ _ _ _ _ X U (Inv32NewtonBody.mulWord _ _)
  have Q : answer.run false (env b x y)=some (y ^^^ ((x ^^^ y)*(if b then 1 else 0))).toNat := by
    apply Inv32ProductValues.cleanup _ _ _ _ (y ^^^ ((x ^^^ y)*(if b then 1 else 0))).isLt
    exact Inv32NewtonSeed.binaryValue .bitXor (by intro h; cases h) (by intro h; cases h)
      _ _ _ _ _ _ B P (Inv32NewtonSeed.xorWord _ _)
  have identity : y ^^^ ((x ^^^ y)*(if b then 1 else 0))=(if b then x else y) := by
    cases b with
    | false => simp
    | true =>
      simp only [ite_true]
      simp
      apply BitVec.eq_of_toNat_eq
      simp only [BitVec.toNat_xor]
      rw [Nat.xor_comm x.toNat y.toNat,← Nat.xor_assoc,Nat.xor_self,Nat.zero_xor]
  simpa only [identity,value] using Q

private theorem pb {α β : Type} (a : α) (k : α → SolI β) : pure a >>= k = k a := rfl
theorem leaf (n : Nat) (t : FunctionTable) (c : Context) (r : Runtime) (b : Bool) (x y : BitVec 256)
    (u : c.checked = false) (m : Models r (env b x y)) :
    Stmt.eval (n+1) t c r (.returnValues [answer.core]) = pure (.returned r [.word (value b x y)]) := by
  have val : Expr.eval c r answer.core = pure (.word (value b x y),r) :=
    answer.sound _ _ _ _ _ (by decide) m (u ▸ computes b x y)
  have single : Expr.evalReturnValue c r answer.core = pure (.word (value b x y),r) := val
  have vs : Expr.evalReturnList c r [answer.core] = pure ([.word (value b x y)],r) := by
    change Expr.evalReturnListFuel (_+1+1) c r [answer.core] = _
    simp only [Expr.evalReturnListFuel,single,pb]
  rw [Stmt.eval]; dsimp only; rw [vs]; rfl

def stage : Stmt := .block [.varDecl .bool temp (some (.var "condition")),.varDecl .uint256 target none,
  .captureReturn [target] (.internalCall [target] Inv32Bodies.ToUint.key [.var temp]),
  .assign (.var outName) (.var target)]

theorem declareFlag (n : Nat) (t : FunctionTable) (c : Context) (r : Runtime) (dst src : String) (b : Bool)
    (h : r.lookupLocal? src = some (.word (boolWord b))) :
    Stmt.eval (n+1) t c r (.varDecl .bool dst (some (.var src))) = pure (.normal (r.declareLocal dst (.word (boolWord b)))) := by
  have e : Expr.eval c r (.var src) = pure (.word (boolWord b),r) := Inv32Guards.readWord _ _ _ _ _ h
  rw [Stmt.eval]; dsimp only; rw [e]; cases b <;> rfl

def saved (r : Runtime) (v : Nat) := r.declareLocal outName (.word v)
def bodyFrame (r : Runtime) (b : Bool) (x y : BitVec 256) := (r.withFrame (frame b x y)).pushScope.pushScope.pushScope
set_option maxRecDepth 15000
macro "minimum_store_flag" : tactic => `(tactic|
  simp [saved,bodyFrame,frame,target,temp,outName,Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?,
    Runtime.pushScope,Runtime.declareLocal,Runtime.assignLocal?,Runtime.lookupLocal?,Runtime.withFrame,
    LocalEnv.declare,LocalEnv.lookup?,LocalEnv.assign?,Frame.lookup?,Frame.assign?,Value.coerceLike?])
theorem stageExecAt (table : FunctionTable) (links : Inv32Rejection.Links table) (n : Nat) (c : Context) (r : Runtime) (b : Bool) (x y : BitVec 256) :
    let m := bodyFrame r b x y
    Stmt.eval (n+9) table c (saved m 0) stage = pure (.normal (saved m (boolWord b))) := by
  let t := table
  let root := bodyFrame r b x y
  let m := saved root 0
  let st := fun o v => (((saved root o).pushScope.declareLocal temp (.word (boolWord b))).declareLocal target (.word v))
  have d := declareFlag (n+7) t c m.pushScope temp "condition" b rfl
  have z := Inv32FloorStart.zero (n+7) t c (m.pushScope.declareLocal temp (.word (boolWord b))) target
  have call := Inv32FlagCalls.toUintAt table links.uint n c (st 0 0) temp [target] b rfl
  have ass : internalCallAssign (st 0 0) [target] [.word (boolWord b)] = pure (.normal (st 0 (boolWord b))) := by
    unfold internalCallAssign; simp only [List.isEmpty_cons,Bool.false_eq_true,ite_false]
    have upd : (st 0 0).assignNamedValuesRef? [target] [.word (boolWord b)] = some (st 0 (boolWord b)) := by
      dsimp [st,root]; minimum_store_flag
    rw [upd]
  have cap := Inv32Internal.capture _ _ _ _ _ [target] _ (call.trans ass)
  have cp := Inv32Temps.copy (n+7) t c (st 0 (boolWord b)) (st (boolWord b) (boolWord b))
    outName target 0 (boolWord b) rfl rfl (by dsimp [st,root]; minimum_store_flag)
  unfold stage; dsimp only
  rw [Stmt.eval]; dsimp only
  rw [Inv32FloorStart.seqStep _ _ _ _ _ _ _ d,Inv32FloorStart.seqStep _ _ _ _ _ _ _ z]
  have last := (Inv32FloorStart.seqStep _ _ _ _ _ _ _ cap).trans (Inv32FloorStart.seqStep _ _ _ _ _ _ [] cp)
  rw [last,Stmt.evalList]; rfl

def body : Stmt := .block [.skip,cleanParam "a",cleanParam "b",.skip,
  .block [.unchecked (.block [.varDecl .uint256 outName none,stage,.returnValues [answer.core]])]]
theorem atBody : Inv32Bodies.Ternary.body = body := by rfl
theorem executeAt (table : FunctionTable) (links : Inv32Rejection.Links table) (n : Nat) (c : Context) (r : Runtime) (b : Bool) (xv yv : BitVec 256) :
    let src := r.withFrame (frame b xv yv)
    Stmt.eval (n+13) table c src Inv32Bodies.Ternary.body = pure (.returned src [.word (value b xv yv)]) := by
  let t := table
  let src := r.withFrame (frame b xv yv)
  let outside := src.pushScope
  let root := bodyFrame r b xv yv
  let ctx := {c with checked := false}
  let after := saved root (boolWord b)
  let vs := [Value.word (value b xv yv)]
  have Z := zero (n+8) t ctx root outName
  have S := Inv48.MinimumTernary.stageExecAt table links n ctx r b xv yv
  have L := leaf (n+8) t ctx after b xv yv rfl (by
    intro k v h
    unfold env at h
    split at h <;> simp_all [after,saved,root,bodyFrame,frame,outName,Runtime.declareLocal,Runtime.pushScope,
      Runtime.withFrame,Runtime.lookupLocal?,LocalEnv.declare,LocalEnv.lookup?,Frame.lookup?])
  have list : Stmt.evalList (n+9) t ctx root [.varDecl .uint256 outName none,stage,.returnValues [answer.core]] =
      pure (.returned after vs) :=
    (seqStep _ _ _ _ _ _ _ Z).trans ((seqStep _ _ _ _ _ _ _ S).trans (stop _ _ _ _ _ _ [] _ L))
  have inner := blockReturned _ t ctx outside.pushScope _ _ _ list
  have un : Stmt.eval (n+11) t c outside.pushScope (.unchecked (.block [.varDecl .uint256 outName none,stage,.returnValues [answer.core]])) = pure (.returned after.popScope vs) := by
    rw [Stmt.eval]; exact inner
  have block' := blockReturned _ t c outside _ _ _ (stop _ _ _ _ _ _ [] _ un)
  have sk : Stmt.eval (n+12) t c outside .skip = pure (.normal outside) := by rw [Stmt.eval]
  have A := cleanParamExec (n+11) t c outside "a" xv.toNat xv.isLt rfl (by dsimp [outside,src]; minimum_store_flag)
  have B := cleanParamExec (n+11) t c outside "b" yv.toNat yv.isLt rfl (by dsimp [outside,src]; minimum_store_flag)
  rw [atBody]; unfold body; apply blockReturned _ _ _ src outside _ vs
  exact (seqStep _ _ _ _ _ _ _ sk).trans ((seqStep _ _ _ _ _ _ _ A).trans ((seqStep _ _ _ _ _ _ _ B).trans
    ((seqStep _ _ _ _ _ _ _ sk).trans (stop _ _ _ _ _ _ [] _ block'))))

theorem callAt (table : FunctionTable) (links : Inv32Rejection.Links table) (n : Nat) (c : Context) (r : Runtime) (x y z : String) (targets : List String) (b : Bool) (xv yv : BitVec 256)
    (X : r.lookupLocal? x = some (.word (boolWord b))) (Y : r.lookupLocal? y = some (.word xv.toNat))
    (Z : r.lookupLocal? z = some (.word yv.toNat)) :
    Stmt.eval (n+14) table c r (.internalCall targets Inv32Bodies.Ternary.key [.var x,.var y,.var z]) =
    internalCallAssign r targets [.word (value b xv yv)] := by
  obtain ⟨fn,found,ps,rs,bd⟩ := links.ternary
  let empty := {r with locals := []}
  let source := empty.withFrame (frame b xv yv)
  have enter : internalCallEnter? fn [.word (boolWord b),.word xv.toNat,.word yv.toNat] r = some (source,r.locals) := by
    unfold internalCallEnter? InternalFunction.initialFrame? InternalFunction.returnDefaultBindings
    rw [ps,rs]; cases b <;> simp [Inv32Library.decl,BindingDecl.bindArgsRef?,BindingDecl.bindArgRef?,BindingDecl.bindArg?,
      BindingDecl.defaultBinding,Ty.coerceValue?,Ty.defaultValue,source,empty,Runtime.withFrame,frame,boolWord] <;> rfl
  have ev := executeAt table links n {c with checked := true} empty b xv yv
  change Stmt.eval _ _ _ source _ = _ at ev
  rw [←bd] at ev
  rw [Inv32Internal.call _ _ _ _ _ _ _ _ _ _ _ _ _ (Inv32FloorCall.args _ _ _ _ _ _ _ _ X Y Z) found enter ev]
  simp [internalCallFinish,rs,coerceReturnBindingsRef,coerceReturnBindingsRef.coerce,Inv32Library.decl,empty,
    Runtime.withFrame,Runtime.derefMemoryValueDeep,Runtime.derefMemoryValueWithFuel,Ty.coerceValue?,Bind.bind,Except.bind]

end Inv48.MinimumTernary

namespace Inv48.MinimumMax
open Inv48.MainExecution Inv32FloorStart Inv32FloorFastPath
set_option maxRecDepth 65536
set_option maxHeartbeats 4000000

def body : Stmt :=
Stmt.block
            [Stmt.assign
               (LValue.var "a")
               (Expr.castOp
                 (CastKind.uintCleanup)
                 256
                 (Expr.var "a")),
             Stmt.assign
               (LValue.var "b")
               (Expr.castOp
                 (CastKind.uintCleanup)
                 256
                 (Expr.var "b")),
             Stmt.skip,
             Stmt.block
               [Stmt.varDecl (Ty.uint256) "_sol_hoist_0" none,
                Stmt.block
                  [Stmt.varDecl
                     (Ty.bool)
                     "_ic_arg_0"
                     (some (Expr.binary
                        (BinaryOp.gt)
                        (Expr.castOp
                          (CastKind.uintCleanup)
                          256
                          (Expr.var "a"))
                        (Expr.castOp
                          (CastKind.uintCleanup)
                          256
                          (Expr.var "b")))),
                   Stmt.varDecl
                     (Ty.uint256)
                     "_ic_arg_1"
                     (some (Expr.castOp
                        (CastKind.uintCleanup)
                        256
                        (Expr.var "a"))),
                   Stmt.varDecl
                     (Ty.uint256)
                     "_ic_arg_2"
                     (some (Expr.castOp
                        (CastKind.uintCleanup)
                        256
                        (Expr.var "b"))),
                   Stmt.varDecl
                     (Ty.uint256)
                     "_ret___library_Math_ternary_0"
                     none,
                   Stmt.captureReturn
                     ["_ret___library_Math_ternary_0"]
                     (Stmt.internalCall
                       ["_ret___library_Math_ternary_0"]
                       "__internal___library_Math_ternary(bool,uint256,uint256)#[SolidCore.Solidity.Ty.bool, SolidCore.Solidity.Ty.uint 256, SolidCore.Solidity.Ty.uint 256]"
                       [Expr.var "_ic_arg_0",
                        Expr.var "_ic_arg_1",
                        Expr.var "_ic_arg_2"]),
                   Stmt.assign
                     (LValue.var "_sol_hoist_0")
                     (Expr.var "_ret___library_Math_ternary_0")],
                Stmt.returnValues
                  [Expr.castOp
                     (CastKind.uintCleanup)
                     256
                     (Expr.var "_sol_hoist_0")]]]

def sites (stmt : Stmt) : Bool := match stmt with
  | Stmt.block
            [Stmt.assign
               (LValue.var "a")
               (Expr.castOp
                 (CastKind.uintCleanup)
                 256
                 (Expr.var "a")),
             Stmt.assign
               (LValue.var "b")
               (Expr.castOp
                 (CastKind.uintCleanup)
                 256
                 (Expr.var "b")),
             Stmt.skip,
             Stmt.block
               [Stmt.varDecl (Ty.uint256) "_sol_hoist_0" none,
                Stmt.block
                  [Stmt.varDecl
                     (Ty.bool)
                     "_ic_arg_0"
                     (some (Expr.binary
                        (BinaryOp.gt)
                        (Expr.castOp
                          (CastKind.uintCleanup)
                          256
                          (Expr.var "a"))
                        (Expr.castOp
                          (CastKind.uintCleanup)
                          256
                          (Expr.var "b")))),
                   Stmt.varDecl
                     (Ty.uint256)
                     "_ic_arg_1"
                     (some (Expr.castOp
                        (CastKind.uintCleanup)
                        256
                        (Expr.var "a"))),
                   Stmt.varDecl
                     (Ty.uint256)
                     "_ic_arg_2"
                     (some (Expr.castOp
                        (CastKind.uintCleanup)
                        256
                        (Expr.var "b"))),
                   Stmt.varDecl
                     (Ty.uint256)
                     "_ret___library_Math_ternary_0"
                     none,
                   Stmt.captureReturn
                     ["_ret___library_Math_ternary_0"]
                     (Stmt.internalCall
                       ["_ret___library_Math_ternary_0"]
                       "__internal___library_Math_ternary(bool,uint256,uint256)#[SolidCore.Solidity.Ty.bool, SolidCore.Solidity.Ty.uint 256, SolidCore.Solidity.Ty.uint 256]"
                       [Expr.var "_ic_arg_0",
                        Expr.var "_ic_arg_1",
                        Expr.var "_ic_arg_2"]),
                   Stmt.assign
                     (LValue.var "_sol_hoist_0")
                     (Expr.var "_ret___library_Math_ternary_0")],
                Stmt.returnValues
                  [Expr.castOp
                     (CastKind.uintCleanup)
                     256
                     (Expr.var "_sol_hoist_0")]]] => true
  | _ => false

theorem source (stmt : Stmt) (valid : sites stmt=true) : stmt=body := by
  unfold sites at valid
  split at valid
  · rfl
  · contradiction

def frame (x y : BitVec 256) : Frame := [("a",.word x.toNat),("b",.word y.toNat),("_ret0",.word 0)]
def hoist := "_sol_hoist_0"
def ternaryRet := "_ret___library_Math_ternary_0"
def condition : Expr := .binary .gt (.castOp .uintCleanup 256 (.var "a")) (.castOp .uintCleanup 256 (.var "b"))
def maxHoist : Stmt := .block [
  .varDecl .bool "_ic_arg_0" (some condition),
  .varDecl .uint256 "_ic_arg_1" (some (.castOp .uintCleanup 256 (.var "a"))),
  .varDecl .uint256 "_ic_arg_2" (some (.castOp .uintCleanup 256 (.var "b"))),
  .varDecl .uint256 ternaryRet none,
  .captureReturn [ternaryRet] (.internalCall [ternaryRet] Inv32Bodies.Ternary.key
    [.var "_ic_arg_0",.var "_ic_arg_1",.var "_ic_arg_2"]),
  .assign (.var hoist) (.var ternaryRet)]

theorem condition_read (c : Context) (r : Runtime) (x y : BitVec 256)
    (X : r.lookupLocal? "a"=some (.word x.toNat))
    (Y : r.lookupLocal? "b"=some (.word y.toNat)) :
    Expr.eval c r condition=pure (.word (boolWord (decide (y.toNat<x.toNat))),r) := by
  change Expr.evalFuel 6 c r condition = _
  apply Inv32Eval.binary 5 _ _ _ (by intro h; cases h) (by intro h; cases h)
    _ _ (.word x.toNat) (.word y.toNat)
  · exact Inv32Guards.clean _ _ _ _ _ x.isLt (Inv32Guards.readWord _ _ _ _ _ X)
  · exact Inv32Guards.clean _ _ _ _ _ y.isLt (Inv32Guards.readWord _ _ _ _ _ Y)
  · have op := Inv32WideGuards.gtWord x.toNat y.toNat x.isLt y.isLt
    change BinaryOp.apply false .gt (.word x.toNat) (.word y.toNat)=_
    simpa [boolWord] using op

def saved (r : Runtime) (word : Nat) := r.declareLocal hoist (.word word)
macro "max_store" : tactic => `(tactic|
  simp [saved,frame,hoist,ternaryRet,Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?,
    Runtime.pushScope,Runtime.declareLocal,Runtime.assignLocal?,Runtime.lookupLocal?,Runtime.withFrame,
    LocalEnv.declare,LocalEnv.lookup?,LocalEnv.assign?,Frame.lookup?,Frame.assign?,Value.coerceLike?])

theorem hoist_execute (table : FunctionTable) (links : Inv32Rejection.Links table)
    (n : Nat) (c : Context) (r : Runtime) (x y : BitVec 256) :
    let root := (r.withFrame (frame x y)).pushScope.pushScope
    Stmt.eval (n+16) table c (saved root 0) maxHoist=pure
      (.normal (saved root (Inv48.MinimumTernary.value (decide (y.toNat<x.toNat)) x y))) := by
  let root := (r.withFrame (frame x y)).pushScope.pushScope
  let flag := decide (y.toNat<x.toNat)
  let result := Inv48.MinimumTernary.value flag x y
  let st := fun o v => (saved root o).pushScope.declareLocal "_ic_arg_0" (.word (boolWord flag))
    |>.declareLocal "_ic_arg_1" (.word x.toNat)
    |>.declareLocal "_ic_arg_2" (.word y.toNat)
    |>.declareLocal ternaryRet (.word v)
  have D0 := Inv32Hoist.declEval (n+14) table c (saved root 0).pushScope "_ic_arg_0" .bool condition
    (boolWord flag) (condition_read _ _ _ _ (by dsimp [root]; max_store) (by dsimp [root]; max_store))
    (Inv32Hoist.boolCoerce flag)
  have D1 := Inv32Hoist.declEval (n+14) table c
    ((saved root 0).pushScope.declareLocal "_ic_arg_0" (.word (boolWord flag))) "_ic_arg_1" .uint256
    (.castOp .uintCleanup 256 (.var "a")) x.toNat
    (minimum_clean_local _ _ _ _ x.isLt (by dsimp [root]; max_store)) (by rfl)
  have D2 := Inv32Hoist.declEval (n+14) table c
    ((saved root 0).pushScope.declareLocal "_ic_arg_0" (.word (boolWord flag))
      |>.declareLocal "_ic_arg_1" (.word x.toNat)) "_ic_arg_2" .uint256
    (.castOp .uintCleanup 256 (.var "b")) y.toNat
    (minimum_clean_local _ _ _ _ y.isLt (by dsimp [root]; max_store)) (by rfl)
  have Z := Inv32FloorStart.zero (n+14) table c
    ((saved root 0).pushScope.declareLocal "_ic_arg_0" (.word (boolWord flag))
      |>.declareLocal "_ic_arg_1" (.word x.toNat) |>.declareLocal "_ic_arg_2" (.word y.toNat)) ternaryRet
  have call := Inv48.MinimumTernary.callAt table links n c (st 0 0) "_ic_arg_0" "_ic_arg_1" "_ic_arg_2"
    [ternaryRet] flag x y (by dsimp [st,root]; max_store) (by dsimp [st,root]; max_store)
      (by dsimp [st,root]; max_store)
  have ass : internalCallAssign (st 0 0) [ternaryRet] [.word result]=pure (.normal (st 0 result)) := by
    unfold internalCallAssign
    simp only [List.isEmpty_cons,Bool.false_eq_true,ite_false]
    have update : (st 0 0).assignNamedValuesRef? [ternaryRet] [.word result]=some (st 0 result) := by
      dsimp [st,root]; max_store
    rw [update]
  have cap := Inv32Internal.capture _ _ _ _ _ [ternaryRet] _ (call.trans ass)
  have copy := Inv32Temps.copy (n+14) table c (st 0 result) (st result result) hoist ternaryRet 0 result
    (by dsimp [st,root]; max_store) (by dsimp [st,root]; max_store)
    (by dsimp [st,root]; max_store)
  unfold maxHoist
  dsimp only
  rw [Stmt.eval]
  dsimp only
  rw [seqStep _ _ _ _ _ _ _ D0,seqStep _ _ _ _ _ _ _ D1,seqStep _ _ _ _ _ _ _ D2,
    seqStep _ _ _ _ _ _ _ Z]
  have last := (seqStep _ _ _ _ _ _ _ cap).trans (seqStep _ _ _ _ _ _ [] copy)
  rw [last,Stmt.evalList]
  rfl

theorem return_hoist (n table context runtime word)
    (fit : word<Inv32Division.R)
    (read : runtime.lookupLocal? hoist=some (.word word)) :
    Stmt.eval (n+1) table context runtime (.returnValues [.castOp .uintCleanup 256 (.var hoist)])=
      pure (.returned runtime [.word word]) := by
  have expression := minimum_clean_local context _ _ _ fit read
  have single : Expr.evalReturnValue context runtime (.castOp .uintCleanup 256 (.var hoist))=
      pure (.word word,runtime) := expression
  have values : Expr.evalReturnList context runtime [.castOp .uintCleanup 256 (.var hoist)]=
      pure ([.word word],runtime) := by
    change Expr.evalReturnListFuel (_+1+1) context runtime [.castOp .uintCleanup 256 (.var hoist)]=_
    simp only [Expr.evalReturnListFuel,single]
    rfl
  rw [Stmt.eval]
  dsimp only
  rw [values]
  rfl

theorem execute (table : FunctionTable) (links : Inv32Rejection.Links table)
    (n : Nat) (c : Context) (r : Runtime) (x y : BitVec 256) :
    let src := r.withFrame (frame x y)
    Stmt.eval (n+18) table c src body=pure (.returned src [.word (max x.toNat y.toNat)]) := by
  let src := r.withFrame (frame x y)
  let outside := src.pushScope
  let root := outside.pushScope
  let result := Inv48.MinimumTernary.value (decide (y.toNat<x.toNat)) x y
  have fit : result<Inv32Division.R := by
    dsimp [result,Inv48.MinimumTernary.value]
    split <;> first | exact x.isLt | exact y.isLt
  have maxValue : result=max x.toNat y.toNat := by
    simp only [result,Inv48.MinimumTernary.value]
    by_cases h : y.toNat<x.toNat
    · simp [h,Nat.max_eq_left (by omega : y.toNat≤x.toNat)]
    · simp [h,Nat.max_eq_right (by omega : x.toNat≤y.toNat)]
  have Z := zero (n+15) table c root hoist
  have H := hoist_execute table links n c r x y
  have L := return_hoist (n+15) table c (saved root result) result fit (by dsimp [root,outside,src]; max_store)
  have innerList : Stmt.evalList (n+16) table c root
      [.varDecl .uint256 hoist none,maxHoist,.returnValues [.castOp .uintCleanup 256 (.var hoist)]]=
      pure (.returned (saved root result) [.word result]) :=
    (seqStep _ _ _ _ _ _ _ Z).trans ((seqStep _ _ _ _ _ _ _ H).trans (stop _ _ _ _ _ _ [] _ L))
  have inner := blockReturned _ table c outside _ _ _ innerList
  have A := cleanParamExec (n+16) table c outside "a" x.toNat x.isLt
    (by dsimp [outside,src]; max_store) (by dsimp [outside,src]; max_store)
  have B := cleanParamExec (n+16) table c outside "b" y.toNat y.isLt
    (by dsimp [outside,src]; max_store) (by dsimp [outside,src]; max_store)
  have S : Stmt.eval (n+17) table c outside .skip=pure (.normal outside) := by rw [Stmt.eval]
  change Stmt.eval (n+18) table c src (.block [cleanParam "a",cleanParam "b",.skip,
    .block [.varDecl .uint256 hoist none,maxHoist,.returnValues [.castOp .uintCleanup 256 (.var hoist)]]])=_
  have outerList := (seqStep _ _ _ _ _ _ _ A).trans ((seqStep _ _ _ _ _ _ _ B).trans
    ((seqStep _ _ _ _ _ _ _ S).trans (stop _ _ _ _ _ _ [] _ inner)))
  have finished := blockReturned _ table c src _ _ _ outerList
  simpa [maxValue,saved,root,outside,src,Runtime.popScope,Runtime.pushScope,Runtime.declareLocal,LocalEnv.declare] using finished

/-- Execute the actual Math.max call boundary, retaining its framed caller. -/
theorem call (table : FunctionTable)
    (linked : Inv32Library.LinkAt table minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] body)
    (links : Inv32Rejection.Links table) (n : Nat) (c : Context) (r : Runtime)
    (x y : BitVec 256) (a b : String) (targets : List String)
    (X : r.lookupLocal? a=some (.word x.toNat))
    (Y : r.lookupLocal? b=some (.word y.toNat)) :
    Stmt.eval (n+19) table c r (.internalCall targets minimumMaxKey [.var a,.var b])=
      internalCallAssign r targets [.word (max x.toNat y.toNat)] := by
  obtain ⟨fn,found,params,returns,source⟩ := linked
  let empty := {r with locals := []}
  let src := empty.withFrame (frame x y)
  have enter : internalCallEnter? fn [.word x.toNat,.word y.toNat] r=some (src,r.locals) := by
    unfold internalCallEnter? InternalFunction.initialFrame? InternalFunction.returnDefaultBindings
    rw [params,returns]
    simp [Inv32Library.decl,BindingDecl.bindArgsRef?,BindingDecl.bindArgRef?,BindingDecl.bindArg?,
      BindingDecl.defaultBinding,Ty.coerceValue?,Ty.defaultValue,frame,src,empty,Runtime.withFrame]
  have actual := execute table links n {c with checked := true} empty x y
  rw [← source] at actual
  rw [Inv32Internal.call _ _ _ _ _ _ _ _ _ _ _ _ _ (Inv32ProductCall.args _ _ _ _ _ _ X Y) found enter actual]
  have out : coerceReturnBindingsRef fn.returns src [.word (max x.toNat y.toNat)]=
      .ok [.word (max x.toNat y.toNat)] := by
    rw [returns]
    simp [coerceReturnBindingsRef,coerceReturnBindingsRef.coerce,Inv32Library.decl,
      Runtime.derefMemoryValueDeep,Runtime.derefMemoryValueWithFuel,Ty.coerceValue?,Bind.bind,Except.bind]
  dsimp only [src] at out
  simp only [internalCallFinish,List.isEmpty_cons,Bool.false_eq_true,ite_false,out]
  rfl

def check (fn : InternalFunction) : Bool :=
  match fn.params,fn.returns with
  | [⟨"a",.uint256,false⟩,⟨"b",.uint256,false⟩],[⟨"_ret0",.uint256,false⟩] => sites fn.body
  | _,_ => false

theorem linked (table : FunctionTable) (fn : InternalFunction)
    (found : table.lookup? minimumMaxKey=some fn) (valid : check fn=true) :
    Inv32Library.LinkAt table minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] body := by
  unfold check at valid
  split at valid
  · exact ⟨fn,found,by assumption,by assumption,source _ valid⟩
  · contradiction

/-- The extra generated uint cast reads the same observed scalar local. -/
theorem cast_local (context runtime name word)
    (fit : word<Inv32Division.R) (read : runtime.lookupLocal? name=some (.word word)) :
    Expr.eval context runtime (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var name)))=
      pure (.word word,runtime) := by
  let formula := clean (cast .uint 256 (localWord name))
  apply evalFormula formula context runtime word (by change 3≤4; decide)
  have raw : (localWord name).run context.checked (locals runtime)=some word := by
    simp [localWord,locals,read]
  have typed : uintCast? 256 (.word word)=.ok (.word word) := by
    simp [uintCast?,Value.forceAbiLazy,Value.asStorageWord?,SolidCore.Solidity.Shared.norm,
      show word % SolidCore.Solidity.Shared.wordModulus=word from Nat.mod_eq_of_lt fit,
      Bind.bind,Except.bind]
    exact fit
  apply Inv32ProductValues.cleanup _ _ _ _ fit
  simp [Inv32Scalar.cast,raw,typed,projectWord]

/-- The actual final Math.max hoist of the minimum returns the maximum of
its observed collateral minimum and rounded REP minimum and preserves memory
and both allocation frontiers. -/
theorem minimum_max_hoist (n table context runtime trace after)
    (maxLinked : Inv32Library.LinkAt table minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] body)
    (links : Inv32Rejection.Links table) (collateral rounded : BitVec 256)
    (collateralRead : runtime.lookupLocal? "_sol_hoist_0"=some (.word collateral.toNat))
    (roundedRead : runtime.lookupLocal? "_sol_hoist_2"=some (.word rounded.toNat))
    (hoistRead : runtime.lookupLocal? "_sol_hoist_3"=some (.word 0))
    (run : Interaction.Executes (Stmt.eval (n+4) table context runtime (.block minimumMaxStatements))
      trace (.ok (.normal after))) :
    after.lookupLocal? "_sol_hoist_3"=some (.word (max collateral.toNat rounded.toNat)) ∧
      after.memory=runtime.memory ∧ after.nextMemory=runtime.nextMemory ∧
      after.nextMemoryByte=runtime.nextMemoryByte := by
  obtain ⟨inner,exit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨r0,_,_,_,decl0,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  obtain ⟨r1,_,_,_,decl1,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
  obtain ⟨r2,_,_,_,decl2,tail2⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
  obtain ⟨r3,_,_,_,captured,tail3⟩ := ordered_head _ _ _ _ _ _ _ _ tail2
  obtain ⟨r4,_,_,_,copy,done⟩ := ordered_head _ _ _ _ _ _ _ _ tail3
  have d0 := Inv32Hoist.declEval (n+2) table context runtime.pushScope "_ic_arg_0" .uint256
    (.castOp .uintCleanup 256 (.var "_sol_hoist_0")) collateral.toNat
    (minimum_clean_local _ _ _ _ collateral.isLt ((lookup_push_scope _ _).trans collateralRead)) (by rfl)
  rw [d0] at decl0
  have E0 : r0=runtime.pushScope.declareLocal "_ic_arg_0" (.word collateral.toNat) := by cases decl0; rfl
  have roundBinding : r0.lookupLocal? "_sol_hoist_2"=some (.word rounded.toNat) := by
    rw [E0]
    simpa [lookup_declare_other,lookup_push_scope] using roundedRead
  have d1 := Inv32Hoist.declEval (n+2) table context r0 "_ic_arg_1" .uint256
    (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_2"))) rounded.toNat
    (cast_local _ _ _ _ rounded.isLt roundBinding) (by rfl)
  rw [d1] at decl1
  have E1 : r1=r0.declareLocal "_ic_arg_1" (.word rounded.toNat) := by cases decl1; rfl
  rw [Stmt.eval] at decl2
  have E2 : r2=r1.declareLocal "_ret___library_Math_max_0" (.word 0) := by cases decl2; simp only [Ty.defaultValue]
  have actual := captured_call_normal _ _ _ _ _ _ _ _ _ captured
  have lifted := Inv48.MainFuel.replay (by omega : n+2≤n+21) _ _ _ _ _ _ actual
  change Interaction.Executes (Stmt.eval (n+2+19) table context r2
    (.internalCall ["_ret___library_Math_max_0"] minimumMaxKey [.var "_ic_arg_0",.var "_ic_arg_1"])) _ _ at lifted
  rw [call table maxLinked links (n+2) context r2 collateral rounded "_ic_arg_0" "_ic_arg_1"
    ["_ret___library_Math_max_0"]
    (by simp [E2,E1,E0,lookup_declare_other,lookup_declare_self])
    (by simp [E2,E1,E0,lookup_declare_other,lookup_declare_self])] at lifted
  obtain ⟨_,assigned⟩ := assign_normal_writeback _ _ _ _ _ rfl lifted
  have destination : r2.lookupLocal? "_ret___library_Math_max_0"=some (.word 0) := by
    rw [E2]; exact lookup_declare_self _ _ _
  obtain ⟨memory,other⟩ := single_word_return_frame _ _ _ _ _ destination assigned
  simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] at assigned
  change (match r2.assignLocal? "_ret___library_Math_max_0" (.word (max collateral.toNat rounded.toNat)) with
    | some updated => some updated | none => none)=some r3 at assigned
  cases write : r2.assignLocal? "_ret___library_Math_max_0" (.word (max collateral.toNat rounded.toNat)) with
  | none => rw [write] at assigned; cases assigned
  | some changed =>
    rw [write] at assigned
    simp only [Option.some.injEq] at assigned
    subst r3
    have returned := assign_word_lookup _ _ _ _ _ destination write
    have hoist : changed.lookupLocal? "_sol_hoist_3"=some (.word 0) := by
      rw [other _ (by decide),E2,E1,E0]
      simpa [lookup_declare_other,lookup_push_scope] using hoistRead
    obtain ⟨_,copied,_⟩ := copy_word_readback _ _ _ _ _ _ _ _ _ _ hoist returned copy
    have missing : topLookup changed "_sol_hoist_3"=none := by
      rw [assign_word_top_other _ _ _ _ _ _ (by decide) destination write,E2,E1,E0]
      repeat rw [top_declare_other _ _ _ _ (by decide)]
      rfl
    have output := assign_word_pop_lookup _ _ _ _ _ hoist missing copied
    have copyMemory := assign_word_memory _ _ _ _ _ hoist copied
    have returnAllocation := assign_word_allocation _ _ _ _ _ destination write
    have copyAllocation := assign_word_allocation _ _ _ _ _ hoist copied
    cases done
    rw [exit]
    refine ⟨output,?_,?_,?_⟩
    · simpa [E2,E1,E0,Runtime.declareLocal,Runtime.pushScope,Runtime.popScope] using copyMemory.trans memory
    · simpa [E2,E1,E0,Runtime.declareLocal,Runtime.pushScope,Runtime.popScope] using copyAllocation.1.trans returnAllocation.1
    · simpa [E2,E1,E0,Runtime.declareLocal,Runtime.pushScope,Runtime.popScope] using copyAllocation.2.trans returnAllocation.2

#print axioms cast_local
#print axioms minimum_max_hoist

#print axioms source
#print axioms condition_read
#print axioms hoist_execute
#print axioms return_hoist
#print axioms execute
#print axioms call
#print axioms linked

#eval match SolidCore.Solidity.TypeCheck.CheckedInput.contract
    SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => "FAIL minimum max translation"
  | .ok model => match model.core.table.lookup? minimumMaxKey with
    | none => "FAIL minimum max registration"
    | some fn => if check fn then "CURRENT_MINIMUM_MAX_PASS" else "FAIL minimum max body"

end Inv48.MinimumMax
