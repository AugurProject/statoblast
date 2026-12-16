import Inv48SuccessfulFuel
import Inv32FloorOverflow
open EvmCompiler.Simulation
open SolidCore.Solidity.Source Inv32Division Inv32Actions Inv32CeilFlags Inv32FloorFastPath
open Inv32Hoist Inv32FloorStart Inv32OneArg Inv32FloorHoist
namespace Inv48.MainExecution
set_option maxRecDepth 65536
set_option maxHeartbeats 20000000
theorem floorHoistOverflow (table : FunctionTable) (links : Inv32Rejection.Links table) (n : Nat) (c : Context) (r : Runtime) (dst : String) (ex ey ed : Expr)
    (x y d : Nat) (hx : x<R) (hy : y<R) (hd : d<R) (hp : 0<d) (large : R≤x*y/d)
    (args : Inputs c r dst ex ey ed x y d) :
    ∃ next err, Stmt.eval (n+25) table c (store r dst 0) (code dst ex ey ed) =
      pure (.reverted next err) := by
  obtain ⟨next,err,ev⟩ := Inv32FloorOverflow.callAt table links n c (state r dst 0 x y d 0) a0 a1 a2 [ret] x y d hx hy hd hp large rfl rfl rfl
  have cap := Inv32Revert.capture _ _ _ _ _ _ [ret] _ ev
  exact ⟨next.popScope,err,Inv32Revert.blockRevert _ _ _ _ _ _ _ ((bindArgs (n+23) _ _ _ _ _ _ _ _ _ _ _ args).trans
    (Inv32Revert.stop _ _ _ _ _ _ [.assign (.var dst) (.var ret)] _ cap))⟩
def roundedFrame (x y d : Nat) (up : Bool) : Frame :=
  [("x",.word x),("y",.word y),("denominator",.word d),("rounding",.word (boolWord up)),("_ret0",.word 0)]

