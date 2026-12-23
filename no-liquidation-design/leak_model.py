"""Economics of the shortfall leak and of the scarcity bonus: how fast backing returns and what it costs passive owners.

Prices are REP per collateral, 1 at the start. One step is a day. Multiplier 2.
Behaviour is assumed, not measured. `passive` owners never act. Every other owner, and every outsider, requires its own
yearly return on added REP, drawn evenly from RETURNS. A top-up counts the extra fees of a year plus the REP that the
leak would take within HORIZON days if it went on as on the day before. Outsiders either join
with their own healthy commitment, or as absorbers, and choose what pays more. They bring at most INFLOW of the missing REP
per day. Pool.step describes the two leak rules.

BONUS says who gets the scarcity bonus: 'all' covered commitment, up to 1.5 times the normal rate (implemented),
'double': the same up to 2 times, 'healthy': the implemented amount for healthy positions only, capped at BONUS_CAP,
'full': healthy positions get all unearned fees, 'margin': the implemented amount, shared by min(c, r/(MARGIN*N)),
or 'rep': the same amount shared by pledged REP. Section 12 compares them.
"""
import math
import multiprocessing
import random
from model import outcome

HEALTH = (1.05, 1.2, 1.5, 2, 3)               # REP at the start, as a multiple of what the commitment needs
M, H, FEE = 2.0, 1.25, .10                    # multiplier, absorber floor and health of newcomers, holding fee per year
RETURNS, INFLOW, BONUS_CAP, MARGIN = (.05, .35), .02, 3.0, 1.5
BONUS, POT = 'all', 0
RULE, HORIZON, CAP, REFILL, NONE = 'spare', 365, .20, .10, (0,)*5     # leak rule 'spare' or 'steady', see Pool.step


def rates(E, D, X):
    """Fee per covered unit of a short and of a healthy position, as multiples of the normal rate. X: healthy commitment."""
    if E >= D: return D/E, D/E
    k = E/D
    if BONUS == 'all': return 1 + (1 - k)/2, 1 + (1 - k)/2
    if BONUS == 'double': return 2 - k, 2 - k
    extra = D - E if BONUS == 'full' else E*(1 - k)/2
    return 1, (min(BONUS_CAP, 1 + extra/X) if BONUS == 'healthy' else 1 + extra/X) if X > 1e-9 else 1


def weight(r, c, N): return min(c, r/(MARGIN*N)) if BONUS == 'margin' else r/N if BONUS == 'rep' else 0


def earn(r, c, N, E, D, X, W):
    """Fees of one position in units of the normal rate. W: sum of all weights."""
    if E < D and BONUS in ('margin', 'rep'): return min(c, r/N) + E*(1 - E/D)/2*weight(r, c, N)/W
    s, h = rates(E, D, X); return c*h if r >= N*c*(1 - 1e-9) else r/N*s


