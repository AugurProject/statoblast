import Rep039SignedSelector
import Rep039CancelProved
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.SignedSelector
open Inv39 Inv39.Auth Rep039.Auth
private def signer : Nat := 721457446580647751014191829380889690493307935711
private def context (sender time sent chain self : Nat) :=
  {model.core.context with sender:=sender,self:=self,value:=sent,blockEnv:={model.core.context.blockEnv with chainid:=chain,timestamp:=time}}
private def seed :=
  let base := ((((State.empty.storeSlot theoretical.slot 200).storeSlot circulating.slot 100).storeSlot (balanceSlot signer) 100).storeSlot 42 123).storeTransientSlot 42 777
  base.storeStorageBytesAt 3 [82,101,112,117,116,97,116,105,111,110]
private def snapshot (tag : Nat) (s : State) : List Nat :=
  [tag,s.loadSlot theoretical.slot,s.loadSlot circulating.slot,s.loadSlot (balanceSlot signer),s.loadSlot (balanceSlot 2),
    s.loadSlot (flagSlot signer 123),s.loadSlot (flagSlot signer 124),s.loadSlot (flagSlot signer 125),
    s.loadSlot (flagSlot signer 126),s.loadSlot (flagSlot signer 127),s.loadSlot (flagSlot signer 128),s.loadSlot (flagSlot signer 129),
    s.loadSlot (nonceSlot signer),s.loadSlot (Rep039.Allowance.slot signer 3),s.loadSlot 42,s.loadTransientSlot 42,s.events.length]
private def observe (tree : Option (SolI CallResult)) : Option (List Nat) := do
  let tree ← tree
  match SolI.runWith [] tree with
  | .ok (.returned s []) => some (snapshot 0 s)
  | .ok (.reverted s (.error "ERC3009 authorization not yet valid")) => some (snapshot 1 s)
  | .ok (.reverted s (.error "ERC3009 authorization expired")) => some (snapshot 2 s)
  | .ok (.reverted s (.error "ERC3009 authorization already used")) => some (snapshot 3 s)
  | .ok (.reverted s (.error "ERC3009 caller must be the recipient")) => some (snapshot 4 s)
  | .ok (.reverted s (.error "ERC3009 invalid signer")) => some (snapshot 5 s)
  | .ok (.reverted s (.error "Authorization signature has invalid s")) => some (snapshot 6 s)
  | .ok (.reverted s (.error "Authorization signature has invalid v")) => some (snapshot 7 s)
  | .ok (.reverted s .empty) => some (snapshot 8 s)
  | .ok (.reverted s (.error "ERC20 transfer amount exceeds sender balance")) => some (snapshot 9 s)
  | .ok (.reverted s (.error "ERC20 transfer receiver must not be the zero address")) => some (snapshot 10 s)
  | _ => none
private def transfer : Payment := ⟨signer,2,7,99,101,123,28,88949016547322130259654751253002044120467123596158982557933378977520950924269,22221592531638419196808282730087967603034987333769318038606931593658295515011⟩
private def receive : Payment := ⟨signer,2,7,99,101,125,27,44585687988673854047441906631840786784911523918072901169521607722819007943819,45145162822594133368649197462022096103684831549799512879405265757735819685482⟩
private def low : Payment := ⟨signer,2,101,99,101,124,27,98788500589805507094558444570376465712412507142801222769238461953588250790374,3923171532606940789637923626671134292684021861364307102423120314188674455889⟩
private def zeroTo : Payment := ⟨signer,0,7,99,101,126,27,62599550493488409707602734917550483666723419484951895400477393609199060142738,691583474000476672528304809935723392931978472681971156809131172220315724743⟩
private def self : Payment := ⟨signer,signer,7,99,101,127,28,111883861166256245557900291328075265397038693722433546635003527497812716544728,26827703501151480281935856024010089403929169198348100867065096901815503120132⟩
private def maximum : Payment := ⟨signer,2,(R-1),99,101,128,27,34113899662267475220424819679147454447322520311918801053343485447884315625580,45610376324162021266860294036617592219233434024877795422320073568968649708686⟩
private def zero : Payment := ⟨signer,2,0,99,101,129,27,57811640243897330625348260664887663780142703221075542571212822406584502783965,34776152200832202323488981336658884030759640733773428623335671628916777047179⟩
private def invoke (s : State) (receive_ : Bool) (p : Payment) (sender := 3) (time := 100) (sent := 0) (chain := 1) (self := 4) :=
  model.callTargetWithContextTree 50000 (.selector (selector receive_)) (context sender time sent chain self) s (signedArgs p)
