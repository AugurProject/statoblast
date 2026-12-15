import unittest

import replay_8310 as replay


class ReplayAudit(unittest.TestCase):
    def setUp(self):
        self.lines = [
            "'Inv48.Main8310.scriptedTrace_sound' depends on axioms: [propext, Classical.choice, Quot.sound]",
            "'Inv48.Main8310.publicMinimumTrace_sound' depends on axioms: [propext, Classical.choice, Quot.sound]",
            'PASS zero', 'PASS liquidation', 'PASS success', 'PASS overflow',
        ]

    def test_auction_revision_scope(self):
        for groups, revision in [(['auction', 'feed'], replay.AUCTION_MAIN), (['auction'], 'HEAD')]:
            with self.assertRaisesRegex(ValueError, 'Only the auction group'):
                replay.replay(None, groups, revision)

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
