"""Can one lazy update move backing from every short position to every absorber? A prototype with integer arithmetic.

A position is a vector (r, c): REP and commitment. N = multiplier * price is the REP that one unit of commitment needs.
Two trees order positions by r / c: `plain` and `absorb` (owners who opted in). A leak step applies one linear map to
each group. Every map keeps the order of r / c, so nothing is moved between tree nodes:

  short, r > g*N*c   r' = r - g*x*(N*c - r)      c' = c - x*(N*c - r)/N       x = (1-s)/(1-g)
  short, r <= g*N*c  r' = s*r                    c' = s*c
  absorbers above h  r' = r + dR*z/Z             c' = c + dC*z/Z              z = r - h*N*c, Z = sum of z

A treap stands in for the contract's AVL tree. A pending map is a 2x2 matrix plus a fee rate per unit of r and of c.
`Naive` applies the same steps to every position with 60 digits and is the reference.
"""
import random
from decimal import Decimal as D, getcontext

getcontext().prec = 60
ONE = 10**27                                  # fixed point of matrix entries
W = 10**18                                    # token units
G, H = (1, 10), (3, 2)                      # bounty g, absorber floor h
visits = 0


class Node:
    __slots__ = 'id r c f pri left right R C n tag'.split()

    def __init__(self, id, r, c):
        self.id, self.r, self.c, self.f, self.pri = id, r, c, 0, random.random()
        self.left = self.right = self.tag = None
        self.R, self.C, self.n = r, c, 1