class Pool:
    def __init__(self, rng, n=20, passive=.5, opted=.3, use=.95, healths=HEALTH):
        self.o = []
        for i in range(n):
            c = rng.uniform(20, 200); health = rng.choice(healths)
            self.o.append([c*M*health, c, rng.random() < passive, rng.random() < opted, 0.0])   # REP, commitment, passive, absorbs, REP lost
        self.D = use*sum(p[1] for p in self.o); self.age = 0; self.want = [rng.uniform(*RETURNS) for _ in range(n)]; self.new = {}; self.start = [p[0] for p in self.o]; self.got = self.brought = 0; self.flow = NONE; self.spent = 0; self.mark = 1

    def join(self, rep, commitment, absorbs):
        """Newcomers of one kind share a position, which keeps runs fast."""
        if absorbs not in self.new: self.new[absorbs] = [0, 0, True, absorbs, 0.0]; self.o.append(self.new[absorbs])
        self.new[absorbs][0] += rep; self.new[absorbs][1] += commitment

    def E(self, P): return sum(min(p[1], p[0]/(M*P)) for p in self.o)

    def step(self, P, k, g, days=1, grace=3, ramp=14, inflow=INFLOW, reported=1):
        """k: share of uncovered commitment moved per day at full speed. reported: share of days with a current price.
        RULE 'spare' (first version): g is the bounty share of the REP that moved commitment needs. Absorbers share it by
        their REP above the floor H. Nothing leaks without them.
        RULE 'steady': g is the share of its missing REP that a short position loses per month, whether anybody absorbs or
        not. An absorber earns at most the same rate on its spare REP, floor 1. The rest goes to all covered REP.
        The daily rates add up to at most CAP for the whole pool. A covered day gives back what a short day spends, and each
        halving of REP below its lowest price gives back REFILL. That low is forgotten only once the budget is full again.
        Owners and outsiders expect the flows of the day before to last HORIZON days, or until the budget is spent."""
        N = M*P; E = self.E(P); D = self.D
        if E >= D - 1e-9: self.age = max(0, self.age - days); self.flow = NONE; self.spent = max(0, self.spent - (1 - (1 - g)**(days/30))); self.mark = self.mark if self.spent else P; return 0
        self.age += days; steady = RULE == 'steady'
        if P > self.mark: self.spent = max(0, self.spent - REFILL*math.log2(P/self.mark)); self.mark = P
        full = min(1, max(0, self.age - grace)/ramp) if ramp else float(self.age > grace); rate = k*full
        X = sum(p[1] for p in self.o if p[0] >= N*p[1]*(1 - 1e-9))
        moved, used, lose, pay, share = self.flow; T = HORIZON*reported                   # daily rates of the last step
        if steady and lose: T = min(T, max(0, CAP - self.spent)/lose)
        lasts = lambda q: (1 - math.exp(-q*T))/q if q > 1e-12 else T                     # days a balance lasts that shrinks by q a day
        saved = (lose*lasts(moved) + share*T) if steady else g/(1 - g)*(1 - math.exp(-moved*T))   # per missing REP
        W = sum(weight(p[0], p[1], N) for p in self.o)
        for i, p in enumerate(self.o):
            miss = N*p[1] - p[0]
            if miss <= 1e-9 or p[2]: continue
            after = earn(N*p[1], p[1], N, min(D, E + miss/N), D, X + p[1], W + weight(N*p[1], p[1], N) - weight(p[0], p[1], N))
            if P*FEE*(after - earn(p[0], p[1], N, E, D, X, W))/miss + saved > self.want[i]: p[0] += miss*min(1, .1*days)
        E = self.E(P)
        if inflow and E < D:
            c = inflow*days*(D - E)
            W = sum(weight(p[0], p[1], N) for p in self.o) + weight(H*N*c, c, N)
            direct = FEE*earn(H*N*c, c, N, min(D, E + c), D, X + c, W)/c/(M*H) + share*T/H
            if steady: absorbing = pay*lasts(used) + share*(T - lasts(used)) + FEE/M*max(0, 1 - lasts(used)/365)
            else:                                                                        # its spare REP adds to what can move
                missing = sum(max(0, N*p[1] - p[0]) for p in self.o); spare = sum(max(0, p[0] - H*N*p[1]) for p in self.o if p[3]) + c*N*H
                quick = 1 - math.exp(-rate*(missing/(1 - g)*(H - g)/spare if missing else 0)*T)
                absorbing = (FEE*earn(H*N*c, c, N, min(D, E + c), D, X + c, W)/c/(M*H) + g/(H - g))*quick if rate and g else 0
            willing = min(1, max(0, (max(direct, absorbing) - RETURNS[0])/(RETURNS[1] - RETURNS[0])))
            if willing:
                add = willing*c*N*H; self.brought += add
                if absorbing > direct: self.join(add, 0, True)
                else: self.join(add, add/(N*H), False)
        E = self.E(P); unc = sum(p[1] for p in self.o) - E; self.flow = NONE
        if rate == 0 and not (steady and full) or E >= D or unc <= 0: return 0
        h = 1 if steady else H; z = [max(0, p[0] - h*N*p[1]) if p[3] else 0 for p in self.o]; Z = sum(z)
        if steady:
            missing = [max(0, N*p[1] - p[0]) for p in self.o]; covered = [min(p[0], N*p[1]) for p in self.o]; S = sum(missing)
            lose = min(1 - (1 - g)**(full*days/30), max(0, CAP - self.spent)); self.spent += lose; a = [min(p[0], lose*m) for p, m in zip(self.o, missing)]; L = sum(a)
            pay = min(lose, L/Z) if Z > 1e-9 else 0; share = (L - pay*Z)/max(1e-12, sum(covered))
            move = min(1 - math.exp(-rate*days), (D - E)*N/S, Z*(1 + pay)/S) if Z > 1e-9 else 0
            for p, x, m, v, q in zip(self.o, a, missing, covered, z):
                p[0] += -x + pay*q + share*v; p[1] += (-move*m + (move*S*q/Z if Z > 1e-9 else 0))/N; p[4] += x
            self.got += L; self.flow = move/days, (move*S/Z - pay)/days if Z > 1e-9 else 1, lose/days, pay/days, share/days
            return L
        if Z <= 1e-9: return 0
        dc = dr = 0; mv = []
        for p in self.o:
            miss = N*p[1] - p[0]
            if miss <= 0: mv.append((0, 0)); continue
            a, b = (p[0], p[1]) if p[0] <= g*N*p[1] else (g/(1 - g)*miss, miss/N/(1 - g))
            mv.append((a, b)); dr += a; dc += b
        o = min(1 - math.exp(-rate*days), (D - E)/unc, Z/max(1e-12, H*N*dc - dr))
        for p, (a, b), s in zip(self.o, mv, z):
            p[0] += -a*o + dr*o*s/Z; p[1] += -b*o + dc*o*s/Z; p[4] += a*o
        self.got += dr*o; self.flow = (o/days, 0, 0, 0, 0)
        return dr*o


