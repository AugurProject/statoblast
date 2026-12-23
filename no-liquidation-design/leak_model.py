"""Economics of the shortfall leak: how fast backing returns, what it costs passive owners and what false prices do.

Prices are REP per collateral, 1 at the start. One step is a day. Multiplier 2.
Behaviour is assumed, not measured. `passive` owners never act. Alert owners top up when a year of leak and fee gain per
REP added beats HURDLE. Absorbers opt in with their surplus above 1.5x. Outsiders join them when the one-off gain on the
REP they add, g/(1.5-g), is at least ENTRY; they bring at most INFLOW of the REP missing for full coverage per day.
"""
import math
import random
from model import outcome

HEALTH = (1.05, 1.2, 1.5, 2, 3)               # REP at the start, as a multiple of what the commitment needs
M, H, FEE, HURDLE = 2.0, 1.5, .05, .20        # multiplier, absorber floor, holding fee per year, required yearly yield
INFLOW, ENTRY = .02, .05


class Pool:
    def __init__(self, rng, n=20, passive=.5, opted=.3, use=.95, healths=HEALTH):
        self.o = []
        for i in range(n):
            c = rng.uniform(20, 200); health = rng.choice(healths)
            self.o.append([c*M*health, c, rng.random() < passive, rng.random() < opted, 0.0])   # REP, commitment, passive, absorbs, REP lost
        self.D = use*sum(p[1] for p in self.o); self.age = 0; self.start = [p[0] for p in self.o]; self.got = self.brought = 0

    def E(self, P): return sum(min(p[1], p[0]/(M*P)) for p in self.o)

    def step(self, P, k, g, days=1, grace=3, ramp=14, inflow=INFLOW, reported=1):
        """k: share of uncovered commitment moved per day at full speed; g: bounty share of the REP it needs.
        reported: share of days with a current price, which owners expect to continue."""
        N = M*P; E = self.E(P); D = self.D
        if E >= D - 1e-9: self.age = max(0, self.age - days); return 0
        self.age += days
        kap = E/D; fee_per_unit = FEE*min(1.5, 1 + (1 - kap)/2)/N                # a year, in collateral per REP; price it in REP
        rate = k*min(1, max(0, self.age - grace)/ramp)
        gain = fee_per_unit*P + g/(1 - g)*rate*reported*365                               # yearly REP saved or earned per REP added
        if gain > HURDLE:
            for p in self.o:
                miss = N*p[1] - p[0]
                if miss > 0 and not p[2]: p[0] += miss*min(1, .1*days)           # alert owners need about ten days
        if inflow and rate and g/(H - g) >= ENTRY:
            add = inflow*days*N*max(0, D - self.E(P)); self.o.append([add, 0, False, True, 0.0]); self.brought += add
        E = self.E(P); unc = sum(p[1] for p in self.o) - E
        if rate == 0 or E >= D or unc <= 0: return 0
        z = [max(0, p[0] - H*N*p[1]) if p[3] else 0 for p in self.o]; Z = sum(z)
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
        self.got += dr*o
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


if __name__ == '__main__':
    print('Worked example: two owners, 400 REP and 200 commitment each, demand 300, REP halves, absorbers have enough REP')
    for g in (.05, .1, .2, .3):
        o = 100/200; dc = o*400/(M*2)/(1 - g)                # half of the uncovered commitment must move
        print(f'  g {g:4.0%}: each owner loses {o*g/(1-g)*400:5.1f} REP and {dc:5.1f} commitment, keeps {400-o*g/(1-g)*400:5.1f} and {200-dc:5.1f}; absorbers add {dc*2*M*2*(1-g):4.0f} REP of their own backing')
    print('\nYearly REP saved per REP of top-up at full speed (the reason to act)')
    for k30 in (.05, .1, .2, .5): print(f'  {k30:4.0%}/month  ' + '  '.join(f'g {g:.0%}: {g/(1-g)*-math.log(1-k30)/30*365:5.0%}' for g in (.05, .1, .2, .3)))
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
    H = 1.5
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
            H = 1.25; pool = Pool(random.Random(0), n=0); pool.D = 300
            pool.o = [[400 + (400 if use == 'top-up' else 0), 200, True, False, 0.0], [400, 200, True, False, 0.0]]
            if use == 'absorbing': pool.o.append([400, 0, True, True, 0.0])
            mine = [pool.o[0]] + pool.o[2:]
            if rival: pool.o.append([rival, 0, True, True, 0.0])
            for _ in range(180): pool.step(2, -math.log(.8)/30, .1, inflow=0)
            idle = 400 if use == 'nothing' else 0
            print(f'  {use:24} {rival:14} {sum(p[0] for p in mine) + idle:14.1f} {sum(p[1] for p in mine):13.1f} {sum(min(p[1], p[0]/4) for p in mine):21.1f} {min(1, pool.E(2)/pool.D):18.0%}')
    H = 1.5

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