private def replay (receive_ : Bool) (p : Payment) (sender : Nat) : Option (List Nat) := do
  let tree ← invoke seed receive_ p sender
  let .ok (.returned post []) := SolI.runWith [] tree | none
  observe (invoke post receive_ p sender)
private def cancel (s : State) :=
  model.callTargetWithContextTree 50000 (.selector Rep039.CancelSelector.selector) (context 3 100 0 1 4) s
    (cancelArgs signer 123 27 2223422526329625776952104772034686097279556717370391755982189565545469934542 12158744560163448431066056473363762742042370478519810736990602388329924412608)
private def canceledTransfer : Option (List Nat) := do
  let tree ← cancel seed
  let .ok (.returned post []) := SolI.runWith [] tree | none
  observe (invoke post false transfer)
private def transferredCancel : Option (List Nat) := do
  let tree ← invoke seed false transfer
  let .ok (.returned post []) := SolI.runWith [] tree | none
  observe (cancel post)

set_option maxHeartbeats 0 in
/-- Actual signed selectors retain strict windows, recipient binding and atomic flag/event rollback. -/
theorem fixtures :
    [observe (invoke seed false transfer),
      replay false transfer 3,
      observe (invoke seed true receive 2),
      observe (invoke seed true receive 3),
      observe (invoke seed false transfer 3 99),
      observe (invoke seed false transfer 3 101),
      observe (invoke (seed.storeSlot (flagSlot signer 123) 1) false {transfer with v:=0}),
      observe (invoke (seed.storeSlot (flagSlot signer 123) 1) false transfer 3 101),
      observe (invoke seed false {transfer with to_:=3}),
      observe (invoke seed false {transfer with value:=8}),
      observe (invoke seed false {transfer with v:=0}),
      observe (invoke seed false {transfer with s:=R-1}),
      observe (invoke seed false transfer 3 100 0 2),
      observe (invoke seed false transfer 3 100 0 1 5),
      observe (invoke seed false transfer 3 100 1),
      observe (invoke seed false low),
      observe (invoke seed false zeroTo),
      observe (invoke seed false self),
      observe (invoke seed false maximum),
      observe (invoke seed false zero),
      observe (invoke seed true transfer 2),
      canceledTransfer,
      transferredCancel,
      replay true receive 2]=
    [some [0,200,100,93,7,1,0,0,0,0,0,0,0,0,123,777,2],
      some [3,200,100,93,7,1,0,0,0,0,0,0,0,0,123,777,2],
      some [0,200,100,93,7,0,0,1,0,0,0,0,0,0,123,777,2],
      some [4,200,100,100,0,0,0,0,0,0,0,0,0,0,123,777,0],
      some [1,200,100,100,0,0,0,0,0,0,0,0,0,0,123,777,0],
      some [2,200,100,100,0,0,0,0,0,0,0,0,0,0,123,777,0],
      some [3,200,100,100,0,1,0,0,0,0,0,0,0,0,123,777,0],
      some [2,200,100,100,0,1,0,0,0,0,0,0,0,0,123,777,0],
      some [5,200,100,100,0,0,0,0,0,0,0,0,0,0,123,777,0],
      some [5,200,100,100,0,0,0,0,0,0,0,0,0,0,123,777,0],
      some [7,200,100,100,0,0,0,0,0,0,0,0,0,0,123,777,0],
      some [6,200,100,100,0,0,0,0,0,0,0,0,0,0,123,777,0],
      some [5,200,100,100,0,0,0,0,0,0,0,0,0,0,123,777,0],
      some [5,200,100,100,0,0,0,0,0,0,0,0,0,0,123,777,0],
      some [8,200,100,100,0,0,0,0,0,0,0,0,0,0,123,777,0],
      some [9,200,100,100,0,0,0,0,0,0,0,0,0,0,123,777,0],
      some [10,200,100,100,0,0,0,0,0,0,0,0,0,0,123,777,0],
      some [0,200,100,100,0,0,0,0,0,1,0,0,0,0,123,777,2],
      some [9,200,100,100,0,0,0,0,0,0,0,0,0,0,123,777,0],
      some [0,200,100,100,0,0,0,0,0,0,0,1,0,0,123,777,2],
      some [5,200,100,100,0,0,0,0,0,0,0,0,0,0,123,777,0],
      some [3,200,100,100,0,1,0,0,0,0,0,0,0,0,123,777,1],
      some [3,200,100,93,7,1,0,0,0,0,0,0,0,0,123,777,2],
      some [3,200,100,93,7,0,0,1,0,0,0,0,0,0,123,777,2]] := by native_decide
end Rep039.SignedSelector