def crash(rng, P, k, g, back=None, days=180, inflow=INFLOW, **kw):
    pool = Pool(rng, **kw); short = E30 = E90 = 0; back_day = None
    for d in range(1, days + 1):
        p = P if back is None or d <= back else 1.0
        pool.step(p, k, g, inflow=inflow); kap = min(1, pool.E(p)/pool.D)
        if kap < 1 - 1e-6: short += 1
        if d == 30: E30 = kap
        if d == 90: E90 = kap
    hit = [x[4]/s for x, s in zip(pool.o, pool.start) if x[2] and x[4] > 0]
    return short, E30, E90, sum(hit)/len(hit) if hit else 0, max(hit, default=0), pool


def mean(xs): xs = list(xs); return sum(xs)/len(xs)


def table(title, P, back=None, runs=100, **kw):
    print(f'\n{title}\n  k/month  bounty  days short  coverage day 30  day 90  REP lost by passive short owners: mean  worst')
    for k30, g in ((0, .1), (.05, .1), (.1, .1), (.2, .1), (.5, .1), (.2, .05), (.2, .2), (.2, .3), (.5, .2)):
        r = [crash(random.Random(s), P, -math.log(1 - k30)/30, g, back, **kw)[:5] for s in range(runs)]
        print(f'  {k30:7.0%} {g:7.0%} {mean(x[0] for x in r):11.0f} {mean(x[1] for x in r):16.0%} {mean(x[2] for x in r):7.0%} {mean(x[3] for x in r):41.1%} {max(x[4] for x in r):6.1%}')


def fork_table(P, runs=500):
    """A false branch is chosen by one random owner among the original ones; the fork starts after `day`.
    Everybody who joined later chooses the true branch."""
    print(f'\nFork after REP falls to 1/{P:g}: holders of the true branch get, share of their claims (share of forks where the false choice pays)')
    print('  fork on day   no leak            10%/month, g 10%   20%/month, g 10%   20%/month, g 20%   50%/month, g 20%')
    for day in (0, 7, 30, 90):
        cells = []
        for k30, g in ((0, .1), (.1, .1), (.2, .1), (.2, .2), (.5, .2)):
            t = pays = 0
            for s in range(runs):
                rng = random.Random(s); pool = Pool(rng, n=6)
                for _ in range(day): pool.step(P, -math.log(1 - k30)/30, g)
                bad = rng.randrange(6); pos = [(p[1], p[0], 'F' if i == bad else 'T') for i, p in enumerate(pool.o) if p[1] > 0]
                a, _, h = outcome(pool.D, pos, 1/P); t += h/pool.D; pays += a > 1e-6
            cells.append(f'{t/runs:6.1%} ({pays/runs:5.1%})')
        print(f'  {day:11}   ' + '     '.join(cells))


def income(x, others, shorts, D, y=0):
    """Fees of a healthy owner with covered commitment x, of a short owner with y, and all fees paid, next to other healthy
    and short covered commitment. The price pot takes the share POT of all fees before the split (section 11)."""
    E = x + others + shorts + y; s, h = rates(E, D, x + others); keep = 1 - POT
    return x*h*keep, y*s*keep, ((shorts + y)*s + (x + others)*h)*keep


def incentive_check(runs=200_000):
    """Least gain per unit of added covered commitment: for a healthy owner, for a short owner, and for each if it also holds
    a share of the claims, which get back all fees not paid out."""
    rng = random.Random(5); least = [9]*4
    for _ in range(runs):
        D = 1.0; others = rng.choice([0, rng.random()*.9]); shorts = rng.random()*(1 - others); room = D - others - shorts
        if room < 1e-3: continue
        x = rng.random()*room*.99; dx = room*1e-4; held = rng.choice([rng.random(), 1])
        a, _, t0 = income(x, others, shorts, D); b, _, t1 = income(x + dx, others, shorts, D)
        _, c, u0 = income(0, others, shorts, D, x); _, d, u1 = income(0, others, shorts, D, x + dx)
        least = [min(p, q/dx) for p, q in zip(least, (b - a, d - c, b - a - held*(t1 - t0), d - c - held*(u1 - u0)))]
    return least