theorem roundedOverflow (table : FunctionTable) (rejectionLinks : Inv32Rejection.Links table)
    (productLinked : Inv32Internal.ProductLinked table)
    (floorLinked : Inv32FloorCall.FloorLinked table)
    (roundsLinked : Inv32Library.LinkAt table Inv32Bodies.RoundsUp.key
      [.word "rounding"] [.flag "_ret0"] Inv32Bodies.RoundsUp.body)
    (uintLinked : Inv32Library.LinkAt table Inv32Bodies.ToUint.key
      [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body) (n : Nat) (c : Context) (r : Runtime) (x y d : Nat) (up : Bool)
    (hx : x<R) (hy : y<R) (hd : d<R) (hp : 0<d) (ch : c.checked=true)
    (over : R≤RoundedMulDiv.rounded x y d up) :
    ∃ next err, Stmt.eval (n+32) table c
      (r.withFrame (roundedFrame x y d up)) Inv32Bodies.Ceil.body = pure (.reverted next err) := by
  let t := table
  let src := r.withFrame (roundedFrame x y d up)
  let outer := src.pushScope
  let root := base r x y d up
  let bit := up && hasRemainder x y d
  let b := boolWord bit
  let q := x*y/d
  let stage1 := Inv32OneArg.store root h0 (boolWord up)
  let stage2 := Inv32OneArg.store stage1 h1 b
  let stage3 := stage2.declareLocal h3 (.word b)
  let final := Inv32OneArg.store stage3 h2 q
  have bb : b<R := by dsimp only [b]; cases bit <;> decide
  have z1 := Inv32Hoist.zeroBool (n+29) t c root h0
  have f1 := firstStepAt t roundsLinked (n+24) c r x y d up
  have z2 := Inv32FloorStart.zero (n+29) t c stage1 h1
  have f2 := secondStepAt t uintLinked (n+21) c r x y d up hx hy hd hp
  have casted := Inv32Hoist.declEval (n+29) t c stage2 h3 .uint256 Inv32CeilBody.flagExpr.core b
    (evalFormula Inv32CeilBody.flagExpr c stage2 b (by decide)
      (by cases h : bit <;> change _ = some (boolWord bit) <;>
          simp only [h] <;> dsimp [stage2,stage1,b] <;> rw [h] <;> cases c.checked <;> rfl))
    (by rw [Ty.coerceValue?])
  have z3 := Inv32FloorStart.zero (n+29) t c stage3 h2
  have inputs : Inv32FloorHoist.Inputs c stage3 h2 (Inv32CeilBody.w "x") (Inv32CeilBody.w "y")
        (Inv32CeilBody.w "denominator") x y d :=
    ⟨Inv32Guards.clean _ _ _ _ _ hx (Inv32Guards.readWord _ _ _ _ _ rfl),
     Inv32Guards.clean _ _ _ _ _ hy (Inv32Guards.readWord _ _ _ _ _ rfl),
     Inv32Guards.clean _ _ _ _ _ hd (Inv32Guards.readWord _ _ _ _ _ rfl)⟩
  have tail : ∃ next err, Stmt.evalList (n+30) t c (Inv32OneArg.store stage3 h2 0)
      [Inv32CeilBody.floor,Inv32CeilAdd.ret] = pure (.reverted next err) := by
    by_cases qb : q<R
    · have f := Inv32FloorHoist.successAt t productLinked floorLinked (n+15) c stage3 h2 _ _ _ _ _ _
        hx hy hd hp qb inputs (by decide) (by decide) (by decide) (by decide)
      have exit := Inv32CeilAdd.bad (n+29) t c final q b qb bb over ch rfl rfl
      exact ⟨final,.overflow,(Inv32FloorStart.seqStep _ _ _ _ _ _ _ f).trans
        (Inv32Revert.stop _ _ _ _ _ _ [] _ exit)⟩
    · obtain ⟨next,err,f⟩ := floorHoistOverflow t rejectionLinks (n+5) c stage3 h2 _ _ _ x y d
        hx hy hd hp (Nat.le_of_not_gt qb) inputs
      exact ⟨next,err,Inv32Revert.stop _ _ _ _ _ _ _ _ f⟩
  obtain ⟨next,err,tail⟩ := tail
  have inside : Stmt.evalList (n+30) t c outer.pushScope ss = pure (.reverted next err) := by
    rw [Inv32CeilBody.shape]
    exact (Inv32FloorStart.seqStep _ _ _ _ _ _ _ z1).trans ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ f1).trans
      ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ z2).trans ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ f2).trans
      ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ casted).trans ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ z3).trans tail)))))
  have body := Inv32Revert.blockRevert _ t c outer next ss err inside
  have a := cleanParamExec (n+30) t c outer "x" x hx rfl (by dsimp [outer,src,roundedFrame]; write_param)
  have b' := cleanParamExec (n+30) t c outer "y" y hy rfl (by dsimp [outer,src,roundedFrame]; write_param)
  have e := cleanParamExec (n+30) t c outer "denominator" d hd rfl (by dsimp [outer,src,roundedFrame]; write_param)
  have sk : Stmt.eval (n+31) t c outer .skip = pure (.normal outer) := by rw [Stmt.eval]
  refine ⟨next.popScope.popScope,err,?_⟩
  apply Inv32Revert.blockRevert
  exact (Inv32FloorStart.seqStep _ _ _ _ _ _ _ a).trans ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ b').trans
    ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ e).trans ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ sk).trans
    ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ sk).trans (Inv32Revert.stop _ _ _ _ _ _ [] _ body)))))

