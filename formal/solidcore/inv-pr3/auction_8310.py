"""Rebind the fee projections after the commitment and auction module split."""
from collections import Counter
import json
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 'inv61/Current'))
sys.path.insert(0, str(HERE.parent / 'inv48/CurrentFunding'))
from index_check import BODIES
from bind_source import declaration, descendants, require

BASE = 'contracts/statoblast/securityPool/'
INDEX = BASE + 'commitments/SecurityPoolCommitmentIndex.sol'


def check_layout(layout):
    nodes, = (field for field in layout['storage'] if field['label'] == 'nodes')
    types = layout['types']
    members = types[types[nodes['type']]['value']]['members']
    fields = {m['label']: (int(m['slot']), m['offset'], types[m['type']]['label']) for m in members}
    for name, offset in [('parent', 0), ('left', 1), ('right', 2), ('commitment', 4), ('collateralFees', 5)]:
        width = 'uint128' if name == 'collateralFees' else 'uint256'
        require(fields[name] == (offset, 0, width), f'Node.{name} layout changed')


def compiler_view(root, solc):
    sources = {p.relative_to(root).as_posix(): {'content': p.read_text()}
               for p in root.rglob('*.sol') if 'test' not in p.relative_to(root).parts}
    request = {
        'language': 'Solidity', 'sources': sources,
        'settings': {'outputSelection': {'*': {'': ['ast']}, INDEX: {'*': ['storageLayout']}}},
    }
    output = json.loads(subprocess.check_output([solc, '--standard-json'], input=json.dumps(request), text=True))
    errors = [e['formattedMessage'] for e in output.get('errors', []) if e['severity'] == 'error']
    require(not errors, '\n'.join(errors))
    return sources, output


def check_cohort_references(compiled):
    """Count compiler-resolved field references, including aliases in other modules."""
    state = declaration(compiled[BASE + 'capital/SecurityPoolCapitalState.sol']['ast'],
                        'ContractDefinition', 'SecurityPoolCapitalState')
    fields = declaration(state, 'StructDefinition', 'RepairAuctionCohort')['members']
    counts = {'remainingLots': 2, 'feesPerLot': 3, 'feesPerLotRemainder': 2, 'unallocatedFeesAttoEth': 2}
    watched = {field['id']: field['name'] for field in fields if field['name'] in counts}
    watched[declaration(state, 'VariableDeclaration', 'repairAuctionCohort')['id']] = 'storage'
    seen = Counter((path, watched[node['referencedDeclaration']])
                   for path, unit in compiled.items() for node in descendants(unit['ast'])
                   if node.get('referencedDeclaration') in watched)
    prefix = BASE + 'capital/SecurityPoolCapital'
    owner = 'Auction' if prefix + 'Auction.sol' in compiled else 'Ledger'
    expected = Counter({(prefix + owner + '.sol', key): count for key, count in counts.items()})
    for module, count in [(owner, 3), ('State', 1), ('Lens', 1), ('Ledger', 1), ('LifecycleDelegate', 1)]:
        expected[prefix + module + '.sol', 'storage'] += count
    require(seen == expected, f'Cohort reference drift: {seen}')
    return 'SecurityPoolCapital' + owner