def split_check(pools=300):
    """One owner spreads the same REP and commitment over two positions with unequal backing. Both must be fully backed at the
    start. Gain in income against one position, and change in its covered commitment, at prices after a fall."""
    prices = (1, 1.25, 1.5, 2, 2.5, 3, 4); plans = [(a, b) for a in (.25, .5, .75) for b in (.4, .5, .6, .7, .8, .9) if b > a]
    def run(rng, health, plan, everybody):
        others = [(rng.uniform(20, 200), rng.choice(HEALTH)) for _ in range(19)]; C = 110
        def parts(c, h):
            if plan is None: return [(c, h)]
            a, b = plan; lo = max(1, h*(1 - b)/(1 - a)); return [(c*a, (h - lo*(1 - a))/a), (c*(1 - a), lo)]
        mine = parts(C, health); rest = [q for c, h in others for q in (parts(c, h) if everybody else [(c, h)])]
        D = .95*(C + sum(c for c, _ in others)); out = []
        for P in prices:
            allp = mine + rest; E = sum(min(c, c*h/P) for c, h in allp); X = sum(c for c, h in allp if h >= P)
            W = sum(weight(c*h*M, c, M*P) for c, h in allp)
            out.append((sum(earn(c*h*M, c, M*P, E, D, X, W) for c, h in mine), min(1, E/D)))
        return out
    print('\nOne owner splits its position in two, best plan per starting health. Income change at each fall of REP to 1/P, and the average')
    print('  bonus    health  share of commitment / REP in the strong half   ' + ' '.join(f'{P:6g}' for P in prices) + '   average')
    global BONUS
    for BONUS in ('all', 'double', 'healthy', 'margin', 'rep'):
        for health in (1.2, 1.5, 2, 3):
            base = [run(random.Random(i), health, None, False) for i in range(pools)]; best = None
            for plan in plans:
                alt = [run(random.Random(i), health, plan, False) for i in range(pools)]
                ch = [sum(x[j][0] for x in alt)/sum(x[j][0] for x in base) - 1 for j in range(len(prices))]
                if best is None or mean(ch) > mean(best[1]): best = plan, ch
            print(f'  {BONUS:8} {health:5} {best[0][0]:13.0%} / {best[0][1]:3.0%}' + ' '*25 + ' '.join(f'{v:+6.0%}' for v in best[1]) + f'   {mean(best[1]):+5.1%}')
    BONUS = 'all'
    print('  Pool coverage if every owner splits, against nobody')
    for plan in (None, (.5, .6), (.5, .7), (.5, .8)):
        x = [run(random.Random(i), random.Random(i).choice(HEALTH), plan, True) for i in range(pools)]
        print(f'    {str(plan):12}' + ' '.join(f'{mean(y[j][1] for y in x):6.1%}' for j in range(len(prices))))


def weighted_check(runs=100_000):
    """The rules that share by weight: least gain of an owner per unit of REP added (N REP = 1), alone and if it holds claims,
    and the largest gain from cutting a position in two at random, as a share of its income."""
    global BONUS
    for BONUS in ('margin', 'rep'):
        rng = random.Random(6); own = both = 9; split = -9
        for _ in range(runs):
            o = [[rng.random()*c*rng.choice((1, 3)), c] for c in [rng.random() for _ in range(rng.randint(1, 5))]]
            D = sum(min(c, q) for q, c in o)*rng.uniform(1.0001, 3); held = rng.choice((rng.random(), 1))
            def state(ps):
                E = sum(min(c, q) for q, c in ps); W = sum(weight(q, c, 1) for q, c in ps)
                f = [earn(q, c, 1, E, D, 0, W) for q, c in ps]; return f, sum(f)
            f, t = state(o); d = 1e-5*D; g, u = state([[o[0][0] + d, o[0][1]]] + o[1:])
            own = min(own, (g[0] - f[0])/d); both = min(both, (g[0] - f[0] - held*(u - t))/d)
            a, b = rng.random(), rng.random(); q, c = o[0]
            h, _ = state([[q*a, c*b], [q*(1 - a), c*(1 - b)]] + o[1:]); split = max(split, (h[0] + h[1])/f[0] - 1)
        print(f'bonus {BONUS:7}: least gain per unit of REP added {own:+.2f}, {both:+.2f} if it also holds claims; best random split {split:+.1%}')
    BONUS = 'all'


def split_run(job):
    """REP value plus fees of one passive owner after `days`, as a share of its REP value at the last price."""
    global RULE, CAP, REFILL
    RULE, g, seed, health, plan, fall, C, inflow, k30, days, cap, REFILL = job; CAP = cap
    pool = Pool(random.Random(seed), n=19); n = len(pool.o); R = C*M*health; steps = random.Random(seed + 9999); P = 1.0; fees = 0
    a, b, strong, weak = plan
    if a is None: mine = [(R, C, strong)]
    else: low = C*(1 - a)*M*max(1, health*(1 - b)/(1 - a)); mine = [(R - low, C*a, strong), (low, C*(1 - a), weak)]
    for r, c, absorbs in mine: pool.o.append([r, c, True, absorbs, 0.0]); pool.want.append(1)
    mine = pool.o[n:]; pool.D += .95*C
    for d in range(days):
        if fall in SLOW: P = SLOW[fall](d)
        elif fall != 'path': P = fall
        elif d % 15 == 0: P = max(1, P*math.exp(steps.gauss(.12, .35)))
        pool.step(P, -math.log(1 - k30)/30, g, inflow=inflow); E = pool.E(P)
        fees += sum(earn(p[0], p[1], M*P, E, pool.D, 1, 1) for p in mine)*FEE/365
    return (sum(p[0] for p in mine)/P + fees)/(R/P)


SLOW = {'slow 1/3': lambda d: 3**min(1, d/900), 'slow 1/5': lambda d: 5**min(1, d/900), 'slow 1/10': lambda d: 10**min(1, d/900),
        'steps 1/5': lambda d: 2 if d < 300 else 4 if d < 600 else 5,
        'blips 1/3': lambda d: 1 if d % 300 == 299 else 3, 'blips 1/5': lambda d: 1 if d % 300 == 299 else 5}
ONE = [(None, None, True, False), (None, None, False, False)]
TWO = [(a, b, x, y) for a in (0, .1, .25, .5, .75) for b in (.1, .3, .5, .7, .9) if b > a for x, y in ((True, True), (True, False), (False, False))]