/-- The call enters checked Math even if its caller is unchecked. -/
theorem roundedCallOverflow (table : FunctionTable) (links : MathLinked table)
    (rejectionLinks : Inv32Rejection.Links table) (n : Nat) (c : Context) (r : Runtime) (a b den mode : String)
    (targets : List String) (x y d : Nat) (up : Bool) (hx : x<R) (hy : y<R) (hd : d<R)
    (hp : 0<d) (over : R≤RoundedMulDiv.rounded x y d up)
    (X : r.lookupLocal? a = some (.word x)) (Y : r.lookupLocal? b = some (.word y))
    (D : r.lookupLocal? den = some (.word d)) (U : r.lookupLocal? mode = some (.word (boolWord up))) :
    ∃ next err, Stmt.eval (n+33) table c r
      (.internalCall targets Inv32Bodies.Ceil.key [.var a,.var b,.var den,.var mode]) =
      pure (.reverted next err) := by
  obtain ⟨productLinked,floorLinked,roundsLinked,uintLinked,roundedLinked⟩ := links
  obtain ⟨fn,found,ps,rs,body⟩ := roundedLinked
  let empty := {r with locals := []}
  let src := empty.withFrame (roundedFrame x y d up)
  have enter : internalCallEnter? fn [.word x,.word y,.word d,.word (boolWord up)] r =
      some (src,r.locals) := by
    unfold internalCallEnter? InternalFunction.initialFrame? InternalFunction.returnDefaultBindings
    rw [ps,rs]
    simp [Inv32Library.decl,BindingDecl.bindArgsRef?,BindingDecl.bindArgRef?,BindingDecl.bindArg?,
      BindingDecl.defaultBinding,Ty.coerceValue?,Ty.defaultValue,roundedFrame,src,empty,Runtime.withFrame]
  obtain ⟨next,err,ev⟩ := roundedOverflow table rejectionLinks productLinked floorLinked roundsLinked uintLinked n {c with checked := true} empty x y d up hx hy hd hp rfl over
  rw [← body] at ev
  exact ⟨next,err,Inv32Internal.call _ _ _ _ _ _ _ _ _ _ _ _ _
    (Inv32CeilCall.args4 _ _ _ _ _ _ _ _ _ _ X Y D U) found enter ev⟩

theorem roundedFits (table : FunctionTable) (links : MathLinked table)
    (rejectionLinks : Inv32Rejection.Links table) (n : Nat) (c : Context) (r : Runtime) (a b den mode : String)
    (targets : List String) (x y d : Nat) (up : Bool) (hx : x<R) (hy : y<R) (hd : d<R)
    (hp : 0<d)
    (X : r.lookupLocal? a = some (.word x)) (Y : r.lookupLocal? b = some (.word y))
    (D : r.lookupLocal? den = some (.word d)) (U : r.lookupLocal? mode = some (.word (boolWord up)))
    (trace : EvmCompiler.Simulation.Interaction.Transcript) (result : Result)
    (run : EvmCompiler.Simulation.Interaction.Executes
      (Stmt.eval (n+33) table c r
        (.internalCall targets Inv32Bodies.Ceil.key [.var a,.var b,.var den,.var mode])) trace (.ok result))
    (normal : ∀ mid err, result ≠ .reverted mid err) :
    RoundedMulDiv.rounded x y d up<R := by
  by_contra bad
  obtain ⟨next,err,ev⟩ := roundedCallOverflow table links rejectionLinks n c r a b den mode targets x y d up hx hy hd hp
    (Nat.le_of_not_gt bad) X Y D U
  rw [ev] at run
  cases run
  exact normal next err rfl

/-- The ordered return witness below uses the frame actually entered by the
linked whole call, including its default named return slot. -/
theorem rounded_entry_frame (table runtime x y d up) (links : MathLinked table) :
    ∃ fn, table.lookup? Inv32Bodies.Ceil.key = some fn ∧ fn.body = Inv32Bodies.Ceil.body ∧
      internalCallEnter? fn [.word x,.word y,.word d,.word (boolWord up)] runtime =
        some (({runtime with locals := []}).withFrame (roundedFrame x y d up),runtime.locals) := by
  obtain ⟨_,_,_,_,fn,found,ps,rs,body⟩ := links
  refine ⟨fn,found,body,?_⟩
  unfold internalCallEnter? InternalFunction.initialFrame? InternalFunction.returnDefaultBindings
  rw [ps,rs]
  simp [Inv32Library.decl,BindingDecl.bindArgsRef?,BindingDecl.bindArgRef?,BindingDecl.bindArg?,
    BindingDecl.defaultBinding,Ty.coerceValue?,Ty.defaultValue,roundedFrame,Runtime.withFrame]

