'''Replay current 0.8.39 REP token and call-history proofs without changing historical evidence.'''

import argparse
from graphlib import CycleError, TopologicalSorter
import hashlib
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
PROOF_ROOT = HERE.parents[1]
ENTRY = 'Rep039BurnProved'
MINT_ENTRY = 'Rep039MintProved'
HISTORY_ENTRY = 'Rep039HistoryProved'
TRANSFER_ENTRY = 'Rep039TransferProved'
DELEGATE_ENTRY = 'Rep039DelegateProved'
APPROVAL_ENTRY = 'Rep039ApprovalProved'
ALLOWANCE_HISTORY_ENTRY = 'Rep039AllowanceHistoryProved'
TOKEN_HISTORY_ENTRY = 'Rep039TokenHistoryProved'
PERMIT_ENTRY = 'Rep039PermitProved'
PERMIT_EXACT_ENTRY = 'Rep039PermitExactProved'
PERMIT_WF_ENTRY = 'Rep039PermitWfProved'
PERMIT_HISTORY_ENTRY = 'Rep039PermitHistoryProved'
CANCELLATION_HISTORY_ENTRY = 'Rep039CancellationHistoryProved'
SIGNED_HISTORY_ENTRY = 'Rep039SignedHistoryProved'
OWNER_ENTRY = 'Rep039OwnerProved'
SOLIDCORE_REVISION = 'b0bdbfa7e1fb70efd0de9fdc55f1550695b63a95'
# Namespace-normalized outputs from pinned main 4e35331bcc, solc0.8.39 and Core b0bdbfa7e1.
MODEL_INPUTS = {
    'Inv39Generated': ('contracts/ReputationToken.sol/ReputationToken.lean',
                       '4701ef0d29bed67abdadb0715d12306a90fb672bbec7bde538c0595c4b818a7b'),
    'Inv32Generated': ('contracts/trading/test/TwoWayConstantProductMathHarness.sol/TwoWayConstantProductMathHarness.lean',
                       '8a2a2cb6c5aa1cad7b3a2eb24e38cd7ce6466fc103af4e2a93fedba55b3d5eeb'),
}

def stage(models, work, proof_root=PROOF_ROOT, current_root=HERE, entry=ENTRY):
    sources = {}
    for path in sorted(proof_root.glob('inv*/*.lean')) + sorted(current_root.glob('Rep039*.lean')):
        sources.setdefault(path.stem, []).append(path)
    model_bytes = {}
    for name, (relative, expected) in MODEL_INPUTS.items():
        if name in sources:
            raise ValueError(f'Generated input shadows a proof module: {name}')
        path = models / relative
        data = path.read_bytes()
        if hashlib.sha256(data).hexdigest() != expected:
            raise ValueError(f'{name}: current generated input hash mismatch: {path}')
        sources[name] = [path]
        model_bytes[name] = data
    contents, imports = {}, {}

    def visit(name):
        if name in contents:
            return
        if name not in sources:
            raise ValueError(f'Missing proof dependency: {name}')
        if len(sources[name]) != 1:
            raise ValueError(f'Duplicate proof module: {name}')
        data = model_bytes[name] if name in model_bytes else sources[name][0].read_bytes()
        contents[name] = data
        dependencies = []
        for line in data.decode().splitlines():
            words = line.split('--', 1)[0].split()
            if words and words[0] == 'import':
                for dependency in words[1:]:
                    if dependency in sources:
                        dependencies.append(dependency)
                    elif dependency.startswith(('Inv', 'Rep039', 'CheckedWordCall')):
                        raise ValueError(f'{name}: missing proof dependency {dependency}')
        imports[name] = dependencies
        for dependency in dependencies:
            visit(dependency)

    visit(entry)
    try:
        order = list(TopologicalSorter({name: imports[name] for name in sorted(contents)}).static_order())
    except CycleError as error:
        raise ValueError(f'Cycle in current REP burn proof dependencies: {error.args[1]}') from error
    work.mkdir(parents=True, exist_ok=True)
    if any(work.glob('*.olean*')):
        raise ValueError('Current REP burn work directory already contains compiled modules')
    for name in order:
        (work / (name + '.lean')).write_bytes(contents[name])
    print(f'Validated two exact current model inputs; staged {len(order)} required source modules', flush=True)
    return order