def split_gain(workers, rule, g, health, falls, C, inflow, days=180, cap=CAP, runs=24, k30=.2):
    jobs = [(rule, g, i, health, q, P, C, inflow, k30, days, cap, REFILL) for q in ONE + TWO for P in falls for i in range(runs)]
    out = workers.map(split_run, jobs, chunksize=30); m = [mean(out[x:x + runs]) for x in range(0, len(out), runs)]; n = len(falls)
    return [max(m[n*q + f] for q in range(2, 2 + len(TWO))) - max(m[f], m[n + f]) for f in range(n)]


def leak_split():
    """One owner prepares by splitting into two positions, each of which absorbs or not, against the better of one position
    that absorbs and one that does not. A strong part may hold REP without any commitment."""
    falls = (1.25, 1.5, 2, 3, 5, 10, 20, 'path'); names = {5: 'tiny', 110: 'average', 2000: 'half the pool'}
    print('\nOne owner splits before REP falls to 1/P. Largest gain of any split in REP value plus fees after 180 days (20%/month), as a share of its REP')
    print("  'path': the price moves every 15 days")
    print('  rule    g    owner          outsiders  health ' + ' '.join(f'{P:>7}' for P in falls))
    with multiprocessing.Pool() as workers:
        for rule, g in LEAKS:
            for C in names:
                for inflow in (INFLOW, 0):
                    for health in (1.2, 2, 3):
                        gain = split_gain(workers, rule, g, health, falls, C, inflow)
                        print(f'  {rule:6} {g:3.0%}  {names[C]:13}  {"yes" if inflow else "no":9}  {health:6} ' + ' '.join(f'{v:+7.2%}' for v in gain), flush=True)


LEAKS = (('spare', .1), ('steady', .02))


def rule_table(runs=100):
    """Recovery and losses under both rules, nobody splits."""
    global RULE, HORIZON
    print('\nLeak rules, nobody splits, 20%/month: coverage day 30 / 90 / 180, mean and worst net REP loss of passive owners that lose, and REP that leaked as a share of all REP')
    for HORIZON in (365, 90):
        for P in (1.5, 2, 3, 5, 10):
            for RULE, g in (('spare', 0), ('spare', .1), ('spare', .2), ('steady', .01), ('steady', .02), ('steady', .03), ('steady', .05)):
                c = {30: [], 90: [], 180: []}; lost = []; got = []
                for seed in range(runs):
                    pool = Pool(random.Random(seed)); total = sum(p[0] for p in pool.o)
                    for d in range(1, 181):
                        pool.step(P, -math.log(.8)/30 if g else 0, g)
                        if d in c: c[d].append(min(1, pool.E(P)/pool.D))
                    lost += [1 - x[0]/b for x, b in zip(pool.o, pool.start) if x[2] and x[0] < b*(1 - 1e-6)]; got.append(pool.got/total)
                print(f'  owners expect {HORIZON:3} days  REP 1/{P:<3} {RULE if g else "none":6} {g:3.0%}  ' + ' '.join(f'{mean(v):4.0%}' for v in c.values()) + f' {mean(lost) if lost else 0:6.1%} {max(lost, default=0):6.1%} {mean(got):6.1%}')
    RULE, HORIZON = 'spare', 365


def second_fall(runs=100):
    """REP halves, and falls to a fifth 240 days later, when much of the steady leak's budget is spent."""
    global RULE, HORIZON
    print('\nREP halves and falls to a fifth 240 days later: coverage 30 / 90 / 180 days after the second fall')
    for HORIZON in (365, 90):
        for RULE, g in (('spare', 0),) + LEAKS:
            c = {30: [], 90: [], 180: []}
            for seed in range(runs):
                pool = Pool(random.Random(seed))
                for d in range(1, 421):
                    P = 2 if d <= 240 else 5; pool.step(P, -math.log(.8)/30 if g else 0, g)
                    if d - 240 in c: c[d - 240].append(min(1, pool.E(P)/pool.D))
            print(f'  owners expect {HORIZON:3} days  {RULE if g else "none":6} {g:3.0%}  ' + ' '.join(f'{mean(v):4.0%}' for v in c.values()))
    RULE, HORIZON = 'spare', 365


def nobody_reacts(runs=100):
    """No top-ups and no outsiders: what the two rules do on their own."""
    global RULE
    print('\nNobody tops up and no outsider comes, 20%/month: coverage day 180, by share of owners opted in')
    for P in (1.5, 2, 3, 5):
        for opted in (0, .3, 1):
            row = []
            for RULE, g in (('spare', 0),) + LEAKS[:2]:
                pools = [Pool(random.Random(i), passive=1, opted=opted) for i in range(runs)]
                for pool in pools:
                    for _ in range(180): pool.step(P, -math.log(.8)/30 if g else 0, g, inflow=0)
                row.append(f'{RULE if g else "none"} {mean(min(1, p.E(P)/p.D) for p in pools):5.1%}')
            print(f'  REP 1/{P:<3} opted in {opted:4.0%}  ' + '  '.join(row))
    RULE = 'spare'