/-- A normally returning whole call rules out every overflow branch. The input
reads and concrete rejection-helper links remain explicit; neither output value
nor fit is assumed. Fuel refinement preserves this execution's transcript. -/
theorem successful_rounded_call (fuel table context runtime a b den mode targets x y d up trace after)
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (hx : x<R) (hy : y<R) (hd : d<R) (hp : 0<d)
    (X : runtime.lookupLocal? a = some (.word x))
    (Y : runtime.lookupLocal? b = some (.word y))
    (D : runtime.lookupLocal? den = some (.word d))
    (U : runtime.lookupLocal? mode = some (.word (boolWord up)))
    (nonempty : targets.isEmpty = false)
    (run : Interaction.Executes (Stmt.eval fuel table context runtime
      (.internalCall targets Inv32Bodies.Ceil.key [.var a,.var b,.var den,.var mode]))
      trace (.ok (.normal after))) :
    RoundedMulDiv.rounded x y d up < R ∧ trace = [] ∧
      runtime.assignNamedValuesRef? targets [.word (RoundedMulDiv.rounded x y d up)] = some after := by
  have lifted := Inv48.MainFuel.replay (show fuel ≤ fuel+33 by omega) _ _ _ _ _ _ run
  have fits := roundedFits table links rejectionLinks fuel context runtime a b den mode targets
    x y d up hx hy hd hp X Y D U trace (.normal after) lifted
    (by intro mid err denied; cases denied)
  obtain ⟨product,floor,rounds,uint,rounded⟩ := links
  rw [RoundedMulDiv.roundedCall product floor rounds uint rounded (fuel+15) context runtime
    a b den mode targets x y d up hx hy hd hp fits X Y D U] at lifted
  obtain ⟨empty,assigned⟩ := assign_normal_writeback _ _ _ _ _ nonempty lifted
  exact ⟨fits,empty,assigned⟩

/-- The production specialization removes the previous ceiling-fit premise. -/
theorem successful_ceiling_call (fuel table context runtime x y trace after)
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (hx : x<R) (hy : y<R)
    (X : runtime.lookupLocal? "_ic_arg_0" = some (.word x))
    (Y : runtime.lookupLocal? "_ic_arg_1" = some (.word y))
    (D : runtime.lookupLocal? "_ic_arg_2" = some (.word (10^18)))
    (U : runtime.lookupLocal? "_ic_arg_3" = some (.word 1))
    (run : Interaction.Executes (Stmt.eval fuel table context runtime
      (.internalCall pinnedTargets pinnedMathKey pinnedArguments)) trace (.ok (.normal after))) :
    Inv03.ceilQuot (x*y) (10^18) < R ∧ trace = [] ∧
      runtime.assignNamedValuesRef? pinnedTargets
        [.word (Inv03.ceilQuot (x*y) (10^18))] = some after := by
  have result := successful_rounded_call fuel table context runtime "_ic_arg_0" "_ic_arg_1"
    "_ic_arg_2" "_ic_arg_3" pinnedTargets x y (10^18) true trace after links rejectionLinks
    hx hy (by decide) (by decide) X Y D U (by decide) run
  rwa [RoundedMulDiv.roundedCeil _ _ _ (by decide)] at result

