; Run z3 economics.smt2. Every query must return unsat.
; These are arithmetic lemmas over mathematical integers, assuming valid inputs
; and successful contract arithmetic. They do not model calls or token transfers.
(set-logic QF_NIA)
(declare-const x Int)
(declare-const y Int)
(declare-const factor Int)
(declare-const dx Int)
(declare-const dy Int)
; Successful YES/NO swaps in either direction. The effective input factor is
; 10000 minus the fee in basis points. Fees stay in the pair.
(assert (and (> x 0) (> y 0) (> factor 0) (<= factor 10000) (> dx 0) (> dy 0) (< dy y)))
(define-fun productFalls () Bool (< (* (+ x dx) (- y dy)) (* x y)))
(push)
(assert (= dy (div (* y dx factor) (+ (* x 10000) (* dx factor)))))
(assert productFalls)
(check-sat)
(pop)
(push)
(define-fun denominator () Int (* (- y dy) factor))
(assert (= dx (div (+ (* x dy 10000) (- denominator 1)) denominator)))
(assert productFalls)
(check-sat)
(pop)

; Reserve the resolution fee before scheduling the holding fee. A normalized
; stream can spend only its remaining budget. If the reserve already exceeds
; the budget, no additional charge can be scheduled.
(declare-const principal Int)
(declare-const annualBps Int)
(declare-const period Int)
(declare-const budget Int)
(define-fun yearBps () Int (* 10000 365 86400))
(define-fun charge ((seconds Int)) Int (div (+ (* principal annualBps seconds) (- yearBps 1)) yearBps))
(define-fun reserve () Int (charge period))
(define-fun spendable () Int (ite (> budget reserve) (- budget reserve) 0))
(push)
(assert (and (>= principal 0) (<= 0 annualBps) (<= annualBps 10000) (>= period 0) (>= budget 0)))
(assert (not (and (<= 0 spendable) (<= spendable budget) (<= reserve (* period (charge 1))) (= (+ spendable (ite (< budget reserve) budget reserve)) budget))))
(check-sat)
(pop)