def rule_stress(runs=100):
    """The two rules with missing prices, false recoveries, false low prices and a fork after REP falls to a fifth."""
    global RULE
    print('\nBoth rules under stress, 20%/month')
    for RULE, g in LEAKS:
        k = -math.log(.8)/30; row = []
        for every in (1, 2, 4, 7):
            pools = [Pool(random.Random(i)) for i in range(runs)]
            for d in range(1, 91):
                for pool in pools:
                    if d % every == 0: pool.step(2, k, g, reported=1/every)
            row.append(f'{mean(min(1, p.E(2)/p.D) for p in pools):4.0%}')
        print(f'  {RULE:6} {g:3.0%}  REP halves, a price every 1, 2, 4, 7 days: coverage day 90 ' + ' '.join(row))
        row = []
        for every in (0, 7, 3, 2):
            pools = [Pool(random.Random(i)) for i in range(runs)]
            for d in range(1, 91):
                for pool in pools: pool.step(1 if every and d % every == 0 else 2, k, g)
            row.append(f'{mean(min(1, p.E(2)/p.D) for p in pools):4.0%}')
        print(f'              REP halves, false recovery never or every 7, 3, 2 days: coverage day 90 ' + ' '.join(row))
        for factor in (2, 5, 10):
            row = []
            for start in (0, 17):
                for days in (3, 7, 14):
                    worst = 0
                    for seed in range(runs):
                        pool = Pool(random.Random(seed), passive=1); pool.age = start; pool.o.append([1e6, 0, True, True, 0.0])
                        for _ in range(days): pool.step(factor, k, g)
                        worst = max(worst, max(1 - p[0]/b for p, b in zip(pool.o, pool.start)))
                    row.append(f'{worst:6.2%}')
            print(f'              false price 1/{factor:<2}: worst loss of an owner after 3, 7, 14 days, clock at zero ' + ' '.join(row[:3]) + ', already run ' + ' '.join(row[3:]))
        row = []
        for day in (0, 7, 30, 90):
            t = pays = 0
            for seed in range(500):
                rng = random.Random(seed); pool = Pool(rng, n=6)
                for _ in range(day): pool.step(5, k, g)
                bad = rng.randrange(6); pos = [(p[1], p[0], 'F' if i == bad else 'T') for i, p in enumerate(pool.o) if p[1] > 0]
                a, _, h = outcome(pool.D, pos, 1/5); t += h/pool.D; pays += a > 1e-6
            row.append(f'{t/500:.0%} ({pays/500:.0%})')
        print('              fork on day 0, 7, 30, 90 after REP falls to 1/5: true holders get (false choice pays) ' + ' '.join(row))
    RULE = 'spare'


def long_shortage():
    """The same splits when the shortage lasts longer, with and without the pool-wide cap on the leak."""
    with multiprocessing.Pool() as workers:
        print('\nLonger shortages: steady 2%, average owner, by total leak allowed per shortage')
        falls = (2, 3, 5, 7, 10, 20); print('  cap    days  outsiders  health ' + ' '.join(f'{P:>7}' for P in falls))
        for cap in (9, .2, .15):
            for days in (180, 365, 730):
                for inflow in (INFLOW, 0):
                    for health in (1.2, 2, 3):
                        gain = split_gain(workers, 'steady', .02, health, falls, 110, inflow, days, cap, 12)
                        print(f'  {"none" if cap > 1 else f"{cap:.0%}":5} {days:4}  {"yes" if inflow else "no":9}  {health:6} ' + ' '.join(f'{v:+7.2%}' for v in gain), flush=True)


def slow_falls():
    """The same splits over 1080 days when REP falls slowly (900 days), in steps, or stays low with one covered day in 300."""
    global REFILL
    with multiprocessing.Pool() as workers:
        print('\nSlow falls and short recoveries, 1080 days: steady 2%, average owner, cap 20%, by refill per halving and share of uncovered commitment moved per month')
        print('  refill  moved  outsiders  health ' + ' '.join(f'{x:>9}' for x in SLOW))
        for REFILL, k30 in ((.2, .2), (.1, .2), (0, .2), (.1, 0)):
            for inflow in (INFLOW, 0):
                for health in (1.2, 2, 3):
                    gain = split_gain(workers, 'steady', .02, health, tuple(SLOW), 110, inflow, 1080, CAP, 12, k30)
                    print(f'  {REFILL:6.0%} {k30:6.0%}  {"yes" if inflow else "no":9}  {health:6} ' + ' '.join(f'{v:+9.2%}' for v in gain), flush=True)
    REFILL = .10


def refill_check():
    """One covered day must not give back more than one day of the budget."""
    global RULE
    RULE = 'steady'; pool = Pool(random.Random(1), passive=1)
    for _ in range(300): pool.step(5, 0, .02, inflow=0)
    before = pool.spent; pool.step(1, 0, .02, inflow=0); pool.step(5, 0, .02, inflow=0)
    assert before - pool.spent <= 1 - .98**(1/30) + 1e-12, (before, pool.spent)
    RULE = 'spare'