/-- The selected leaf carries the quotient and the increment for every mode
and remainder branch. Its ordered prefix starts in the actual framed callee's
inner scope. Success of the whole call supplies fit, not a numeric-output premise. -/
theorem successful_rounded_return (fuel table context runtime a b den mode targets x y d up trace after)
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (hx : x<R) (hy : y<R) (hd : d<R) (hp : 0<d)
    (X : runtime.lookupLocal? a = some (.word x))
    (Y : runtime.lookupLocal? b = some (.word y))
    (D : runtime.lookupLocal? den = some (.word d))
    (U : runtime.lookupLocal? mode = some (.word (boolWord up)))
    (nonempty : targets.isEmpty = false)
    (run : Interaction.Executes (Stmt.eval fuel table context runtime
      (.internalCall targets Inv32Bodies.Ceil.key [.var a,.var b,.var den,.var mode]))
      trace (.ok (.normal after))) :
    let empty := {runtime with locals := []}
    let c := {context with checked := true}
    let q := x*y/d
    let b := boolWord (up && hasRemainder x y d)
    ∃ leaf,
      Ordered (fuel+30) table c (base empty x y d up) (ss.take 7) [] leaf ∧
      leaf.lookupLocal? h2 = some (.word q) ∧ leaf.lookupLocal? h3 = some (.word b) ∧
      q < R ∧ b < R ∧ q+b < R ∧
      Interaction.Executes (Stmt.eval (fuel+30) table c leaf Inv32CeilAdd.ret)
        [] (.ok (.returned leaf [.word (q+b)])) ∧
      runtime.assignNamedValuesRef? targets [.word (q+b)] = some after ∧
      Interaction.Executes (Stmt.eval (fuel+32) table c
        (empty.withFrame (roundedFrame x y d up)) Inv32Bodies.Ceil.body) []
        (.ok (.returned (empty.withFrame (roundedFrame x y d up)) [.word (q+b)])) := by
  have success := successful_rounded_call fuel table context runtime a b den mode targets
    x y d up trace after links rejectionLinks hx hy hd hp X Y D U nonempty run
  obtain ⟨productLinked,floorLinked,roundsLinked,uintLinked,_⟩ := links
  let n := fuel
  let c := {context with checked := true}
  let r := {runtime with locals := []}
  let t := table
  let root := base r x y d up
  let bit := up && hasRemainder x y d
  let b := boolWord bit
  let q := x*y/d
  let stage1 := Inv32OneArg.store root h0 (boolWord up)
  let stage2 := Inv32OneArg.store stage1 h1 b
  let stage3 := stage2.declareLocal h3 (.word b)
  let final := Inv32OneArg.store stage3 h2 q
  have qb : q<R := lt_of_le_of_lt (Nat.le_add_right q b) success.1
  have bb : b<R := by dsimp only [b]; cases bit <;> decide
  have z1 := Inv32Hoist.zeroBool (n+29) t c root h0
  have f1 := firstStepAt t roundsLinked (n+24) c r x y d up
  have z2 := Inv32FloorStart.zero (n+29) t c stage1 h1
  have f2 := secondStepAt t uintLinked (n+21) c r x y d up hx hy hd hp
  have casted := Inv32Hoist.declEval (n+29) t c stage2 h3 .uint256 Inv32CeilBody.flagExpr.core b
    (evalFormula Inv32CeilBody.flagExpr c stage2 b (by decide)
      (by cases h : bit <;> change _ = some (boolWord bit) <;>
          simp only [h] <;> dsimp [stage2,stage1,b] <;> rw [h] <;> cases c.checked <;> rfl))
    (by rw [Ty.coerceValue?])
  have z3 := Inv32FloorStart.zero (n+29) t c stage3 h2
  have inputs : Inv32FloorHoist.Inputs c stage3 h2 (Inv32CeilBody.w "x") (Inv32CeilBody.w "y")
        (Inv32CeilBody.w "denominator") x y d :=
    ⟨Inv32Guards.clean _ _ _ _ _ hx (Inv32Guards.readWord _ _ _ _ _ rfl),
     Inv32Guards.clean _ _ _ _ _ hy (Inv32Guards.readWord _ _ _ _ _ rfl),
     Inv32Guards.clean _ _ _ _ _ hd (Inv32Guards.readWord _ _ _ _ _ rfl)⟩
  have f := Inv32FloorHoist.successAt t productLinked floorLinked (n+15) c stage3 h2 _ _ _ _ _ _
    hx hy hd hp qb inputs (by decide) (by decide) (by decide) (by decide)
  have orderedPrelude : Ordered (n+30) t c root (ss.take 7) [] final := by
    apply ordered_of_normal
    have prelude : Stmt.evalList (n+30) t c root (ss.take 7) = pure (.normal final) := by
      rw [Inv32CeilBody.shape]
      change Stmt.evalList (n+30) t c root
        [.varDecl .bool h0 none, first, .varDecl .uint256 h1 none, second,
         .varDecl .uint256 h3 (some Inv32CeilBody.flagExpr.core),
         .varDecl .uint256 h2 none, Inv32CeilBody.floor] = _
      exact (Inv32FloorStart.seqStep _ _ _ _ _ _ _ z1).trans
        ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ f1).trans
        ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ z2).trans
        ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ f2).trans
        ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ casted).trans
        ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ z3).trans
        ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ f).trans (by rw [Stmt.evalList])))))))
    rw [prelude]
    exact .done _
  have fits : q+b<R := success.1
  have exit := Inv32CeilAdd.good (n+29) t c final q b qb bb fits rfl rfl rfl
  let src := r.withFrame (roundedFrame x y d up)
  let outer := src.pushScope
  have innerList : Stmt.evalList (n+30) t c root ss = pure (.returned final [.word (q+b)]) := by
    rw [Inv32CeilBody.shape]
    exact (Inv32FloorStart.seqStep _ _ _ _ _ _ _ z1).trans
      ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ f1).trans
      ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ z2).trans
      ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ f2).trans
      ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ casted).trans
      ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ z3).trans
      ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ f).trans (stop _ _ _ _ _ _ [] _ exit)))))))
  have innerBody : Stmt.eval (n+31) t c outer (.block ss) =
      pure (.returned outer [.word (q+b)]) := by
    apply blockReturned _ _ _ _ final
    exact innerList
  have a := cleanParamExec (n+30) t c outer "x" x hx rfl (by dsimp [outer,src,roundedFrame]; write_param)
  have b' := cleanParamExec (n+30) t c outer "y" y hy rfl (by dsimp [outer,src,roundedFrame]; write_param)
  have e := cleanParamExec (n+30) t c outer "denominator" d hd rfl (by dsimp [outer,src,roundedFrame]; write_param)
  have sk : Stmt.eval (n+31) t c outer .skip = pure (.normal outer) := by rw [Stmt.eval]
  have whole : Stmt.eval (n+32) t c src Inv32Bodies.Ceil.body =
      pure (.returned src [.word (q+b)]) := by
    apply blockReturned _ _ _ _ outer
    exact (Inv32FloorStart.seqStep _ _ _ _ _ _ _ a).trans
      ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ b').trans
      ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ e).trans
      ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ sk).trans
      ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ sk).trans (stop _ _ _ _ _ _ [] _ innerBody)))))
  exact ⟨final,orderedPrelude,rfl,rfl,qb,bb,fits,
    (by rw [exit]; exact .done _),success.2.2,(by rw [whole]; exact .done _)⟩