def check(root, solc, view=None):
    sources, output = view if view is not None else compiler_view(root, solc)
    auction = check_cohort_references(output['sources'])
    check_layout(output['contracts'][INDEX]['SecurityPoolCommitmentIndex']['storageLayout'])

    def fragment(contract, name, kind='FunctionDefinition'):
        area = 'commitments/' if contract.startswith('SecurityPoolCommitment') else 'capital/'
        if contract in ('SecurityPoolFeePolicy', 'SecurityPoolSettlement'):
            area = 'settlement/'
        if contract == 'SecurityPoolUtils':
            area = ''
        path = BASE + area + contract + '.sol'
        ast = output['sources'][path]['ast']
        item = declaration(declaration(ast, 'ContractDefinition', contract), kind, name)
        start, length, _ = map(int, item.get('body', item)['src'].split(':'))
        return ' '.join(sources[path]['content'].encode()[start:start+length].decode().split())

    for (contract, name), original in BODIES.items():
        # The public claim return and Account field retain their original names.
        expected = original.replace('ethAmount', 'fees').replace('ethTotal', 'totalFees')
        expected = expected.replace('leftEth', 'leftFees').replace('ethFees', 'collateralFees')
        expected = expected.replace('account.collateralFees', 'account.ethFees')
        if name == 'claim':
            expected = expected.replace('collateralFees = leaf.', 'ethFees = leaf.')
        require(fragment('SecurityPool' + contract, name) == ' '.join(expected.split()), name)
    require(fragment('SecurityPoolCommitmentTree', 'MAX_DEPTH', 'VariableDeclaration') ==
            'uint256 private constant MAX_DEPTH = 192', 'Traversal depth')
    require(fragment('RepairAuctionFees', 'SCALE', 'VariableDeclaration') ==
            'uint256 private constant SCALE = 1e18', 'Fee scale')
    require(fragment('RepairAuctionFees', 'accrue') ==
            '{ if (addedFees == 0) return (feesPerLot, remainder); uint256 scaled = addedFees * SCALE + remainder; '
            'return (feesPerLot + scaled / remainingLots, scaled % remainingLots); }', 'Accrual')
    require(fragment('RepairAuctionFees', 'earned') ==
            '{ return (filledLots * feesPerLot) / SCALE; }', 'Payment')
    install = fragment(auction, '_installRepairAuctionCohort')
    require('importing && address(repairAuctionCohort.adapter) == address(0)' in install
            and 'adapter.code.length != 0 && lots != 0' in install
            and 'remainingLots: lots, repPerLot: repPerLot, commitmentPerLot: commitmentPerLot, '
            'unallocatedFeesAttoEth: 0, feesPerLot: 0, feesPerLotRemainder: 0' in install, 'Cohort installation')
    claim = fragment(auction, '_claimRepairAuctionBid')
    require(claim.index('if (bid.claimed) return account.positionId;') <
            claim.index('if (bid.filledLots == 0) return account.positionId;'), 'Repeated claim')
    require(claim.index('if (bid.filledLots == 0) return account.positionId;') <
            claim.index('uint256 fees = _claimCohortFees(cohort, bid.filledLots);') <
            claim.index('cohort.remainingLots -= bid.filledLots;') <
            claim.index('account.feesAttoEth += fees;'), 'Payment order')
    payment = fragment(auction, '_claimCohortFees')
    require(payment.index('(, uint256 newFees, ) = commitmentIndex.claim(cohort.positionId);') <
            payment.index('if (newFees != 0)') <
            payment.index('(cohort.feesPerLot, cohort.feesPerLotRemainder) = RepairAuctionFees.accrue(') <
            payment.index('cohort.unallocatedFeesAttoEth += newFees;') <
            payment.index('fees = RepairAuctionFees.earned(') <
            payment.index('cohort.unallocatedFeesAttoEth -= fees;'), 'Fee balance order')
    require('RepairAuctionFees.accrue(cohort.feesPerLot, cohort.feesPerLotRemainder, newFees, cohort.remainingLots)' in payment
            and 'fees = RepairAuctionFees.earned(filledLots, cohort.feesPerLot)' in payment, 'Claim operands')
    lens = fragment('SecurityPoolCapitalLens', 'repairAuctionPositions')
    require('RepairAuctionFees.accrue(feesPerLot, feesPerLotRemainder, aggregate.ethFees, remainingLots)' in lens
            and 'RepairAuctionFees.earned(bid.filledLots, feesPerLot)' in lens, 'Preview operands')

    require(fragment('SecurityPoolUtils', 'BPS_DENOMINATOR', 'VariableDeclaration') ==
            'uint256 constant BPS_DENOMINATOR = 10_000', 'Basis points')
    require(fragment('SecurityPoolFeePolicy', '_charge') ==
            '{ return Math.mulDiv(principal, annualBpsTimesSeconds, SecurityPoolUtils.BPS_DENOMINATOR * 365 days, Math.Rounding.Ceil); }',
            'Holding charge')
    require(fragment('SecurityPoolFeePolicy', 'purchase') ==
            '{ return Math.max(minimum, _charge(Math.min(cash, principalCash), annualBps * period)); }',
            'Purchase charge')
    streams = 'SecurityPoolCapitalFeeStreams'
    require('schedule.accountedIntegral += ethAmount * releasedThrough;' in fragment(streams, 'addStream')
            and 'schedule.accountedIntegral += releasedFees * duration;' in fragment(streams, '_release')
            and '(_integral(schedule, until, expiredId) - schedule.accountedIntegral) / duration' in fragment(streams, '_preview')
            and 'expired.cumulativeFeesTimesEnd' in fragment(streams, '_integral'), 'Shared fee numerator')
    require(fragment('SecurityPoolCapitalState', '_sendCollateral') ==
            '{ if (amount == 0) return; // Earned timed and resolution fees stay in settlement until a payout needs them. '
            'ISecurityPool pool = ISecurityPool(securityPool()); pool.settlement().withdrawCapitalFees(universeId()); '
            'Collateral.send(pool.collateralToken(), recipient, amount); }', 'Payout trigger')
    require(fragment('SecurityPoolSettlement', 'withdrawCapitalFees') ==
            '{ uint256 amount = universes[universeId].owedCapitalFees; if (amount == 0) return; '
            "require(msg.sender == address(securityPool().capitalLedger(universeId)), 'Only universe capital ledger'); "
            '_payCapitalFees(universeId, amount); }', 'Withdrawal amount')
    require(fragment('SecurityPoolSettlement', '_payCapitalFees') ==
            '{ universes[universeId].owedCapitalFees = 0; Collateral.send(collateralToken(), msg.sender, amount); }',
            'Payment recipient')

    # Keep the Forge build outside the source tree used for the compiler census.
    project = root.parent / 'carry'
    tests = project / 'test'
    tests.mkdir(parents=True)
    library = root / BASE / 'capital/RepairAuctionFees.sol'
    (tests / library.name).write_bytes(library.read_bytes())
    (tests / 'Carry.t.sol').write_bytes((HERE / 'Carry.t.sol').read_bytes())
    result = subprocess.check_output(
        ['forge', 'test', '--offline', '--use', solc, '--fuzz-runs', '10000', '--fuzz-seed', '0x22', '--json'],
        cwd=project)
    cases = json.loads(result)['test/Carry.t.sol:CarryTest']['test_results']
    require(cases['testCarryAcrossClaims()']['status'] == 'Success', 'Carry example failed')
    fuzz = cases['testFuzzTwoClaims(uint64,uint64,uint64,uint64)']
    require(fuzz['status'] == 'Success' and fuzz['kind']['Fuzz']['runs'] == 10000, 'Carry fuzz coverage')
    print('PASS INV-22 library carry example and 10000 seeded two-claim cases')