def all_split(runs=60, g=.1, k30=.2):
    """Coverage over time if every owner opts in and splits, against one position each, with and without the leak."""
    print('\nEvery owner opts in: coverage on day 1, 30, 90, 180, mean REP lost by short positions as a share of the pool, and first day it is above no leak')
    for P in (1.5, 2, 3):
        base = None
        for name, plan, k in (('no leak, no split', None, 0), ('leak, no split', None, k30), ('leak, 10% / 70%', (.1, .7), k30), ('leak, 10% / 30%', (.1, .3), k30), ('leak, 50% / 70%', (.5, .7), k30)):
            days = [[] for _ in range(180)]; lost = []
            for seed in range(runs):
                pool = Pool(random.Random(seed), opted=1); new = []; total = sum(p[0] for p in pool.o)
                if plan:
                    a, b = plan
                    for R, C, passive, _, _ in pool.o:
                        h = R/(C*M); lo = max(1, h*(1 - b)/(1 - a))
                        new += [[C*a*M*(h - lo*(1 - a))/a, C*a, passive, True, 0.0], [C*(1 - a)*M*lo, C*(1 - a), passive, True, 0.0]]
                    pool.o = new; pool.want = [w for w in pool.want for _ in (0, 1)]
                for d in range(180):
                    pool.step(P, -math.log(1 - k)/30, g); days[d].append(min(1, pool.E(P)/pool.D))
                lost.append(sum(p[4] for p in pool.o)/total)
            m = [mean(x) for x in days]; base = base or m
            cross = next((d + 1 for d in range(180) if m[d] > base[d] + 1e-6), '-')
            print(f'  REP 1/{P:<4g} {name:18} ' + ' '.join(f'{m[d - 1]:4.0%}' for d in (1, 30, 90, 180)) + f'   {mean(lost):5.1%}   {cross}')


def bonus_table(P, runs=100):
    global BONUS, FEE
    print(f'\nWho gets the scarcity bonus. REP falls to 1/{P:g}: coverage day 30 / 90 / 180, mean REP lost by passive short owners')
    for fee in (.05, .10, .20):
        for k30, g in ((0, 0), (.2, .05), (.2, .1), (.2, .2)):
            cells = []
            for rule in ('all', 'double', 'healthy', 'full', 'margin', 'rep'):
                FEE, BONUS = fee, rule; c = {30: [], 90: [], 180: []}; lost = []
                for seed in range(runs):
                    pool = Pool(random.Random(seed))
                    for d in range(1, 181):
                        pool.step(P, -math.log(1 - k30)/30, g)
                        if d in c: c[d].append(min(1, pool.E(P)/pool.D))
                    lost += [x[4]/b for x, b in zip(pool.o, pool.start) if x[2] and x[4] > 0]
                cells.append(f'{rule:7} ' + ' '.join(f'{mean(v):4.0%}' for v in c.values()) + f' {mean(lost) if lost else 0:5.1%}')
            print(f'  fee {fee:4.0%} ' + (f'leak {k30:.0%}/month g {g:3.0%}' if k30 else 'no leak              ') + '  ' + ' | '.join(cells))
    FEE, BONUS = .10, 'all'