/-- The ceiling call recovered from this normally completing quote supplies
its own output-fit proof. Canonical operands and intervening field preservation
are deliberately not inferred from the executable site gate. -/
theorem quote_successful_ceiling_checkpoint (n table context runtime body trace final x y)
    (sites : currentSites body = true)
    (run : Interaction.Executes (Stmt.eval (n+22) table context runtime body)
      trace (.ok (.normal final)))
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (hx : x<R) (hy : y<R)
    (X : (recoverCeiling n table context runtime body trace final sites run).before.lookupLocal?
      "_ic_arg_0" = some (.word x))
    (Y : (recoverCeiling n table context runtime body trace final sites run).before.lookupLocal?
      "_ic_arg_1" = some (.word y))
    (D : (recoverCeiling n table context runtime body trace final sites run).before.lookupLocal?
      "_ic_arg_2" = some (.word (10^18)))
    (U : (recoverCeiling n table context runtime body trace final sites run).before.lookupLocal?
      "_ic_arg_3" = some (.word 1)) :
    let call := recoverCeiling n table context runtime body trace final sites run
    Inv03.ceilQuot (x*y) (10^18) < R ∧ call.checkpoint = [] ∧
      call.before.assignNamedValuesRef? pinnedTargets
        [.word (Inv03.ceilQuot (x*y) (10^18))] = some call.after := by
  exact successful_ceiling_call _ _ _ _ _ _ _ _ links rejectionLinks hx hy X Y D U
    (recoverCeiling n table context runtime body trace final sites run).run