def replay(models, solidcore, dry_run=False, entry=ENTRY):
    with TemporaryDirectory(prefix='rep039-burn-') as directory:
        work = Path(directory)
        order = stage(models, work, entry=entry)
        if dry_run:
            print('DRY RUN ONLY: no Lean proof checked', flush=True)
            return
        if solidcore is None:
            raise ValueError('SolidCore directory is required for a proof replay')
        revision = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=solidcore, text=True).strip()
        if revision != SOLIDCORE_REVISION:
            raise ValueError(f'SolidCore revision mismatch: expected {SOLIDCORE_REVISION}, got {revision}')
        lean_path = subprocess.check_output(['lake', 'env', 'printenv', 'LEAN_PATH'], cwd=solidcore, text=True).strip()
        env = {**os.environ, 'LEAN_PATH': str(work) + os.pathsep + lean_path}
        for name in order:
            print(name, flush=True)
            subprocess.run(['lean', '--root=' + str(work), '-s', '131072', '-DwarningAsError=true',
                            '-o', work / (name + '.olean'), work / (name + '.lean')],
                           cwd=solidcore, env=env, check=True)

def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('models', type=Path)
    parser.add_argument('solidcore', nargs='?', type=Path)
    parser.add_argument('--dry-run', action='store_true')
    parser.add_argument('--with-mint', action='store_true', help='Also replay current mint, cap-guard necessity and unused capacity')
    parser.add_argument('--with-history', action='store_true', help='Also replay current successful/reverted call histories and their mint budget')
    parser.add_argument('--with-transfer', action='store_true', help='Also replay current public transfer and interleaved token histories')
    parser.add_argument('--with-delegate', action='store_true', help='Also replay current delegated transfer and allowance semantics')
    parser.add_argument('--with-approval', action='store_true', help='Also replay current public approval framing and approval histories')
    parser.add_argument('--with-allowance-history', action='store_true', help='Also replay current interleaved approval/delegated histories from initial storage invariants')
    parser.add_argument('--with-token-history', action='store_true', help='Also replay current five-method token histories and their derived mint budget')
    parser.add_argument('--with-permit', action='store_true', help='Also replay current public permit storage framing and real-signature selector cases')
    parser.add_argument('--with-permit-exact', action='store_true', help='Also replay the exact current permit nonce update and derived checked-mode bound')
    parser.add_argument('--with-permit-wf', action='store_true', help='Also replay current permit storage/transient well-formedness preservation')
    parser.add_argument('--with-permit-history', action='store_true', help='Also replay current six-method histories with derived physical/transient prefix invariants')
    parser.add_argument('--with-cancellation-history', action='store_true', help='Also replay current cancellation framing and seven-method token histories')
    parser.add_argument('--with-signed-history', action='store_true', help='Also replay current ERC-3009 signed transfers and nine-method token histories')
    parser.add_argument('--with-owner-caller', action='store_true', help='Also replay current mint/burn/initializer caller authority derived from full source execution')
    args = parser.parse_args(argv)
    if not args.dry_run and args.solidcore is None:
        parser.error('solidcore is required unless --dry-run is set')
    entry = ENTRY
    if args.with_owner_caller:
        entry = OWNER_ENTRY
    elif args.with_signed_history:
        entry = SIGNED_HISTORY_ENTRY
    elif args.with_cancellation_history:
        entry = CANCELLATION_HISTORY_ENTRY
    elif args.with_permit_history:
        entry = PERMIT_HISTORY_ENTRY
    elif args.with_permit_wf:
        entry = PERMIT_WF_ENTRY
    elif args.with_permit_exact:
        entry = PERMIT_EXACT_ENTRY
    elif args.with_permit:
        entry = PERMIT_ENTRY
    elif args.with_token_history:
        entry = TOKEN_HISTORY_ENTRY
    elif args.with_allowance_history:
        entry = ALLOWANCE_HISTORY_ENTRY
    elif args.with_approval:
        entry = APPROVAL_ENTRY
    elif args.with_delegate:
        entry = DELEGATE_ENTRY
    elif args.with_transfer:
        entry = TRANSFER_ENTRY
    elif args.with_history:
        entry = HISTORY_ENTRY
    elif args.with_mint:
        entry = MINT_ENTRY
    replay(args.models.resolve(), args.solidcore.resolve() if args.solidcore else None, args.dry_run, entry=entry)

if __name__ == '__main__':
    main()
