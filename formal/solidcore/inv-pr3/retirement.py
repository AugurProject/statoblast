"""Rebind the INV-09 tree queries and Ready guards to the compiler's current AST."""
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from inv09.check import BASE, Projection


def generate(work, output, sources):
    # The historical projection expects flat source keys. Re-index by contract
    # name, preserving the compiler's source IDs, byte ranges and storage layout.
    prefix = BASE + 'securityPool/'
    paths = [key for key in sources if key.startswith((prefix + 'capital/', prefix + 'commitments/'))]
    names = {BASE + Path(key).name: key for key in paths}
    if len(names) != len(paths):
        raise ValueError('Ambiguous retirement source name')
    ast = {name: output['sources'][path] for name, path in names.items()}
    contents = {entry['id']: sources[names[name]]['content'].encode() for name, entry in ast.items()}
    index = BASE + 'SecurityPoolCommitmentIndex.sol'
    projection = Projection(ast, contents, {index: output['contracts'][names[index]]})
    projection.layout()
    body, check = projection.body, projection.check
    history = 'CommitmentHistory' if BASE + 'SecurityPoolCommitmentHistory.sol' in names else 'CommitmentIndex'

    def constant(contract, name, value):
        key = 'SecurityPool' + contract
        decl, = (n for n in ast[BASE + key + '.sol']['ast']['nodes'] if n.get('name') == key)
        field, = (n for n in decl['nodes'] if n.get('name') == name and n.get('constant'))
        check(field['value'], value)

    constant(history, 'ACTIVE_BATCH', '0')
    constant('CommitmentIndex', 'FULL_COMMITMENT', 'false')
    constant('CommitmentIndex', 'RETAINED_ONLY', 'true')
    check(body(history, '_currentRoot'), '{ return currentBatch == 0 ? 0 : roots[currentBatch]; }')
    refresh = body('CommitmentTree', '_refresh')['statements'][-1]['expression']
    check(refresh, 'node.retainedCommitment = left.retainedCommitment + right.retainedCommitment')
    projection.word('refreshRetained', refresh['rightHandSide'],
                    'left.retainedCommitment', '+', 'right.retainedCommitment')
    check(body('CommitmentTree', '_eligibleAmount'), '''{ while (cursor != 0) {
        Node storage node = nodes[cursor];
        if (retained && node.retainedCommitment == 0) return amount;
        if (node.price >= price) return amount + (retained ? node.retainedCommitment : node.commitment);
        if (node.maximumPrice < price) return amount;
        if (nodes[node.right].price < price) cursor = node.right;
        else { amount += retained ? nodes[node.right].retainedCommitment : nodes[node.right].commitment;
        cursor = node.left; } } }''')
    for query, queued in [('eligibleActiveCommitment', True), ('eligibleCommitment', False)]:
        mode = 'RETAINED_ONLY' if queued else 'FULL_COMMITMENT'
        check(body('CommitmentIndex', query), f'''{{ return
            _eligibleAmount(roots[ACTIVE_BATCH], acceptedPrice, FULL_COMMITMENT) +
            _eligibleAmount(_currentRoot(), acceptedPrice, {mode}) +
            _eligibleAmount(roots[nextBatch], acceptedPrice, {mode}); }}''')
        flag = str(queued).lower()
        projection.lines.append(f'def {query} (query : Bool → α → Nat) (active current next : α) : Nat := '
                                f'query false active + query {flag} current + query {flag} next')

    request = body('CommitmentIndex', 'requestRetirement')['statements']
    projection.guard('requestReduces', '(k r : Nat)', request[4]['expression']['arguments'][0],
                     {'leaf.commitment': 'k', 'remainingCommitment': 'r'})
    for stmt, expected in zip(request[6:], [
        '_detach(ACTIVE_BATCH, position.node)', 'position.batch = nextBatch', '_assignRetirementOrder(id)',
        'leaf.retainedCommitment = remainingCommitment', '_insert(nextBatch, position.node)',
        '_syncReservation(id, leaf.commitment - remainingCommitment)',
    ], strict=True):
        check(stmt, expected)
    projection.word('requestReduction', request[-1]['expression']['arguments'][1],
                    'leaf.commitment', '-', 'remainingCommitment')
    preview = body('CommitmentIndex', 'previewRetirement')['statements']
    for stmt, expected in zip(preview[4:9], [
        'result.commitmentReduction = account.commitment - account.remainingCommitment',
        'if (account.remainingCommitment == 0) result.releasedRep = account.rep',
        'result.healthyCommitment = eligibleCommitment(acceptedPrice)',
        'result.spareCommitment = result.healthyCommitment > demand ? result.healthyCommitment - demand : 0',
        'result.queuedAheadCommitment = _queuedAhead(id)',
    ], strict=True):
        check(stmt, expected)
    check(preview[-1], 'result.status = _retirementStatus(result, demand, account.maxHealthyPrice >= acceptedPrice)')
    status = body('CommitmentIndex', '_retirementStatus')['statements']
    check(status[0], 'if (importsOpen) return RetirementStatus.ImportsOpen;')
    projection.guard('demandBlocked', '(healthy demand : Nat)', status[1]['condition'],
                     {'preview.healthyCommitment': 'healthy', 'demand': 'demand'})
    projection.guard('earlierBlocked', '(spare ahead : Nat)', status[2]['condition'],
                     {'preview.spareCommitment': 'spare', 'preview.queuedAheadCommitment': 'ahead'})
    check(status[3], 'uint256 available = preview.spareCommitment - preview.queuedAheadCommitment')
    projection.guard('reductionBlocked', '(price accepted net reduction : Nat)', status[4]['condition'],
                     {'healthy': 'accepted ≤ price', 'available': 'net', 'preview.commitmentReduction': 'reduction'})
    check(status[5], 'return RetirementStatus.Ready')
    for i, blocked in [(1, 'DemandExceedsHealthy'), (2, 'EarlierRequests'), (4, 'InsufficientSpare')]:
        check(status[i]['trueBody'], 'return RetirementStatus.' + blocked)
    retire = body('CommitmentIndex', 'retire')['statements']
    check(retire[0], 'RetirementPreview memory preview = previewRetirement(id, acceptedPrice, demand)')
    check(retire[4], 'if (preview.status != RetirementStatus.Ready) return result')
    check(retire[-4], '_detach(position.batch, position.node)')
    check(retire[-3], 'result.commitment = preview.commitmentReduction')
    check(retire[-2], '_syncReservation(id, 0)')
    check(retire[-1]['condition'], 'leaf.retainedCommitment == 0')
    check(retire[-1]['trueBody']['statements'][-1], 'leaf.retired = true')
    for stmt, expected in zip(retire[-1]['falseBody']['statements'], [
        'leaf.commitment = leaf.retainedCommitment', '_reinsert(position)', 'result.boundaryPositionId = id',
    ], strict=True):
        check(stmt, expected)
    serve = body('CapitalLedger', '_serveRetirement')['statements']
    check(serve[1], 'SecurityPoolCommitmentIndex.Retirement memory result = '
          'commitmentIndex.retire(conservativePrice, demandAttoEth, id)')
    check(serve[3], 'if (result.boundaryPositionId != 0) _repriceAfterRetirement(id)')
    check(body('CapitalLedger', '_repriceAfterRetirement'), '''{
        SecurityPoolCommitmentIndex.Account memory position = commitmentIndex.accountOf(id);
        _replace(id, position.rep, position.commitment); }''')
    check(body('CapitalLedger', '_replace'), '''{
        uint256 maxPrice = maximumHealthyPriceOf(rep, commitment, securityMultiplierBps());
        _replaceAndClear(id, rep, commitment, maxPrice); }''')
    check(body('CapitalState', '_replaceAndClear')['statements'][0],
          'commitmentIndex.replace(id, rep, commitment, maxPrice)')
    demand = body('CapitalLedger', 'setDemand')['statements'][1]
    check(demand['condition'], 'demand > demandAttoEth')
    projection.guard('admissionAllowed', '(demand eligible : Nat)',
                     demand['trueBody']['statements'][1]['expression']['arguments'][0],
                     {'demand': 'demand', 'commitmentIndex.eligibleActiveCommitment(conservativePrice)': 'eligible'})
    (work / 'CurrentSource.lean').write_text('\n'.join([*projection.lines, '', 'end Inv09.Source', '']))