/-- Funding composition uses the recovered call's result and derived fit.
Canonical operand identity and preservation into the REP guard are explicit
read obligations; this theorem does not discharge either world correspondence. -/
theorem quote_successful_ceiling_funding (n table context runtime body trace final
    floor minimumRep price supplied)
    (linked : CurrentQuoteBody table body) (sites : currentSites body = true)
    (run : Interaction.Executes (Stmt.eval (n+22) table context runtime body)
      trace (.ok (.normal final)))
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (hx : supplied<R) (hy : price<R) (positive : 0<price)
    (X : (recoverCeiling n table context runtime body trace final sites run).before.lookupLocal?
      "_ic_arg_0" = some (.word supplied))
    (Y : (recoverCeiling n table context runtime body trace final sites run).before.lookupLocal?
      "_ic_arg_1" = some (.word price))
    (D : (recoverCeiling n table context runtime body trace final sites run).before.lookupLocal?
      "_ic_arg_2" = some (.word (10^18)))
    (U : (recoverCeiling n table context runtime body trace final sites run).before.lookupLocal?
      "_ic_arg_3" = some (.word 1))
    (canonicalMinimumReads : AuthenticatesBound context
      (recoverGuard minimumPath (n+22) table context runtime body trace final pinnedMinimumCond
        (some "Report funding below minimum") (pinned_guard_sites body sites).1 run).before
      pinnedMinimumCond (Inv48.minimum floor minimumRep price) supplied)
    (returnedRepFieldReads : AuthenticatesBound context
      (recoverGuard repWidthPath (n+22) table context runtime body trace final pinnedRepCond
        (some "REP report exceeds uint128") (pinned_guard_sites body sites).2 run).before
      pinnedRepCond (Inv03.ceilQuot (supplied*price) (10^18)) (2^128-1)) :
    CurrentQuoteBody table body ∧ floor ≤ supplied ∧
      minimumRep ≤ Inv03.ceilQuot (supplied*price) (10^18) ∧
      supplied*price ≤ (2^128-1)*10^18 ∧
      Inv03.ceilQuot (supplied*price) (10^18) < R := by
  have observed := quote_successful_ceiling_checkpoint _ _ _ _ _ _ _ _ _
    sites run links rejectionLinks hx hy X Y D U
  obtain ⟨bodyLink,floorBound,repBound,budget⟩ := pinned_quote_funding (n+22) table context runtime body trace final
    floor minimumRep price supplied (Inv03.ceilQuot (supplied*price) (10^18))
    linked sites run positive canonicalMinimumReads returnedRepFieldReads rfl
  exact ⟨bodyLink,floorBound,repBound,budget,observed.1⟩

#print axioms floorHoistOverflow
#print axioms roundedOverflow
#print axioms roundedCallOverflow
#print axioms rounded_entry_frame
#print axioms roundedFits
#print axioms successful_rounded_call
#print axioms successful_rounded_return
#print axioms quote_successful_ceiling_funding
#print axioms quote_successful_ceiling_checkpoint
#print axioms successful_ceiling_call
end Inv48.MainExecution
