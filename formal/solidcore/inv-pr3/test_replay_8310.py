import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import replay_8310 as replay


class ReplayAudit(unittest.TestCase):
    def setUp(self):
        self.lines = [
            "'Inv48.Main8310.scriptedTrace_sound' depends on axioms: [propext, Classical.choice, Quot.sound]",
            "'Inv48.Main8310.publicMinimumTrace_sound' depends on axioms: [propext, Classical.choice, Quot.sound]",
            'PASS zero', 'PASS liquidation', 'PASS success', 'PASS overflow',
        ]

    def test_exact_revisions(self):
        with self.assertRaisesRegex(ValueError, 'Unpinned main revision'):
            replay.replay(None, ['auction'], 'HEAD')
        self.assertNotEqual(replay.FEED_MODELS[replay.MAIN], replay.FEED_MODELS[replay.MAIN_5959])
        self.assertEqual(len(replay.HISTORY_5959), 2)
        for path, digest in replay.HISTORY_5959.items():
            self.assertNotEqual(replay.SOURCE_PINS['history'][path], digest)

    def test_registered_source_groups(self):
        for group in ('clock', 'sale', 'trading', 'history'):
            self.assertTrue(replay.SOURCE_PINS[group])
            for path in replay.GROUPS[group]:
                module = path.rsplit('/', 1)[-1]
                with self.subTest(module=module):
                    with self.assertRaises(ValueError):
                        replay.audit(module, '')
                    with self.assertRaises(ValueError):
                        replay.audit(module, "'unexpected' depends on axioms: [sorryAx]")

    def test_new_roots_fail_closed(self):
        for module in ('ChildSupply', 'Exposure', 'Audit', 'Reprice', 'ClaimPrefix', 'Anchors', 'BidClaim'):
            with self.subTest(module=module):
                with self.assertRaises(ValueError):
                    replay.audit(module, '')
                bad = next(iter(replay.ROOTS[module]))
                with self.assertRaises(ValueError):
                    replay.audit(module, f"'{bad}' depends on axioms: [sorryAx]")

    def test_clone_cases_required(self):
        for missing in ('testPlain()', 'testOperations()', 'testBoundaries()'):
            with self.subTest(missing=missing), TemporaryDirectory() as work:
                cases = {key: {'status': 'Success'} for key in
                         ('testPlain()', 'testOperations()', 'testBoundaries()') if key != missing}
                result = {'test/Funding.t.sol:FundingTest': {'test_results': cases}}
                with patch.object(replay.subprocess, 'check_output', return_value=json.dumps(result)):
                    with self.assertRaisesRegex(ValueError, 'Funding clone tests'):
                        replay.funding_tests(Path(work), 'solc')

    def test_exact_reports(self):
        replay.audit('Public', '\n'.join(self.lines))

    def test_omissions_and_duplicates(self):
        for i in range(len(self.lines)):
            with self.subTest(i=i):
                with self.assertRaises(ValueError):
                    replay.audit('Public', '\n'.join(self.lines[:i] + self.lines[i+1:]))
                with self.assertRaises(ValueError):
                    replay.audit('Public', '\n'.join(self.lines + [self.lines[i]]))

    def test_unapproved_or_missing_axiom(self):
        for replacement in ['sorryAx', 'propext', 'native_decide', 'Lean.ofReduceBool']:
            with self.subTest(replacement=replacement), self.assertRaises(ValueError):
                replay.audit('Public', '\n'.join(self.lines).replace('Quot.sound', replacement))

    def test_question_facts_are_root_specific(self):
        report = """'Qst01.creationClockBoundaries' depends on axioms: [propext,
 Classical.choice,
 Quot.sound,
 Qst01.creationClockBoundaries._native.native_decide.ax_1_1,
 Inv45.existsChecked._native.native_decide.ax_1_1✝]"""
        replay.audit('Qst01CreationBoundary', report)
        with self.assertRaises(ValueError):
            replay.audit('Qst01CreationBoundary', report.replace('existsChecked', 'unrelated'))
        with self.assertRaises(ValueError):
            replay.audit('Public', report + '\n' + '\n'.join(self.lines))