if __name__ == '__main__':
    for BONUS, POT in [(b, q) for b in ('all', 'double', 'healthy', 'full') for q in (0, .1)]:
        rule = BONUS; a = incentive_check()
        print(f'bonus {rule:7} pot share {POT:3.0%}: least gain per unit of backing added (normal rate = 1): healthy owner {a[0]:+.2f}, short owner {a[1]:+.2f}; if it also holds claims {a[2]:+.2f}, {a[3]:+.2f}')
    POT = 0; BONUS = 'all'
    split_check(); weighted_check(); rule_table(); second_fall(); nobody_reacts(); rule_stress(); leak_split(); long_shortage(); refill_check(); slow_falls(); all_split()
    print('\nTwo short owners cover 200 of 300, fees 300. A newcomer earns, by commitment (all, double, healthy, full), and what is left over with all')
    for x in (5, 20, 50, 100):
        row = []
        for BONUS in ('all', 'double', 'healthy', 'full'): row.append(income(x, 0, 200, 300)[0])
        BONUS = 'all'; print(f'  {x:4}: ' + ' '.join(f'{v:6.1f}' for v in row) + f'   {300 - income(x, 0, 200, 300)[2]:.1f}')
    bonus_table(2); bonus_table(3)
    print('Worked example: two owners, 400 REP and 200 commitment each, demand 300, REP halves, absorbers have enough REP')
    for g in (.05, .1, .2, .3):
        o = 100/200; dc = o*400/(M*2)/(1 - g)                # half of the uncovered commitment must move
        print(f'  g {g:4.0%}: each owner loses {o*g/(1-g)*400:5.1f} REP and {dc:5.1f} commitment, keeps {400-o*g/(1-g)*400:5.1f} and {200-dc:5.1f}; absorbers add {dc*2*M*2*(1-g):4.0f} REP of their own backing')
    print('\nREP that a top-up saves within a year, per REP added')
    for k30 in (.05, .1, .2, .5): print(f'  {k30:4.0%}/month  ' + '  '.join(f'g {g:.0%}: {g/(1-g)*(1 - (1 - k30)**(365/30)):5.1%}' for g in (.05, .1, .2, .3)))
    table('REP halves and stays there', 2)
    table('REP falls to a third and stays there', 3)
    table('REP falls to a tenth and stays there', 10)
    table('REP halves for 7 days, then recovers', 2, back=7)
    table('REP halves and stays there; no owner tops up and no outsider comes, only opted-in surplus moves', 2, passive=1, inflow=0)
    print('\nA price is current only on some days (REP halves, 20%/month, g 10%); the leak and its clock pause on the others: coverage day 30, 90, 180')
    for every in (1, 2, 4, 7):
        cov = {30: [], 90: [], 180: []}
        for seed in range(100):
            pool = Pool(random.Random(seed))
            for d in range(1, 181):
                if d % every == 0: pool.step(2, -math.log(.8)/30, .1, reported=1/every)
                if d in cov: cov[d].append(min(1, pool.E(2)/pool.D))
        print(f'  every {every} days: ' + '  '.join(f'{mean(v):.0%}' for v in cov.values()))
    print('\nNobody reacts and no outsider comes: only opted-in surplus moves (20%/month, g 10%). REP halves, then halves again on day 90')
    print('  richest owner starts at  absorber floor  owners opted in   coverage day 90   day 180   owners short on day 180')
    for healths in (HEALTH, HEALTH[:-1] + (6,)):
        for floor, opted in ((1.5, 0), (1.5, 1), (1.25, .3), (1.25, 1), (1.1, 1)):
            H = floor; mid, end, sh = [], [], []
            for seed in range(100):
                pool = Pool(random.Random(seed), opted=opted, passive=1, healths=healths)
                for d in range(180):
                    if d == 90: mid.append(min(1, pool.E(2)/pool.D))
                    pool.step(2 if d < 90 else 4, -math.log(.8)/30, .1, inflow=0)
                end.append(min(1, pool.E(4)/pool.D)); sh.append(sum(p[0] < M*4*p[1]*(1 - 1e-9) for p in pool.o)/len(pool.o))
            print(f'  {healths[-1]:23.0%} {floor:15.0%} {opted:16.0%} {mean(mid):17.0%} {mean(end):9.0%} {mean(sh):25.0%}')
    H = 1.25
    print('\nFalse price in a healthy pool, with one absorber that has ample REP. Largest loss of one owner after 1, 3, 7 and 14 days, share of its REP')
    for start, label in ((0, 'clock at zero'), (17, 'clock already run')):
        for k30, g in ((.2, .1), (.5, .2)):
            for factor in (2, 5, 10):
                row = []
                for T in (1, 3, 7, 14):
                    worst = 0
                    for seed in range(100):
                        pool = Pool(random.Random(seed), passive=1); pool.age = start; pool.o.append([1e6, 0, True, True, 0.0])
                        for _ in range(T): pool.step(factor, -math.log(1 - k30)/30, g)
                        worst = max(worst, max(p[4]/b for p, b in zip(pool.o, pool.start)))
                    row.append(f'{worst:7.2%}')
                print(f'  {k30:.0%}/month, g {g:.0%}, REP reported at 1/{factor:<2} {label:18}' + ' '.join(row))

    print('\nOwn leak: owner A and owner B hold 400 REP and 200 commitment, demand 300, REP halves. A has 400 REP to spare; day 180')
    print('  A uses the 400 REP for      rival absorber   REP of A   commitment of A   covered commitment of A   pool coverage')
    for rival in (0, 2000):
        for use in ('nothing', 'top-up', 'absorbing'):
            pool = Pool(random.Random(0), n=0); pool.D = 300
            pool.o = [[400 + (400 if use == 'top-up' else 0), 200, True, False, 0.0], [400, 200, True, False, 0.0]]
            if use == 'absorbing': pool.o.append([400, 0, True, True, 0.0])
            mine = [pool.o[0]] + pool.o[2:]
            if rival: pool.o.append([rival, 0, True, True, 0.0])
            for _ in range(180): pool.step(2, -math.log(.8)/30, .1, inflow=0)
            idle = 400 if use == 'nothing' else 0
            print(f'  {use:24} {rival:14} {sum(p[0] for p in mine) + idle:14.1f} {sum(p[1] for p in mine):13.1f} {sum(min(p[1], p[0]/4) for p in mine):21.1f} {min(1, pool.E(2)/pool.D):18.0%}')
    H = 1.25

    print('\nReal fall to half, with a false recovery to the old price accepted on some days (20%/month, g 10%): coverage at the real price on day 30, 90')
    for every in (0, 7, 3, 2):
        c30, c90 = [], []
        for seed in range(100):
            pool = Pool(random.Random(seed))
            for d in range(1, 91):
                pool.step(1 if every and d % every == 0 else 2, -math.log(.8)/30, .1)
                if d == 30: c30.append(min(1, pool.E(2)/pool.D))
            c90.append(min(1, pool.E(2)/pool.D))
        print(f'  {"never" if not every else f"every {every} days":14} {mean(c30):.0%} {mean(c90):.0%}')
    fork_table(2); fork_table(5)
