"""Replay selected main 8310f23 projections without changing historical proof inputs."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
MAIN = '8310f23a4b1800a005b1444e29bbe0500b3af5e8'
AUCTION_MAIN = '5959f91315e5e728f0c47dd977d31a09f52d297c'
CORE = 'e35dfa436c3855f16a9ed15d251ec5c640dd4399'
MODEL = 'b6f706543ae736bb1f34a73c6f9a1b2500aa8357134561dd3f0b77d9a5a89238'
FEED = 'contracts/statoblast/oracle/SharedPoolPriceFeed.sol'


SOURCE_PINS = {
    'clock': {
        'statoblast/escalation/EscalationGame.sol':
            'ccfd5e4a30daf4303ffead138e807ae47a8a0b42ec13f09cfddfce4bfa795136',
        'statoblast/securityPool/fork/SecurityPoolForkCoordinator.sol':
            'c4628e90077daad145465657580ffacd6292bacb6b03391bc172a8f3084542e5',
    },
    'trading': {
        'trading/TwoWayConstantProductPair.sol':
            '9042e61b5e34d1009b410e11f23c2725c6aed8d7c522ae9fd2b734e4bef7d06d',
        'trading/TwoWayConstantProductRouter.sol':
            '87bd3f40dc412ce946da6f61fb670e70d7db0482d3f8fe7a2faf89a0799ae8c1',
        'ERC20.sol':
            'bbb2d395360502d7badc0a6534d39ff6940e0332f48a3f2c0fc25f840a345a68',
    },
    'history': {
        'statoblast/securityPool/capital/SecurityPoolCapitalLedger.sol':
            'c66fd313a9ae2dcc66784eb1422df9e3a505ea606c25f805408e6a96eb9be9ad',
        'statoblast/securityPool/commitments/SecurityPoolCommitmentIndex.sol':
            '97cfdc3823c48a0dd5ed877a76dcc99379effa818b1ddbbdda7caf408f3d3b83',
        'ReputationToken.sol':
            'bf0b4fdad3b70f8155c9442106543e29c4eb18d133824007f1b87ebd95e08ef0',
        'ERC20.sol':
            'bbb2d395360502d7badc0a6534d39ff6940e0332f48a3f2c0fc25f840a345a68',
        'Zoltar.sol':
            'c4b121609a447e81ac66fc592f6d2b21277234cc90c98dfec29a4fe7961fc6df',
    },
    'sale': {
        'statoblast/securityPool/fork/SecurityPoolForkCoordinator.sol':
            'c4628e90077daad145465657580ffacd6292bacb6b03391bc172a8f3084542e5',
        'statoblast/securityPool/repair/SecurityPoolRepairAuction.sol':
            '564fc9bd28ae6457f9a990236b76c3b469a47b6cc33881e8099b76dd48bea2eb',
        'statoblast/securityPool/capital/SecurityPoolCapitalAuction.sol':
            '30eccdf13b93620e273096a8c7d499a1eb40d63c910e36631c344c84cdaa8a6f',
    },
}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def generate(core, work, solc, groups, revision=MAIN):
    if 'events' in groups:
        source = 'solidity/ts/tests/eventReplay/eventReplayModel.ts'
        data = subprocess.check_output(['git', 'show', MAIN + ':' + source], cwd=HERE)
        require(hashlib.sha256(data).hexdigest() == '571b8bdc5ff7bb18e10232ee6a5a5ad03dbb173942e54dd328c73f271be946f4',
                'Replay model drift')
        if set(groups) == {'events'}:
            return
    archive = subprocess.check_output(['git', 'archive', revision, 'solidity/contracts'], cwd=HERE.parents[2])
    subprocess.run(['tar', '-x', '-C', work], input=archive, check=True)
    root = work / 'profile'
    vendor = 'contracts/statoblast/openOracle/openzeppelin/contracts/'
    for source in (work / 'solidity/contracts').rglob('*.sol'):
        key = source.relative_to(work / 'solidity').as_posix()
        data = source.read_bytes()
        if key.startswith('contracts/statoblast/openOracle/'):
            data = data.replace(b'pragma solidity 0.8.28;', b'pragma solidity 0.8.39;', 1)
        if key in ('contracts/statoblast/WETH9.sol', 'contracts/statoblast/Multicall3.sol'):
            data = data.replace(b'pragma solidity 0.8.35;', b'pragma solidity 0.8.39;', 1)
        paths = [key]
        if key.startswith(vendor):
            paths.append('@openzeppelin/contracts/' + key.removeprefix(vendor))
        for path in paths:
            (root / path).parent.mkdir(parents=True, exist_ok=True)
            (root / path).write_bytes(data)
    if 'feed' in groups:
        render(core, root, solc, FEED, 'SharedPoolPriceFeed', 'Target77_2', 'Feed', MODEL)
    if 'question' in groups:
        render(core, root, solc, 'contracts/ZoltarQuestionData.sol', 'ZoltarQuestionData',
               'Inv45Generated', 'Inv45Generated', 'e5416dce59c6bbb3842ca9ebbaa4e9fa10fb58d036bd7ce1265e998e950e238e')
    if 'fork' in groups:
        render(core, root, solc, 'contracts/Zoltar.sol', 'Zoltar', 'Inv40Generated', 'Inv40Generated',
               '398987fb9f0af9a3057335478f67c2bdf16df3dc2c74e28fe2dea533d60b76e1')
    for group in groups:
        for path, digest in SOURCE_PINS.get(group, {}).items():
            data = (root / 'contracts' / path).read_bytes()
            require(hashlib.sha256(data).hexdigest() == digest, f'{group} source drift: {path}')
    if 'auction' in groups:
        import auction_8310
        auction_8310.check(root, solc)


def render(core, root, solc, key, name, suffix, module, digest):
    sys.path[:0] = [str(HERE.parent), str(core / 'prototypes/source'), str(core / 'scripts')]
    from check_contracts import read_ast, order_bases, name_synthetic_declarations
    from assembly import lower_assembly
    from call_types import preserve_numeric_call_types
    from project import project
    from solc_ast_to_lean_source import render_module

    flat = root / 'Flat.sol'
    subprocess.run(['forge', 'flatten', '--root', root, '-j', '1', root / key, '-o', flat],
                   cwd=root, check=True, env={**os.environ, 'FOUNDRY_SOLC': solc, 'FOUNDRY_OFFLINE': 'true'})
    text = flat.read_text()
    try:
        ast = read_ast(solc, {'Flat.sol': text})['Flat.sol']
    except ValueError as error:
        if 'Definition of base has to precede' not in str(error):
            raise
        text = order_bases(text, solc)
        ast = read_ast(solc, {'Flat.sol': text})['Flat.sol']
    if key == FEED:
        check_routes(ast, text.encode())
    namespace = 'SolidCore.Solidity.' + suffix
    selected, _ = preserve_numeric_call_types(project(ast, name))
    target = name_synthetic_declarations(lower_assembly(selected))
    code = render_module(target, key, name, namespace, True,
                         analyzed_solc_028=False, analyzed_solc_039=True)
    model = 'import SolidCore.Solidity.Checked\n' + code + f'''
#eval match SolidCore.Solidity.TypeCheck.CheckedInput.contract {namespace}.importedSourceUnit {json.dumps(name)} with
      | .ok contract => if (contract.program.constructorFunctionFor? contract.decl).isSome then "PASS" else "FAIL constructor translation"
      | .error e => "FAIL " ++ reprStr e
'''
    require(hashlib.sha256(model.encode()).hexdigest() == digest, f'{module} model drift')
    (root.parent / (module + '.lean')).write_text(model)
    flat.unlink()


def check_routes(ast, source):
    sys.path.insert(0, str(HERE.parent / 'inv48/CurrentFunding'))
    from bind_source import declaration, descendants

    def fragment(node):
        start, length, _ = map(int, node['src'].split(':'))
        return source[start:start + length].decode()

    feed = declaration(ast, 'ContractDefinition', 'SharedPoolPriceFeed')

    def fn(name):
        return declaration(feed, 'FunctionDefinition', name)

    def call(caller, target, args):
        calls = [node for node in descendants(fn(caller)['body'])
                 if node.get('nodeType') == 'FunctionCall'
                 and node['expression'].get('referencedDeclaration') == target['id']]
        require(len(calls) == 1 and list(map(fragment, calls[0]['arguments'])) == args,
                f"Unexpected {caller} -> {target['name']}")

    params = ['proposedRepPerEthPrice', 'requestedInitialAttoWeth', 'bountyAttoEth']
    call('requestSecurityPoolPrice', fn('_requestPrice'), params + ['getSettlementCallbackGasLimit()'])
    call('requestSecurityPoolPriceWithOperations', fn('_requestPrice'), params + ['uint32(callbackGas)'])
    call('_requestPrice', fn('_quoteReportFunding'), params)
    call('_quoteReportFunding', fn('minimumToken1ReportAttoEthForPrice'), params[:1])
    statements = fn('_quoteReportFunding')['body']['statements']
    require(list(map(fragment, statements[1:3])) == [
        'quote.collateralAmount = requestedInitialAttoWeth',
        'quote.repAttoRep = Math.mulDiv(quote.collateralAmount, proposedRepPerEthPrice, '
        'SecurityPoolUtils.PRICE_PRECISION, Math.Rounding.Ceil)',
    ], 'Unexpected funding operands')
    call('_requestPrice', fn('_submitReport'), ['msg.sender', 'quote.collateralAmount',
         'quote.repAttoRep', 'quote.haltAttoEth', 'bountyAttoEth', 'callbackGasLimit'])
    token = declaration(ast, 'ContractDefinition', 'ERC20')
    call('_submitReport', declaration(token, 'FunctionDefinition', 'transferFrom'),
         ['sponsor', 'address(this)', 'repAmount'])


STANDARD = frozenset({'propext', 'Classical.choice', 'Quot.sound'})
GROUPS = {
    'clock': ['inv15/Clock8310'],
    'trading': ['inv-pr3/Trading8310'],
    'history': ['inv-pr3/History8310', 'inv-pr3/Migration8310'],
    'sale': ['inv-pr3/Sale8310'],
    'events': ['inv53/Canonical8310'],
    'feed': ['inv03/Inv03Budget', 'inv48/Inv48Minimum', 'inv48/Main8310/Bounds', 'Feed', 'inv48/Main8310/Public'],
    'question': ['Inv45Generated', 'inv45/Inv45Model', 'inv45/Qst01CreationBoundary'],
    'fork': ['Inv40Generated', 'inv40/Fork8310', 'inv40/Inv40Thresholds', 'inv40/Admission8310'],
    'auction': ['inv22/Current/Accumulator', 'inv22/Current/Cohort', 'inv61/Current/Award',
                'inv61/Current/IndexFees', 'inv61/Current/ParentPath8310',
                'inv50/Current/PeriodFee', 'inv-pr3/FeeBoundaries8310'],
}
PROP = frozenset({'propext'})
QUOT = PROP | {'Quot.sound'}
ROOTS = {
    'History8310': {'History8310.retirement': STANDARD, 'History8310.coherent': STANDARD,
                    'History8310.afterBurn': frozenset()},
    'Migration8310': {'Migration8310.' + name: QUOT for name in ('unique', 'limits', 'siblings')},
    'Trading8310': {'Trading8310.' + name: STANDARD for name in
                    ('swept', 'locked', 'initialMints', 'entry', 'exit')},
    'Sale8310': {'Sale8310.preparation': PROP, 'Sale8310.closing': STANDARD,
                 'Sale8310.expired': STANDARD, 'Sale8310.ownChoice': STANDARD},
    'Clock8310': {'Inv15.Main8310.running': QUOT, 'Inv15.Main8310.native_roundtrip': STANDARD,
                  'Inv15.Main8310.logical_roundtrip': STANDARD, 'Inv15.Main8310.preparation': PROP,
                  'Inv15.Main8310.reporting': PROP},
    'Canonical8310': {'Inv53.replacement': PROP, 'Inv53.emitter_frame': QUOT},
    'Inv40Generated': {},
    'Fork8310': {},
    'Inv40Thresholds': {},
    'Admission8310': {'Inv40.Admission8310.' + name: STANDARD for name in ('threshold', 'admission', 'genesis')},
    'PeriodFee': {},
    'FeeBoundaries8310': {'Inv50.Current.individual_lead': STANDARD, 'Inv50.Current.carried_release': frozenset(),
                          'Inv59.payout_trigger': PROP, 'Inv59.exceeds_shortfall': PROP},
    'Accumulator': {'Inv22Current.fee_is_lots_times_accumulator': frozenset()},
    'Cohort': {'Inv22Current.' + name: QUOT for name in
               ('claim_covers', 'run_covers', 'catalogue', 'remainder_below_unit')},
    'Award': {'Inv22Current.' + name: QUOT for name in
              ('preview_is_payment', 'award_payments', 'order_independent', 'preview_before_each_claim', 'award_shortfall')},
    'IndexFees': {'Inv61.IndexFees.' + name: QUOT for name in
                  ('touch_preview', 'auction_preview_payment', 'rounding_examples', 'failure_examples')},
    'ParentPath8310': {'Inv61.IndexFees.' + name: QUOT for name in
                       ('walks', 'storage_preview', 'storage_award')},
    'Inv03Budget': {},
    'Inv48Minimum': {'Inv48.' + name: STANDARD for name in ('sufficient', 'monotonePrice', 'initialRep')},
    'Bounds': {'Inv48.Main8310.' + name: STANDARD for name in
               ('constructor_boundary', 'domain', 'least_and_monotone', 'transfer')},
    'Inv45Generated': {},
    'Inv45Model': {},
    # The original recursive audit checks the types of these two evaluator facts.
    'Qst01CreationBoundary': {'Qst01.creationClockBoundaries': STANDARD | {
        'Qst01.creationClockBoundaries._native.native_decide.ax_1_1',
        'Inv45.existsChecked._native.native_decide.ax_1_1✝',
    }},
    'Feed': {},
    'Public': {'Inv48.Main8310.' + name: STANDARD for name in
               ('scriptedTrace_sound', 'publicMinimumTrace_sound')},
}
ROOTS['Trading8310']['Trading8310.swept'] = PROP
ROOTS['Bounds']['Inv48.Main8310.constructor_boundary'] = QUOT
ROOTS['Award']['Inv22Current.preview_is_payment'] = frozenset()
ROOTS['IndexFees']['Inv61.IndexFees.rounding_examples'] = PROP
ROOTS['IndexFees']['Inv61.IndexFees.failure_examples'] = PROP
MARKERS = {
    'Inv40Generated': ['"PASS"'],
    'Fork8310': ['PASS unknown and forked', 'PASS siblings, duplicates and rollback'],
    'Inv45Generated': ['"PASS"'],
    'Feed': ['"PASS"'],
    'Public': ['PASS zero', 'PASS liquidation', 'PASS success', 'PASS overflow'],
}


def audit(module, output):
    expected = ROOTS[module].copy()
    markers = []
    for line in re.sub(r',\n +', ', ', output).splitlines():
        match = re.fullmatch(r"'([\w.]+)' depends on axioms: \[(.*)\]", line)
        empty = re.fullmatch(r"'([\w.]+)' does not depend on any axioms", line)
        if empty:
            require(expected.pop(empty.group(1), None) == frozenset(), line)
        elif match:
            name, axioms = match.groups()
            require(expected.pop(name, None) == frozenset(axioms.split(', ')), line)
        elif line:
            markers.append(line)
    require(not expected, f'Missing {module} reports: {sorted(expected)}')
    require(markers == MARKERS.get(module, []), f'Unexpected {module} output: {markers}')


def replay(core, groups, revision=MAIN):
    require(revision == MAIN or (revision == AUCTION_MAIN and groups == ['auction']),
            'Only the auction group is ported to the second revision')
    lean = os.environ.get('LEAN', 'lean')
    solc = os.environ.get('SOLC_039', 'solc')
    require(subprocess.check_output([lean, '--version'], text=True).startswith('Lean (version 4.36.0,'),
            'Expected Lean 4.36.0')
    require('Version: 0.8.39+commit.ce47f2c8.' in subprocess.check_output([solc, '--version'], text=True),
            'Expected solc 0.8.39')
    require(subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=core, text=True).strip() == CORE,
            'SolidCore revision drift')
    subprocess.run(['git', 'diff', '--exit-code', 'HEAD'], cwd=core, check=True)
    libraries = subprocess.check_output(['lake', 'env', 'printenv', 'LEAN_PATH'], cwd=core, text=True).strip()
    with tempfile.TemporaryDirectory(prefix='inv48-8310-') as directory:
        work = Path(directory)
        generate(core, work, solc, groups, revision)
        modules = [path for group in groups for path in GROUPS[group]]
        for path in modules:
            module = Path(path).name
            if '/' in path:
                source = HERE.parent / (path + '.lean')
                (work / source.name).write_bytes(source.read_bytes())
            result = subprocess.run(
                [lean, '--root=' + directory, '-s', '131072', '-DwarningAsError=true',
                 '-o', work / (module + '.olean'), work / (module + '.lean')],
                cwd=core, env={**os.environ, 'LEAN_PATH': directory + os.pathsep + libraries},
                text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
            print(result.stdout, end='', flush=True)
            result.check_returncode()
            audit(module, result.stdout)
    for group in groups:
        count = sum(len(ROOTS[Path(path).name]) for path in GROUPS[group])
        print(f'{revision} {group}: {count} audited roots')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('core', type=Path)
    parser.add_argument('--group', choices=GROUPS, action='append')
    parser.add_argument('--revision', choices=[MAIN, AUCTION_MAIN], default=MAIN)
    args = parser.parse_args()
    replay(args.core.resolve(), args.group or list(GROUPS), args.revision)