def compose(new, old):
    """new after old. A map is (a, b, p, q, u, v): r'=ar+bc, c'=pr+qc, fee += ur+vc."""
    if old is None: return new
    a, b, p, q, u, v = new; A, B, P, Q, U, V = old
    return ((a*A + b*P)//ONE, (a*B + b*Q)//ONE, (p*A + q*P)//ONE, (p*B + q*Q)//ONE, U + (u*A + v*P)//ONE, V + (u*B + v*Q)//ONE)


def apply(t, m):
    if t is None: return
    a, b, p, q, u, v = m
    t.f += max(0, (u*t.r + v*t.c)//ONE)
    t.r, t.c = max(0, (a*t.r + b*t.c)//ONE), max(0, (p*t.r + q*t.c)//ONE)
    t.R, t.C = max(0, (a*t.R + b*t.C)//ONE), max(0, (p*t.R + q*t.C)//ONE)
    t.tag = compose(m, t.tag)


def push(t):
    if t.tag: apply(t.left, t.tag); apply(t.right, t.tag); t.tag = None


def pull(t):
    l, r = t.left, t.right
    t.R = t.r + (l.R if l else 0) + (r.R if r else 0)
    t.C = t.c + (l.C if l else 0) + (r.C if r else 0)
    t.n = 1 + (l.n if l else 0) + (r.n if r else 0)
    return t


def split(t, below):
    """(positions for which below(r, c) holds, the rest); below must be monotone in r / c."""
    global visits
    if t is None: return None, None
    visits += 1; push(t)
    if below(t.r, t.c):
        a, b = split(t.right, below); t.right = a; return pull(t), b
    a, b = split(t.left, below); t.left = b; return a, pull(t)


def merge(a, b):
    global visits
    if a is None or b is None: return a or b
    visits += 1
    if a.pri > b.pri: push(a); a.right = merge(a.right, b); return pull(a)
    push(b); b.left = merge(a, b.left); return pull(b)


def insert(t, node):
    a, b = split(t, lambda r, c: r*node.c < node.r*c)
    return merge(merge(a, node), b)


def walk(t):
    if t: push(t); yield from walk(t.left); yield t; yield from walk(t.right)


R = lambda t: t.R if t else 0
C = lambda t: t.C if t else 0


def short_maps(N, one_minus_s):
    """Maps for short positions above and below the line r = g*N*c."""
    g = ONE*G[0]//G[1]; s = ONE - one_minus_s
    x = one_minus_s*ONE//(ONE - g); gx = g*x//ONE
    mid = (ONE + gx, -(gx*N//W), x*W//N, ONE - x, 0, 0)
    low = (s, 0, 0, s, 0, 0)
    return mid, low


def absorber_map(N, z, dR, dC):
    al, be = dR*ONE//z, dC*ONE//z; hN = H[0]*N//H[1]
    return (ONE + al, -(al*hN//W), be, ONE - be*hN//W, 0, 0)


class Pool:
    def __init__(self): self.t = {'plain': None, 'absorb': None}

    def groups(self, N):
        gN, hN = G[0]*N//G[1], H[0]*N//H[1]; out = []
        for k in ('plain', 'absorb'):
            low, rest = split(self.t[k], lambda r, c: r*W <= gN*c)
            mid, ok = split(rest, lambda r, c: r*W < N*c)
            near, far = split(ok, lambda r, c: r*W < hN*c) if k == 'absorb' else (ok, None)
            out.append([low, mid, near, far])
        return out

    def join(self, gs):
        for k, (a, b, c, d) in zip(('plain', 'absorb'), gs): self.t[k] = merge(merge(a, b), merge(c, d))

    def covered(self, N):
        gs = self.groups(N); e = sum(C(x[2]) + C(x[3]) + (R(x[0]) + R(x[1]))*W//N for x in gs); self.join(gs); return e

    def fees(self, N, amount):
        gs = self.groups(N); E = sum(C(x[2]) + C(x[3]) + (R(x[0]) + R(x[1]))*W//N for x in gs)
        per_c = amount*ONE//E if E else 0
        for x in gs:
            for t in x[:2]: apply(t, (ONE, 0, 0, ONE, per_c*W//N, 0))
            for t in x[2:]: apply(t, (ONE, 0, 0, ONE, 0, per_c))
        self.join(gs)

    def leak(self, N, want, demand):
        """Move up to the share `want` (scaled by ONE) of all uncovered commitment. Returns the share moved."""
        gs = self.groups(N); far = gs[1][3]; hN = H[0]*N//H[1]
        E = sum(C(x[2]) + C(x[3]) + (R(x[0]) + R(x[1]))*W//N for x in gs)
        CL, RL = sum(C(x[0]) for x in gs), sum(R(x[0]) for x in gs); CM, RM = sum(C(x[1]) for x in gs), sum(R(x[1]) for x in gs)
        unc = CL - RL*W//N + CM - RM*W//N; z = R(far) - hN*C(far)//W if far else 0
        if E >= demand or unc <= 0 or z <= 10**6: self.join(gs); return 0
        # Per unit of (1 - s): commitment and REP that move.
        g1 = G[1] - G[0]; dc = CL + (CM - RM*W//N)*G[1]//g1; dr = RL + (CM*N//W - RM)*G[0]//g1
        o = min(want, (demand - E)*ONE//unc)
        need = hN*dc//W - dr
        if need > 0: o = min(o, z*ONE*999//1000//need)
        mid, low = short_maps(N, o)
        before = R(gs[0][0]) + R(gs[0][1]) + R(gs[1][0]) + R(gs[1][1]), C(gs[0][0]) + C(gs[0][1]) + C(gs[1][0]) + C(gs[1][1])
        for x in gs: apply(x[0], low); apply(x[1], mid)
        after = R(gs[0][0]) + R(gs[0][1]) + R(gs[1][0]) + R(gs[1][1]), C(gs[0][0]) + C(gs[0][1]) + C(gs[1][0]) + C(gs[1][1])
        apply(far, absorber_map(N, z, before[0] - after[0], before[1] - after[1]))
        self.join(gs); return o


class Naive:
    def __init__(self): self.p = {}

    def cov(self, N, r, c): return min(c, r/N)

    def fees(self, N, amount):
        E = sum(self.cov(N, r, c) for r, c, f, k in self.p.values())
        for p in self.p.values(): p[2] += amount*self.cov(N, p[0], p[1])/E

    def leak(self, N, o):
        g = D(G[0])/G[1]; h = D(H[0])/H[1]; x = o/(1 - g); dR = dC = D(0)
        far = [p for p in self.p.values() if p[3] == 'absorb' and p[0] >= h*N*p[1]]; z = [p[0] - h*N*p[1] for p in far]; Z = sum(z)
        for p in self.p.values():
            r, c = p[0], p[1]
            if r >= N*c: continue
            if r <= g*N*c: a, b = r*o, c*o
            else: a, b = g*x*(N*c - r), x*(N*c - r)/N
            p[0] -= a; p[1] -= b; dR += a; dC += b
        for p, q in zip(far, z): p[0] += dR*q/Z; p[1] += dC*q/Z


def run(seed, n, steps):
    global visits
    random.seed(seed); pool, ref = Pool(), Naive(); price = 1.0; worst = D(0); worst_fee = D(0); most = 0; leaks = 0; inv = 0; next_id = 0; crossed = []

    def add():
        nonlocal next_id
        c = int(random.uniform(1, 200)*W); r = int(c*2*price*random.choice([1, 1, 1.05, 1.3, 2, 3])); k = random.choice(['plain', 'absorb'])
        if k == 'absorb' and random.random() < .2: c = 0          # a newcomer that has only REP so far
        next_id += 1; pool.t[k] = insert(pool.t[k], Node(next_id, r, c)); ref.p[next_id] = [D(r), D(c), D(0), k]
    for _ in range(n): add()
    for _ in range(steps):
        old = price; price = min(20, max(.05, price*random.choice([.5, .8, .95, 1, 1.05, 1.25, 2]))); N = int(2*price*W); dN = D(N)/W
        crossed.append(sum((p[0] < p[1]*dN) != (p[0] < p[1]*D(2*old)) for p in ref.p.values()))
        fee = random.randrange(1, 100)*W; pool.fees(N, fee); ref.fees(dN, D(fee))
        for _ in range(3):
            visits = 0; o = pool.leak(N, int(random.uniform(.001, .2)*ONE), int(random.uniform(.5, 1)*(C(pool.t['plain']) + C(pool.t['absorb'])))); most = max(most, visits)
            if o: leaks += 1; ref.leak(dN, D(o)/ONE)
        if random.random() < .5: add()
    for k in pool.t:
        last = None
        for t in walk(pool.t[k]):
            p = ref.p[t.id]; worst = max(worst, abs(t.r - p[0]), abs(t.c - p[1])); worst_fee = max(worst_fee, abs(t.f - p[2]))
            if last and last[0]*t.c > t.r*last[1] and D(last[0]*t.c - t.r*last[1])/(last[0]*t.c) > D(10)**-12: inv += 1
            last = (t.r, t.c)
    lost = sum(p[0] for p in ref.p.values()) - R(pool.t['plain']) - R(pool.t['absorb'])
    return leaks, worst, worst_fee, inv, most, abs(lost), max(crossed)


if __name__ == '__main__':
    print('Owners at the start; about 20 more join during a run. A fifth of the absorbers start without commitment')
    print('owners  leaks  worst error r,c (raw units of 1e-18)  fee error  order errors  REP drift  nodes visited, most  owners crossing at one price, most')
    for n, seeds in ((10, 60), (100, 30), (1000, 6), (10000, 8)):
        rows = [run(s, n, 40) for s in range(seeds)]
        print(f'{n:6} {sum(x[0] for x in rows):6} {max(x[1] for x in rows):37.3g} {max(x[2] for x in rows):10.3g} {sum(x[3] for x in rows):13} {max(x[5] for x in rows):10.3g} {max(x[4] for x in rows):21} {max(x[6] for x in rows):37}')
