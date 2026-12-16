"""Fail-closed audit coverage for the current generated funding replay."""

import importlib.util
from pathlib import Path
import unittest
import tempfile

SPEC = importlib.util.spec_from_file_location(
    'inv48_current_generated',
    Path(__file__).parent / 'inv48/CurrentFunding/replay_generated.py',
)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class CurrentGeneratedAuditTests(unittest.TestCase):
    def test_create_frame_audit(self):
        names = {'frozenHead', 'encode', 'create'}
        self.assertEqual(MODULE.ROOTS.get('Inv48CreateFrame'), names)
        output = '\n'.join(
            f"'Inv48.CreateFrame.{name}' depends on axioms: [propext, Classical.choice, Quot.sound]"
            for name in sorted(names))
        MODULE.audit('Inv48CreateFrame', output)
        for invalid in [output.replace('Quot.sound', 'sorryAx'), output + '\n' + output,
                        output.replace('CreateFrame.encode', 'CreateFrame.other')]:
            with self.assertRaises(ValueError):
                MODULE.audit('Inv48CreateFrame', invalid)

    def test_public_success_trace_audit(self):
        names = {'rounded', 'maximum', 'suffix', 'appendRun', 'pop', 'publicEight',
                 'recorded', 'zeroImmutable', 'publicTraces'}
        self.assertEqual(MODULE.ROOTS.get('Inv48Success'), names)
        output = '\n'.join(
            f"'Inv48.Success.{name}' depends on axioms: [propext, Classical.choice, Quot.sound]"
            for name in sorted(names))
        MODULE.audit('Inv48Success', output)
        for invalid in [output.replace('Quot.sound', 'Lean.ofReduceBool'), output + '\n' + output,
                        output.replace('Success.publicTraces', 'Success.other')]:
            with self.assertRaises(ValueError):
                MODULE.audit('Inv48Success', invalid)

    def test_public_checkpoint_environments(self):
        names = {'observe', 'echo', 'afterCode', 'collateral', 'repSeed',
                 'finalCode', 'middleCode', 'pair', 'rollback'}
        self.assertEqual(MODULE.ROOTS.get('Inv48Checkpoint'), names)
        output = '\n'.join(
            f"'Inv48.Checkpoint.{name}' depends on axioms: [propext, Classical.choice, Quot.sound]"
            for name in sorted(names))
        MODULE.audit('Inv48Checkpoint', output)
        for invalid in [output.replace('Quot.sound', 'sorryAx'), output + '\n' + output,
                        output.replace('Checkpoint.pair', 'Checkpoint.other')]:
            with self.assertRaises(ValueError):
                MODULE.audit('Inv48Checkpoint', invalid)

    def test_escrow_bindings_are_mandatory(self):
        module = 'Inv48EscrowBindings'
        roots = {'scalar_entry', 'arguments', 'creation'}
        self.assertEqual(MODULE.ROOTS.get(module), roots)
        reports = [
            f"'Inv48.EscrowBindings.{name}' depends on axioms: [propext, Classical.choice, Quot.sound]"
            for name in sorted(roots)
        ]
        marker = '"CURRENT_ESCROW_RETURNS_PASS"'
        output = '\n'.join([marker, *reports])
        MODULE.audit(module, output)
        for invalid in [output.replace(marker, ''), output + '\n' + marker,
                        output.replace('Classical.choice', 'sorryAx'), output.replace(reports[0], ''),
                        output + '\n' + reports[0]]:
            with self.assertRaises(ValueError):
                MODULE.audit(module, invalid)

    def test_public_rejection_roots_are_exact_and_fail_closed(self):
        roots = {
            'list_reverts', 'block_reverts', 'capture_reverts', 'call_reverts',
            'reaches_reverts', 'reached_zero_reverts', 'reached_overflow_reverts',
            'minimum_zero_reverts', 'zero_minimum_witness', 'public_call_reverts',
            'production_public_zero_reverts', 'production_public_overflow_reverts',
            'production_public_zero_minimum_reverts',
            'minimum_entry_zero_reverts', 'minimum_selector_zero_reverts',
            'production_minimum_zero_reverts', 'uncertainty_guard_reverts', 'uncertainty_body_reverts',
            'uncertainty_wrapper_reverts', 'minimum_entry_uncertainty_reverts',
            'minimum_selector_uncertainty_reverts',
            'zero_liquidation_wrapper', 'zero_liquidation_block_reverts',
            'minimum_entry_zero_liquidation_reverts', 'minimum_selector_zero_liquidation_reverts',
            'minimum_helpers_overflow_reverts', 'minimum_selector_helpers_overflow_reverts',
            'minimum_entry_success_return', 'minimum_selector_catalogue_success',
            'minimum_rounded_reverts', 'observed_helpers_overflow',
            'initial_rep_callee_binding', 'initial_rep_transfer_binding',
            'void_call_locals',
            'escrow_pull_locals',
            'escrow_getters_rep',
            'escrow_create_expr_locals',
            'escrow_create_rep',
            'escrow_cleanup_identity',
            'escrow_prefix_rep_operand',
            'escrow_prefix_source',
            'initial_rep_finished_operand',
            'request_initial_rep_operand',
            'request_catalogue_initial_rep',
            'liquidation_wrapper_scoped',
            'liquidation_block_success',
            'minimum_prefix_constructed',
            'minimum_selector_overflow_reverts',
            'public_block_arguments_finished',
            'plain_request_numeric_finished',
            'plain_route_numeric_finished',
            'operations_callback_request_finished',
            'operations_request_finished',
            'operations_route_finished',
            'plain_catalogue_initial_rep',
            'operations_catalogue_initial_rep',
            'scripted_success_witness',
            'collateral_environment_transcript',
            'concreteReportObservation',
            'concreteAggregateObservation',
            'concreteRepObservation',
            'concrete_echo_code',
            'concreteCollateralEnvironment',
            'concrete_collateral_transcript',
            'collateral_scalar_transcript',
            'rep_scalar_transcript',
            'minimum_environment_transcripts',
            'minimum_selector_observed_overflow_reverts',
            'escrow_getters_escrow',
            'escrow_creation_environment_from_bindings',
            'escrow_create_scalar_destination',
            'overflow_numeric_domain_nonempty',
            'overflowRepObservation',
            'scriptedTrace_sound',
            'publicMinimumTrace_sound',
            'scriptedTrace_runWith',
            'minimumTrace_catalogue',
            'publicCloneState_code',
            'publicClone_initial_helper_size',
            'publicClone_initial_helper_target',
        }
        self.assertEqual(MODULE.ROOTS.get('Inv48PublicRejection'), roots)
        self.assertEqual(MODULE.EXACT_AXIOMS['Inv48PublicRejection'], {
            name: frozenset({'propext'}) if name in {'escrow_prefix_source', 'overflow_numeric_domain_nonempty'} else MODULE.STANDARD_AXIOMS
            for name in roots
        })
        reports = [
            f"'Inv48.PublicRejection.{name}' depends on axioms: [propext, Classical.choice, Quot.sound]"
            for name in sorted(roots) if name not in {'escrow_prefix_source', 'overflow_numeric_domain_nonempty'}
        ]
        reports.append("'Inv48.PublicRejection.escrow_prefix_source' depends on axioms: [propext]")
        reports.append("'Inv48.PublicRejection.overflow_numeric_domain_nonempty' depends on axioms: [propext]")
        output = '\n'.join(reports)
        MODULE.audit('Inv48PublicRejection', output)
        for row in reports:
            for invalid in [output.replace(row, ''), output + '\n' + row,
                            output.replace(row, row.replace('[', '[sorryAx, ')),
                            output.replace(row, row.replace('[', '[Lean.ofReduceBool, '))]:
                with self.assertRaises(ValueError):
                    MODULE.audit('Inv48PublicRejection', invalid)

    def test_public_concrete_examples_are_exact_and_fail_closed(self):
        markers = ['CURRENT_PUBLIC_CONCRETE_SUCCESS_PASS', 'CURRENT_PUBLIC_CONCRETE_OVERFLOW_PASS']
        output = '\n'.join(markers)
        MODULE.audit_public_concrete_examples(output)
        for marker in markers:
            for invalid in [output.replace(marker, ''), output + '\n' + marker,
                            output.replace(marker, marker.replace('PASS', 'FAIL')),
                            output + '\nFAIL public concrete execution']:
                with self.assertRaises(ValueError):
                    MODULE.audit_public_concrete_examples(invalid)

    def test_initial_rep_prefix_site_is_exact_and_fail_closed(self):
        marker = '"CURRENT_INITIAL_REP_PREFIX_PASS"'
        MODULE.audit_initial_rep_prefix_site(marker)
        for invalid in ['', marker + '\n' + marker,
                        marker.replace('PASS', 'FAIL'),
                        marker + '\n"FAIL initial REP prefix source"']:
            with self.assertRaises(ValueError):
                MODULE.audit_initial_rep_prefix_site(invalid)

    def test_public_minimum_selector_site_is_exact_and_fail_closed(self):
        marker = '"CURRENT_PUBLIC_MINIMUM_ENTRY_PASS"'
        MODULE.audit_public_minimum_site(marker)
        for invalid in ['', marker + '\n' + marker,
                        marker.replace('PASS', 'FAIL'),
                        '"FAIL public minimum entry"']:
            with self.assertRaises(ValueError):
                MODULE.audit_public_minimum_site(invalid)

    def test_catalogue_roots_are_exact_and_fail_closed(self):
        roots = {
            'least_minimum', 'supplied_rep', 'minimum_execution',
            'initial_rep_execution', 'zero_guard_reverts', 'rep_bound_reverts',
        }
        self.assertEqual(MODULE.ROOTS.get('Inv48Catalogue'), roots)
        reports = [
            f"'Inv48.Catalogue.{name}' depends on axioms: [propext, Classical.choice, Quot.sound]"
            for name in sorted(roots)
        ]
        output = '\n'.join(reports)
        MODULE.audit('Inv48Catalogue', output)
        for row in reports:
            for invalid in [output.replace(row, ''), output + '\n' + row,
                            output.replace(row, row.replace('[', '[sorryAx, ')),
                            output.replace(row, row.replace('[', '[Lean.ofReduceBool, '))]:
                with self.assertRaises(ValueError):
                    MODULE.audit('Inv48Catalogue', invalid)

    def test_token_custody_roots_are_exact_and_fail_closed(self):
        roots = {
            'read_store', 'transfer_effects', 'maximum_unspent',
            'approval_effects', 'assignment_write', 'adopted_token_word', 'adoption_preserves_immutables',
        }
        self.assertEqual(MODULE.ROOTS.get('Inv48TokenCustody'), roots)
        reports = []
        for name in sorted(roots):
            axioms = ['propext'] if name == 'maximum_unspent' else [
                'propext', 'Classical.choice', 'Quot.sound',
            ]
            reports.append(
                f"'Inv48.TokenCustody.{name}' depends on axioms: [{', '.join(axioms)}]"
            )
        output = '\n'.join(reports)
        MODULE.audit('Inv48TokenCustody', output)
        for row in reports:
            for invalid in [output.replace(row, ''), output + '\n' + row,
                            output.replace(row, row.replace('[', '[sorryAx, ')),
                            output.replace(row, row.replace('[', '[Lean.ofReduceBool, '))]:
                with self.assertRaises(ValueError):
                    MODULE.audit('Inv48TokenCustody', invalid)

    def report(self):
        return '\n'.join(
            f"'Inv48.MainSourceBoundary.{name}' depends on axioms: [propext]"
            for name in sorted(MODULE.ROOTS['Inv48MainRouteBoundary'])
        )

    def test_normal_evidence_roots_are_exact_and_fail_closed(self):
        roots = {
            'allocation_source', 'escrow_block_finished', 'escrow_composition_source',
            'escrow_create_source', 'escrow_effects_observed', 'escrow_finish_refines_normal',
            'escrow_never_returns', 'escrow_pull_source', 'escrow_rep_source',
            'escrow_stage_observed', 'escrow_start_source', 'fee_source',
            'finished_escrow_effects', 'finished_escrow_entry', 'finished_escrow_normal',
            'finished_escrow_stages', 'halt_max_source', 'prefix_call_finished',
            'quote_aggregate_base_frame', 'quote_aggregate_hoist_frame', 'quote_body_allocation',
            'quote_bounty_width', 'quote_ceil_hoist_frame', 'quote_enter_localized',
            'quote_fee_assignment', 'quote_fee_helper_return', 'quote_fee_observed',
            'quote_fee_scope_exit', 'quote_fee_tail_completed', 'quote_fee_two_scopes',
            'quote_fee_write', 'quote_field_assignment', 'quote_field_write',
            'quote_floor_hoist_frame', 'quote_funding_widths', 'quote_halt_max',
            'quote_halt_observed', 'quote_halt_terminal', 'quote_pop_scope_frame',
            'quote_rounded_hoist_frame', 'quote_scalar_hoist_exit', 'quote_scalar_return_frame',
            'quote_terminal_completed', 'quote_terminal_escrow_join', 'quote_then_escrow_finished',
            'quote_to_escrow_finished', 'quote_width_from_cell', 'quote_word_assignment_frame',
            'request_quote_allocation', 'request_quote_escrow_finished',
            'quote_scalar_hoist_value', 'quote_scalar_hoist_locals', 'quote_minimum_call_cell',
            'quote_rounded_hoist_complete', 'quote_floor_hoist_complete', 'quote_ceil_hoist_complete',
            'quote_floor_halt_write', 'quote_aggregate_hoist_complete',
            'escrow_creation_tree', 'escrow_creation_success',
            'quote_body_allocation_inputs', 'quote_minimum_call_complete', 'quote_minimum_hoist_complete',
            'quote_allocated_minimum', 'quote_clean_declaration', 'quote_ceil_hoist_canonical',
            'quote_pre_halt', 'quote_pre_halt_terminal', 'quote_priority_source', 'quote_priority_body_frame',
            'escrow_creation_arguments', 'escrow_creation_source_tree',
            'escrow_constructor_encoding', 'escrow_creation_encoded_tree', 'escrow_creation_responded', 'quote_priority_hoist',
            'quote_allocated_minimum_suffix', 'quote_minimum_guard',
            'quote_allocated_minimum_transport', 'quote_minimum_guard_transport',
            'quote_rounded_hoist_operands', 'quote_funding_middle_canonical',
            'quote_minimum_pair_bounded', 'quote_minimum_whole_bounded',
            'quote_minimum_call_bounded', 'quote_minimum_hoist_bounded',
            'quote_allocated_minimum_bounded', 'quote_funding_pre_halt_canonical',
            'quote_allocated_funding_pre_halt', 'quote_settlement_fee_priority_tail',
            'quote_halt_guards_priority_tail', 'quote_allocated_funding_priority_terminal',
            'escrow_production_immutable_layout', 'escrow_successive_stages',
            'escrow_start_responded', 'escrow_start_response_world',
            'escrow_callee_response_worlds', 'escrow_successive_ledger', 'escrow_successive_funding',
            'escrow_production_immutable_assignment', 'escrow_production_immutable_store',
            'escrow_production_initialized_fields', 'escrow_production_constructor_run',
            'escrow_production_report_run', 'escrow_production_report_storage', 'escrow_production_report_layout', 'escrow_production_start_run', 'escrow_production_start_observed',
            'escrow_production_constructor_source', 'escrow_production_start_source',
            'quote_settlement_fee_sum', 'quote_settlement_fee_floor', 'quote_settlement_fee_source',
            'quote_settlement_fee_body', 'quote_settlement_fee_priority_body',
            'quote_funding_middle', 'quote_funding_pre_halt', 'quote_settlement_fee_tail',
        }
        self.assertEqual(MODULE.ROOTS.get('Inv48NormalEvidence'), roots)
        policy = {root: ({'propext', 'Quot.sound'} if root == 'escrow_constructor_encoding' else {'propext'} if root in {'escrow_composition_source', 'allocation_source', 'fee_source', 'halt_max_source',
                           'escrow_create_source', 'escrow_pull_source', 'escrow_rep_source', 'escrow_start_source', 'quote_priority_source', 'quote_settlement_fee_source', 'escrow_production_constructor_source', 'escrow_production_start_source'} else
                         {'propext', 'Quot.sound', 'Classical.choice'}) for root in roots}
        self.assertEqual(MODULE.EXACT_AXIOMS['Inv48NormalEvidence'], policy)
        report = '\n'.join(
            f"'Inv48.NormalCapture.{root}' depends on axioms: [{', '.join(sorted(policy[root]))}]"
            for root in sorted(roots)
        )
        MODULE.audit('Inv48NormalEvidence', report)
        for invalid in [
            '\n'.join(report.splitlines()[1:]), report + '\n' + report.splitlines()[0],
            report.replace('depends on axioms: [', 'depends on axioms: [sorryAx, ', 1),
            report.replace('depends on axioms: [', 'depends on axioms: [Lean.ofReduceBool, ', 1),
            report.replace('Inv48.NormalCapture', 'Inv48.Unrelated', 1),
        ]:
            with self.subTest(output=invalid), self.assertRaises(ValueError):
                MODULE.audit('Inv48NormalEvidence', invalid)

    def test_production_continuation_roots_reject_missing_duplicate_or_extra_axioms(self):
        roots = {
            'quote_halt_guards_priority_tail', 'quote_allocated_funding_priority_terminal',
            'escrow_successive_stages', 'escrow_successive_ledger', 'escrow_successive_funding',
            'escrow_start_responded', 'escrow_start_response_world', 'escrow_callee_response_worlds',
            'escrow_production_immutable_layout', 'escrow_production_immutable_assignment',
            'escrow_production_immutable_store', 'escrow_production_initialized_fields',
            'escrow_production_constructor_run', 'escrow_production_report_run', 'escrow_production_report_storage', 'escrow_production_report_layout',
            'escrow_production_start_run', 'escrow_production_start_observed',
        }
        policy = MODULE.EXACT_AXIOMS['Inv48NormalEvidence']
        rows = {
            name: f"'Inv48.NormalCapture.{name}' depends on axioms: [{', '.join(sorted(axioms))}]"
            for name, axioms in policy.items()
        }
        report = '\n'.join(rows.values())
        MODULE.audit('Inv48NormalEvidence', report)
        for name in sorted(roots):
            for invalid in [
                '\n'.join(row for key, row in rows.items() if key != name),
                report + '\n' + rows[name],
                report.replace(rows[name], rows[name].replace('[', '[sorryAx, ', 1)),
                report.replace(rows[name], rows[name].replace('[', '[Lean.ofReduceBool, ', 1)),
            ]:
                with self.subTest(root=name, output=invalid), self.assertRaises(ValueError):
                    MODULE.audit('Inv48NormalEvidence', invalid)

    def test_normal_evidence_accepts_wrapped_axioms_without_weakening_policy(self):
        policy = MODULE.EXACT_AXIOMS['Inv48NormalEvidence']
        rows = {
            name: f"'Inv48.NormalCapture.{name}' depends on axioms: [{', '.join(sorted(axioms))}]"
            for name, axioms in policy.items()
        }
        name = 'quote_allocated_funding_priority_terminal'
        wrapped = rows[name].replace(', ', ',\n ', 1)
        report = '\n'.join(wrapped if key == name else row for key, row in rows.items())
        MODULE.audit('Inv48NormalEvidence', report)
        for invalid in [
            report + '\n' + wrapped,
            report.replace(wrapped, wrapped.replace('[', '[sorryAx,\n ', 1)),
            report.replace(wrapped, wrapped.replace('[', '[Lean.ofReduceBool,\n ', 1)),
            report.replace(wrapped, wrapped.replace('Quot.sound', 'Untrusted.axiom')),
            report.replace(wrapped, wrapped.replace(']', '')),
        ]:
            with self.subTest(output=invalid), self.assertRaises(ValueError):
                MODULE.audit('Inv48NormalEvidence', invalid)

    def test_quote_terminal_requires_exact_unique_source_markers(self):
        markers = ['"CURRENT_QUOTE_FEE_TAIL_PASS"', '"CURRENT_ESCROW_STAGES_PASS"',
                   '"CURRENT_QUOTE_HALT_MAX_PASS"', '"CURRENT_ESCROW_EFFECT_SITES_PASS"', '"CURRENT_PRIORITY_FEE_BODY_PASS"', '"CURRENT_SETTLEMENT_FEE_BODY_PASS"',
                   '"CURRENT_ESCROW_PRODUCTION_CONSTRUCTOR_PASS"', '"CURRENT_ESCROW_PRODUCTION_START_PASS"', '"CURRENT_ESCROW_PRODUCTION_IMMUTABLE_LAYOUT_PASS"', '"CURRENT_ESCROW_PRODUCTION_REPORT_LAYOUT_PASS"']
        valid = '\n'.join(markers)
        MODULE.audit_quote_terminal_sites(valid)
        invalid_outputs = ['', valid + '\nFAIL']
        for marker in markers:
            invalid_outputs.extend([valid.replace(marker, ''), valid + '\n' + marker,
                                    valid.replace(marker, marker + ' extra')])
        for invalid in invalid_outputs:
            with self.subTest(output=invalid), self.assertRaises(ValueError):
                MODULE.audit_quote_terminal_sites(invalid)

    def test_quote_allocation_requires_exact_unique_source_marker(self):
        marker = '"CURRENT_QUOTE_ALLOCATION_PASS"'
        MODULE.audit_quote_allocation_site(marker)
        for invalid in ['', marker + '\n' + marker, marker + '\nFAIL', marker + ' extra']:
            with self.subTest(output=invalid), self.assertRaises(ValueError):
                MODULE.audit_quote_allocation_site(invalid)

    def test_normal_capture_roots_are_exact_and_fail_closed(self):
        roots = {'never_returns', 'finish_refines_normal', 'captured_normal', 'public_request_normal',
                 'captured_request_entry', 'quote_invocation_normal'}
        self.assertEqual(MODULE.ROOTS.get('Inv48NormalCapture'), roots)
        policy = {root: {'propext', 'Quot.sound', 'Classical.choice'} for root in roots}
        self.assertEqual(MODULE.EXACT_AXIOMS['Inv48NormalCapture'], policy)
        report = '\n'.join(
            f"'Inv48.NormalCapture.{root}' depends on axioms: [{', '.join(sorted(policy[root]))}]"
            for root in sorted(roots)
        )
        MODULE.audit('Inv48NormalCapture', report)
        for invalid in [
            '\n'.join(report.splitlines()[1:]), report + '\n' + report.splitlines()[0],
            report.replace('depends on axioms: [', 'depends on axioms: [sorryAx, ', 1),
            report.replace('depends on axioms: [', 'depends on axioms: [Lean.ofReduceBool, ', 1),
            report.replace('Inv48.NormalCapture', 'Inv48.Unrelated', 1),
        ]:
            with self.subTest(output=invalid), self.assertRaises(ValueError):
                MODULE.audit('Inv48NormalCapture', invalid)

    def test_normal_join_roots_are_exact_and_fail_closed(self):
        roots = {'quote_join_normal', 'quote_then_escrow_normal', 'request_quote_escrow_normal'}
        self.assertEqual(MODULE.ROOTS.get('Inv48NormalJoin'), roots)
        policy = {root: {'propext', 'Quot.sound', 'Classical.choice'} for root in roots}
        self.assertEqual(MODULE.EXACT_AXIOMS['Inv48NormalJoin'], policy)
        report = '\n'.join(
            f"'Inv48.NormalCapture.{root}' depends on axioms: [{', '.join(sorted(policy[root]))}]"
            for root in sorted(roots)
        )
        MODULE.audit('Inv48NormalJoin', report)
        for invalid in [
            '\n'.join(report.splitlines()[1:]), report + '\n' + report.splitlines()[0],
            report.replace('depends on axioms: [', 'depends on axioms: [sorryAx, ', 1),
            report.replace('depends on axioms: [', 'depends on axioms: [Lean.ofReduceBool, ', 1),
            report.replace('Inv48.NormalCapture', 'Inv48.Unrelated', 1),
        ]:
            with self.subTest(output=invalid), self.assertRaises(ValueError):
                MODULE.audit('Inv48NormalJoin', invalid)

    def test_normal_capture_requires_exact_unique_source_marker(self):
        marker = '"CURRENT_PRIVATE_NORMAL_CAPTURE_PASS"'
        MODULE.audit_normal_capture_site(marker)
        for invalid in ['', marker + '\n' + marker, 'prefix ' + marker,
                        marker + '\n"FAIL normal capture"']:
            with self.subTest(output=invalid), self.assertRaises(ValueError):
                MODULE.audit_normal_capture_site(invalid)

    def test_private_flow_roots_are_exact_and_fail_closed(self):
        expected = {
            'Inv48PrivateBounty': {
                'bountyFrame',
                'bountyInnerFrame',
            },
            'Inv48PrivateContinuation': {
                'guards_hoist',
                'quote_copy_end',
                'request_suffix',
            },
            'Inv48PrivateExternal': {
                'externalLocals',
                'replyLocals',
                'singleBinding',
            },
            'Inv48PrivateFlow': {
                'escrow_entry',
                'escrow_signature',
                'flow_source',
                'four_rows',
                'numeric_escrow_entry',
                'quote_copy_source',
                'quote_signature',
                'request_quote_escrow',
                'suffix_path',
            },
            'Inv48PrivateFrame': {
                'assignHead',
                'assignSecond',
                'assignVar',
                'capturedScalar',
                'castVarFrozen',
                'cleanupVarFrozen',
                'declarationNormal',
                'defaultNormal',
                'enteredSaved',
                'foldedFrozen',
                'immutableFrozen',
                'refVarFrozen',
                'refVarsFrozen',
                'scalarBlock',
                'singleList',
                'varFrozen',
            },
            'Inv48PrivateJoin': {
                'quote_join',
                'quote_then_escrow',
            },
            'Inv48PrivatePrefix': {
                'entry_prefix',
                'eth_guard',
                'gas_cleanup',
                'guards_inputs',
                'hoist_allocation',
                'valueFrozen',
            },
            'Inv48PrivateQuote': {
                'assign_reference_head',
                'callRuntimeLocals',
                'callRuntimeRead',
                'quoteAllocation',
                'quote_finish_locals',
                'quote_invocation',
            },
            'Inv48PrivateReporting': {
                'controllerDataFrozen',
                'reportingDataFrozen',
                'reportingFrame',
            },
            'Inv48PrivateRoute': {
                'request_original_quote',
                'request_quote_checkpoint',
            },
            'Inv48PrivateSyntax': {
                'prefix_source',
            },
        }
        small = {'singleBinding', 'prefix_source', 'quote_copy_source', 'four_rows', 'quote_signature', 'escrow_signature'}
        namespaces = {
            'Inv48PrivateBounty': 'Inv48.PrivatePrefix',
            'Inv48PrivateContinuation': 'Inv48.PrivatePrefix',
            'Inv48PrivateExternal': 'Inv48.PrivateFrame',
            'Inv48PrivateFlow': 'Inv48.PrivatePrefix',
            'Inv48PrivateFrame': 'Inv48.PrivateFrame',
            'Inv48PrivateJoin': 'Inv48.PrivatePrefix',
            'Inv48PrivatePrefix': 'Inv48.PrivatePrefix',
            'Inv48PrivateQuote': 'Inv48.PrivatePrefix',
            'Inv48PrivateReporting': 'Inv48.PrivatePrefix',
            'Inv48PrivateRoute': 'Inv48.PrivatePrefix',
            'Inv48PrivateSyntax': 'Inv48.PrivatePrefix',
        }
        for module, roots in expected.items():
            with self.subTest(module=module):
                self.assertEqual(MODULE.ROOTS.get(module), roots)
                policy = {root: ({'propext'} if root in small else
                                 {'propext', 'Quot.sound', 'Classical.choice'}) for root in roots}
                self.assertEqual(MODULE.EXACT_AXIOMS[module], policy)
                report = '\n'.join(
                    f"'{namespaces[module]}.{root}' depends on axioms: [{', '.join(sorted(policy[root]))}]"
                    for root in sorted(roots)
                )
                MODULE.audit(module, report)
                for invalid in [
                    '\n'.join(report.splitlines()[1:]), report + '\n' + report.splitlines()[0],
                    report.replace('depends on axioms: [', 'depends on axioms: [sorryAx, ', 1),
                    report.replace('depends on axioms: [', 'depends on axioms: [Lean.ofReduceBool, ', 1),
                    report.replace(namespaces[module], 'Inv48.Unrelated', 1),
                ]:
                    with self.subTest(report=invalid), self.assertRaises(ValueError):
                        MODULE.audit(module, invalid)

    def test_private_flow_requires_exact_unique_source_marker(self):
        marker = '"CURRENT_PRIVATE_PREFIX_FLOW_PASS"'
        MODULE.audit_private_flow_site(marker)
        for invalid in ['', marker + '\n' + marker, 'prefix ' + marker,
                        marker + '\n"FAIL private prefix flow"']:
            with self.subTest(output=invalid), self.assertRaises(ValueError):
                MODULE.audit_private_flow_site(invalid)

    def test_operations_prefix_roots_are_exact_and_fail_closed(self):
        expected = {
            'Inv48OperationsEntry': {
                'budgetRead', 'budget_eval', 'deadlineRead', 'lengthRead',
                'operations_request', 'priceRead', 'validation_prefix', 'validation_source',
            },
            'Inv48OperationsLoop': {
                'bindFalls', 'envDropLookup', 'forSuccessful', 'initializedInvariant',
                'iterationFalls', 'iterationInvariant', 'leafFalls', 'listFalls',
                'postFalls', 'postInvariant', 'pureFalls', 'scopeFalls',
                'scopedFor', 'validationInputs', 'writeDeep',
            },
            'Inv48OperationsPrefix': {
                'bindSuccessful', 'blockNormal', 'frozen', 'frozenBind',
                'frozenLift', 'pureResult', 'readFuel', 'requireRuntime',
                'sequenceNormal',
            },
            'Inv48OperationsRoute': {
                'operations_route', 'operations_route_source', 'operations_skeleton_source', 'operations_source_request',
            },
            'Inv48OperationsSyntax': {
                'actualAssignmentShape', 'actualLoopShape', 'conditionFrozen', 'conditionRead',
                'firstFrozen', 'firstRead', 'iterationShape', 'rhsFrozen',
                'rhsRead', 'secondFrozen', 'secondRead',
            },
            'Inv48OperationsWrites': {
                'assignmentWrite', 'cleanupWord', 'envAssigned', 'envLookup',
                'frameAssigned', 'frameLookup', 'frameMissing', 'gasWrite',
                'incWrite', 'iterationWrite', 'postWrite', 'pushInputs',
                'scalarPushWrite', 'scalarWrite', 'wordAssigned', 'writeInputs',
            },
        }
        small = {
            'Inv48OperationsEntry': {
                'budgetRead', 'deadlineRead', 'lengthRead', 'priceRead',
                'validation_source',
            },
            'Inv48OperationsLoop': {
                'envDropLookup',
            },
            'Inv48OperationsPrefix': set(),
            'Inv48OperationsRoute': {
                'operations_skeleton_source',
            },
            'Inv48OperationsSyntax': {
                'actualAssignmentShape', 'actualLoopShape', 'conditionRead', 'firstRead',
                'iterationShape', 'rhsRead', 'secondRead',
            },
            'Inv48OperationsWrites': {
                'envAssigned', 'envLookup', 'frameAssigned', 'frameLookup',
                'frameMissing',
            },
        }
        for module, roots in expected.items():
            with self.subTest(module=module):
                self.assertEqual(MODULE.ROOTS.get(module), roots)
                policy = {
                    root: ({'propext'} if root in small[module] else
                           {'propext', 'Quot.sound'} if module == 'Inv48OperationsPrefix' and
                           root in {'pureResult', 'bindSuccessful'} else
                           {'propext', 'Quot.sound', 'Classical.choice'}) for root in roots
                }
                self.assertEqual(MODULE.EXACT_AXIOMS[module], policy)
                self.assertEqual(set(policy), roots)
                report = '\n'.join(
                    f"'Inv48.OperationsPrefix.{root}' depends on axioms: [{', '.join(sorted(policy[root]))}]"
                    for root in sorted(roots)
                )
                MODULE.audit(module, report)
                for invalid in [
                    '\n'.join(report.splitlines()[1:]), report + '\n' + report.splitlines()[0],
                    report.replace('depends on axioms: [', 'depends on axioms: [sorryAx, ', 1),
                    report.replace('depends on axioms: [', 'depends on axioms: [Lean.ofReduceBool, ', 1),
                    report.replace('Inv48.OperationsPrefix', 'Inv48.Unrelated', 1),
                ]:
                    with self.subTest(report=invalid), self.assertRaises(ValueError):
                        MODULE.audit(module, invalid)

    def test_operations_prefix_requires_exact_unique_source_marker(self):
        marker = '"CURRENT_OPERATIONS_PREFIX_PASS"'
        MODULE.audit_operations_prefix_site(marker)
        for invalid in ['', marker + '\n' + marker, 'prefix ' + marker,
                        marker + '\n"FAIL operations prefix"']:
            with self.subTest(output=invalid), self.assertRaises(ValueError):
                MODULE.audit_operations_prefix_site(invalid)

    def test_request_transport_roots_are_exact_and_fail_closed(self):
        roots = {
            'assign_reference', 'quote_return', 'reference_copy', 'quote_alias',
            'quote_to_escrow', 'request_entry', 'numeric_request_entry',
            'frame_assign_same', 'locals_assign_same', 'source_cleanup', 'source_prefix',
            'transport_source', 'quote_entry', 'operations_gas_guard', 'gas_getter_body',
            'gas_getter_source', 'request_signature', 'operations_gas_source',
            'gas_getter_call', 'quote_return_to_escrow', 'source_prefix_source', 'gas_hoist',
            'plain_gas_prefix', 'plain_request_numeric', 'plain_route_numeric', 'plain_skeleton_source',
            'plain_route_source', 'plain_source_request',
            'operations_callback_eval', 'operations_callback_prefix', 'operations_callback_request',
            'operations_callback_source',
        }
        policy = {root: ({'propext'} if root in {'frame_assign_same', 'locals_assign_same',
                'transport_source', 'gas_getter_source', 'request_signature', 'operations_gas_source',
                'source_prefix_source', 'plain_skeleton_source', 'operations_callback_source'} else
                         {'propext', 'Classical.choice', 'Quot.sound'}) for root in roots}
        self.assertEqual(MODULE.ROOTS.get('Inv48RequestTransport'), roots)
        self.assertEqual(MODULE.EXACT_AXIOMS.get('Inv48RequestTransport'), policy)
        report = '\n'.join(
            f"'Inv48.RequestTransport.{root}' depends on axioms: [{', '.join(sorted(policy[root]))}]"
            for root in sorted(roots)
        )
        MODULE.audit('Inv48RequestTransport', report)
        for invalid in [
            '\n'.join(report.splitlines()[1:]), report + '\n' + report.splitlines()[0],
            report.replace('depends on axioms: [', 'depends on axioms: [sorryAx, ', 1),
            report.replace('depends on axioms: [', 'depends on axioms: [Lean.ofReduceBool, ', 1),
            report.replace('Inv48.RequestTransport', 'Inv48.Unrelated', 1),
        ]:
            with self.subTest(report=invalid), self.assertRaises(ValueError):
                MODULE.audit('Inv48RequestTransport', invalid)

    def test_operations_callback_requires_exact_unique_source_marker(self):
        marker = '"CURRENT_OPERATIONS_CALLBACK_PASS"'
        MODULE.audit_operations_callback_site(marker)
        for invalid in ['', marker + '\n' + marker, marker + '\n"FAIL operations callback"']:
            with self.subTest(output=invalid), self.assertRaises(ValueError):
                MODULE.audit_operations_callback_site(invalid)

    def test_request_transport_requires_exact_unique_source_marker(self):
        marker = '"CURRENT_REQUEST_TRANSPORT_PASS"'
        MODULE.audit_request_transport_site(marker)
        for invalid in ['', marker + '\n' + marker, 'prefix ' + marker,
                        marker + '\n"FAIL request transport"']:
            with self.subTest(output=invalid), self.assertRaises(ValueError):
                MODULE.audit_request_transport_site(invalid)

    def test_liquidation_roots_are_exact_and_fail_closed(self):
        roots = {
            'quotientFits', 'ltValue', 'uncertaintyEval', 'body_sound', 'prologue',
            'denominatorFits', 'addChecked', 'denominatorEval', 'hoistEval', 'returnEval',
            'bodyEval', 'callerRun', 'uncertaintyFromRun', 'ordered_execution',
            'observed_uncertainty', 'observed_result', 'caller_frame',
        }
        policy = {
            name: ({'propext'} if name == 'body_sound' else
                   {'propext', 'Quot.sound'} if name == 'denominatorFits' else
                   {'propext', 'Classical.choice', 'Quot.sound'}) for name in roots
        }
        self.assertEqual(MODULE.ROOTS['Inv48LiquidationPrelude'], roots)
        self.assertEqual(MODULE.EXACT_AXIOMS['Inv48LiquidationPrelude'], policy)
        report = '\n'.join(
            f"'Inv48.CurrentLiquidation.{root}' depends on axioms: [{', '.join(sorted(policy[root]))}]"
            for root in sorted(roots)
        )
        MODULE.audit('Inv48LiquidationPrelude', report)
        for invalid in [
            '\n'.join(report.splitlines()[1:]), report + '\n' + report.splitlines()[0],
            report.replace('depends on axioms: [', 'depends on axioms: [sorryAx, ', 1),
            report.replace('depends on axioms: [', 'depends on axioms: [Lean.ofReduceBool, ', 1),
            report.replace('Inv48.CurrentLiquidation', 'Inv48.Unrelated', 1),
        ]:
            with self.subTest(report=invalid), self.assertRaises(ValueError):
                MODULE.audit('Inv48LiquidationPrelude', invalid)

    def test_liquidation_body_requires_exact_unique_marker(self):
        marker = '"CURRENT_LIQUIDATION_BODY_PASS"'
        MODULE.audit_liquidation_site(marker)
        for invalid in ['', marker + '\n' + marker, 'prefix ' + marker,
                        marker + '\n"FAIL liquidation body"']:
            with self.subTest(output=invalid), self.assertRaises(ValueError):
                MODULE.audit_liquidation_site(invalid)

    def test_derived_scalar_roots_are_exact_and_fail_closed(self):
        expected = {'Inv48RequestFields': ('Inv48.RequestFields', ['quote_field', 'gas_read', 'cleanup32_local', 'public_prefix_words', 'escrow_prefix_words', 'prefix_call', 'public_block_arguments', 'escrow_block_arguments', 'public_source', 'escrow_source', 'public_numeric', 'escrow_numeric']), 'Inv48RequestNumeric': ('Inv48.RequestNumeric', ['quote_declarations', 'quote_block_arguments', 'request_quote_numeric', 'quote_block_source']), 'Inv48MinimumJoined': ('Inv48.MinimumJoined', ['assign_drop_other', 'wrapper_output', 'guard_frame', 'prelude_frame', 'outer_frame', 'whole_return', 'caller_writeback']), 'Inv48LiquidationWrapper': ('Inv48.CurrentLiquidation', ['never_normal', 'observed_call', 'wrapper_call', 'wrapper_frame', 'wrapper_source']), 'Inv48ReportMinimum': ('Inv48.CurrentReportMinimum', ['prefixRun', 'calldata', 'bodyRun', 'body_sound']), 'Inv48ScalarTransport': ('Inv48.ScalarTransport', ['minimum_arithmetic_return', 'hoistRun', 'hoist_observed', 'helper_pair']), 'Inv48CollateralObserved': ('Inv48.CollateralObserved', ['bodyRun', 'bodyRunState', 'observed_result', 'bodyRunFramed', 'report_frame', 'aggregate_frame', 'checkpoint_result']), 'Inv48RequestArguments': ('Inv48.RequestArguments', ['argument_site_sound', 'argument_readback', 'words3', 'words4', 'words6', 'observed_arguments']), 'Inv48MinimumDerived': ('Inv48.MinimumDerived', ['pair_result', 'collateral_fits', 'pair_arithmetic_return', 'whole_checkpoints'])}
        for module, (namespace, roots) in expected.items():
            with self.subTest(module=module):
                self.assertEqual(MODULE.ROOTS.get(module), set(roots))
                policy = {root: ({'propext'} if (module == 'Inv48ReportMinimum' and root == 'body_sound') or (module == 'Inv48LiquidationWrapper' and root == 'wrapper_source') or (module == 'Inv48RequestNumeric' and root == 'quote_block_source') or (module == 'Inv48RequestFields' and root in {'public_source', 'escrow_source'})
                                 else {'propext', 'Classical.choice', 'Quot.sound'}) for root in roots}
                self.assertEqual(MODULE.EXACT_AXIOMS.get(module), policy)
                report = '\n'.join(
                    f"'{namespace}.{root}' depends on axioms: [{', '.join(sorted(policy[root]))}]"
                    for root in roots
                )
                MODULE.audit(module, report)
                for invalid in [
                    '\n'.join(report.splitlines()[1:]), report + '\n' + report.splitlines()[0],
                    report.replace('depends on axioms: [', 'depends on axioms: [sorryAx, ', 1),
                    report.replace('depends on axioms: [', 'depends on axioms: [Lean.ofReduceBool, ', 1),
                    report.replace(namespace, 'Inv48.Unrelated', 1),
                ]:
                    with self.subTest(report=invalid), self.assertRaises(ValueError):
                        MODULE.audit(module, invalid)

    def test_funding_fields_require_exact_unique_source_marker(self):
        marker = '"CURRENT_REQUEST_FUNDING_FIELDS_PASS"'
        MODULE.audit_funding_fields_site(marker)
        for invalid in ['', marker + '\n' + marker, 'prefix ' + marker,
                        marker + '\n"FAIL numeric funding field declarations"']:
            with self.subTest(output=invalid), self.assertRaises(ValueError):
                MODULE.audit_funding_fields_site(invalid)

    def test_numeric_quote_requires_exact_unique_source_marker(self):
        marker = '"CURRENT_REQUEST_NUMERIC_QUOTE_PASS"'
        MODULE.audit_numeric_quote_site(marker)
        for invalid in ['', marker + '\n' + marker, 'prefix ' + marker,
                        marker + '\n"FAIL numeric quote declarations"']:
            with self.subTest(output=invalid), self.assertRaises(ValueError):
                MODULE.audit_numeric_quote_site(invalid)

    def test_derived_sites_require_both_exact_unique_markers(self):
        markers = ['"CURRENT_REPORT_MINIMUM_BODY_PASS"', '"CURRENT_REQUEST_ARGUMENTS_PASS"']
        valid = '\n'.join(markers)
        MODULE.audit_derived_sites(valid)
        for invalid in ['', *markers, valid + '\n' + markers[0],
                        valid.replace(markers[1], 'prefix ' + markers[1]), valid + '\n"FAIL derived"']:
            with self.subTest(output=invalid), self.assertRaises(ValueError):
                MODULE.audit_derived_sites(invalid)

    def test_minimum_scalar_checkpoint_roots_are_exact_and_fail_closed(self):
        module = 'Inv48MinimumScalars'
        names = {'hoist_checkpoint', 'minimum_scalar_checkpoints', 'scalar_entry',
                 'rep_observed_result', 'aggregate_observed_result', 'rounded_collateral_frame',
                 'arithmetic_raw_return', 'arithmetic_abi_return', 'rep_observed_writeback', 'arithmetic_value', 'arithmetic_value_core', 'max_nat_hoist'}
        self.assertEqual(MODULE.ROOTS.get(module), names)
        policies = MODULE.EXACT_AXIOMS[module]
        self.assertEqual(policies, {name: {'propext', 'Classical.choice', 'Quot.sound'}
                                    for name in names})
        report = '\n'.join(
            f"'Inv48.MinimumScalars.{name}' depends on axioms: [{', '.join(sorted(policies[name]))}]"
            for name in sorted(names)
        )
        MODULE.audit(module, report)
        for invalid in [
            '\n'.join(report.splitlines()[1:]),
            report + '\n' + report.splitlines()[0],
            report.replace('depends on axioms: [', 'depends on axioms: [sorryAx, ', 1),
            report.replace('depends on axioms: [', 'depends on axioms: [Lean.ofReduceBool, ', 1),
        ]:
            with self.subTest(report=invalid), self.assertRaises(ValueError):
                MODULE.audit(module, invalid)

    def test_rep_minimum_numeric_roots_are_exact_and_fail_closed(self):
        names = {'prefixRun', 'ceilHoistRun', 'target', 'calldata', 'inputs',
                 'wire_clean', 'ceilingFits', 'bodyRun', 'body_sound', 'actualReturn', 'actualReturnAbi'}
        module = 'Inv48RepMinimum'
        self.assertEqual(MODULE.ROOTS.get(module), names)
        policies = MODULE.EXACT_AXIOMS[module]
        expected = {name: ({'propext'} if name in {'wire_clean', 'body_sound'} else
                           {'propext', 'Quot.sound'} if name == 'ceilingFits' else
                           {'propext', 'Classical.choice', 'Quot.sound'}) for name in names}
        self.assertEqual(policies, expected)
        report = '\n'.join(
            f"'Inv48.CurrentRepMinimum.{name}' depends on axioms: [{', '.join(sorted(policies[name]))}]"
            for name in sorted(names)
        )
        MODULE.audit(module, report)
        for invalid in [
            '\n'.join(report.splitlines()[1:]),
            report + '\n' + report.splitlines()[0],
            report.replace('depends on axioms: [', 'depends on axioms: [sorryAx, ', 1),
            report.replace('depends on axioms: [', 'depends on axioms: [Lean.ofReduceBool, ', 1),
        ]:
            with self.subTest(report=invalid), self.assertRaises(ValueError):
                MODULE.audit(module, invalid)

    def test_collateral_minimum_numeric_roots_are_exact_and_fail_closed(self):
        names = {'scalarCall', 'hoistRun', 'addValue', 'bodyRun', 'body_sound',
                 'actualReturn', 'repCallerRun', 'actualReturnAbi'}
        module = 'Inv48CollateralMinimum'
        self.assertEqual(MODULE.ROOTS.get(module), names)
        policies = MODULE.EXACT_AXIOMS[module]
        self.assertEqual(policies, {name: {'propext', 'Classical.choice', 'Quot.sound'}
                                    for name in names})
        report = '\n'.join(
            f"'Inv48.CurrentCollateralMinimum.{name}' depends on axioms: [{', '.join(sorted(policies[name]))}]"
            for name in sorted(names)
        )
        MODULE.audit(module, report)
        for invalid in [
            '\n'.join(report.splitlines()[1:]),
            report + '\n' + report.splitlines()[0],
            report.replace('depends on axioms: [', 'depends on axioms: [sorryAx, ', 1),
            report.replace('depends on axioms: [', 'depends on axioms: [Lean.ofReduceBool, ', 1),
        ]:
            with self.subTest(report=invalid), self.assertRaises(ValueError):
                MODULE.audit(module, invalid)

    def test_quote_frontier_roots_are_exact_and_fail_closed(self):
        names = {'refl', 'trans', 'of_memory', 'aggregate_return', 'restored_return', 'restored_guard'}
        module = 'Inv48QuoteFrontier'
        self.assertEqual(MODULE.ROOTS.get(module), names)
        policies = MODULE.EXACT_AXIOMS[module]
        self.assertEqual(set(policies), names)
        for axioms in policies.values():
            self.assertEqual(axioms, {'propext', 'Classical.choice', 'Quot.sound'})
        report = '\n'.join(
            f"'Inv48.QuoteFrontier.{name}' depends on axioms: [{', '.join(sorted(policies[name]))}]"
            for name in sorted(names)
        )
        MODULE.audit(module, report)
        for invalid in [
            '\n'.join(report.splitlines()[1:]),
            report + '\n' + report.splitlines()[0],
            report.replace('depends on axioms: [', 'depends on axioms: [sorryAx, ', 1),
        ]:
            with self.subTest(report=invalid), self.assertRaises(ValueError):
                MODULE.audit(module, invalid)

    def test_current_clone_roots_are_exact_and_fail_closed(self):
        expected = {
            'Inv48CloneBound': {'addressRead', 'wordBlock', 'execute', 'call'},
            'Inv48CloneBytes': {'byteBound', 'prefixBound', 'prefixWordBound', 'byteLookup', 'shiftEight', 'combine'},
            'Inv48CloneCall': {'call', 'post_cell', 'post_frame'},
            'Inv48CloneExecution': {'memorySetup', 'offsetRead', 'sizeTest', 'decodeBlock', 'decode'},
            'Inv48CloneExpressions': {'literal', 'double', 'castBits', 'andTrue', 'yes', 'readIndexOK', 'readNextWord'},
            'Inv48CloneFrames': {'assigned_frame', 'two_allocations', 'oracle_return_guard'},
            'Inv48CloneGetters': {'wrapper', 'universeRun', 'poolRun', 'getterCall', 'universeCall', 'poolCall'},
            'Inv48CloneLoop': {'loaded', 'loopTest', 'loopStep', 'loop'},
            'Inv48CloneMemory': {'bindPure', 'liftPure', 'selfRead', 'sizeRead', 'localBytes', 'localSize', 'readByte'},
            'Inv48CloneSites': {'word_sound', 'bound_sound', 'universe_sound', 'pool_sound', 'aggregate_sound'},
            'Inv48AggregateBody': {'hoistRun', 'cleanup248', 'prefixRun', 'runWithBind', 'seqRun', 'blockRun', 'seqAppend', 'bodyRun', 'callerRun', 'callerGuard', 'callerWidth'},
        }
        namespaces = {
            'Inv48CloneBound': 'Inv48.CurrentBound',
            'Inv48CloneBytes': 'Inv48.CurrentClone',
            'Inv48CloneCall': 'Inv48.CurrentClone',
            'Inv48CloneExecution': 'Inv48.CurrentClone',
            'Inv48CloneExpressions': 'Inv48.CurrentClone',
            'Inv48CloneFrames': 'Inv48.CurrentCloneFrames',
            'Inv48CloneGetters': 'Inv48.CurrentGetters',
            'Inv48CloneLoop': 'Inv48.CurrentClone',
            'Inv48CloneMemory': 'Inv48.CurrentClone',
            'Inv48CloneSites': 'Inv48.CurrentCloneSites',
            'Inv48AggregateBody': 'Inv48.CurrentAggregateBody',
        }
        for module, names in expected.items():
            self.assertEqual(MODULE.ROOTS[module], names)
            roots = MODULE.EXACT_AXIOMS[module]
            self.assertEqual(set(roots), names)
            report = '\n'.join(
                f"'{namespaces[module]}.{name}' depends on axioms: [{', '.join(sorted(roots[name]))}]"
                for name in sorted(names)
            )
            MODULE.audit(module, report)
            for invalid in [
                '\n'.join(report.splitlines()[1:]), report + '\n' + report.splitlines()[0],
                report.replace('depends on axioms: [', 'depends on axioms: [sorryAx, ', 1),
                report.replace('depends on axioms: [', 'depends on axioms: [Lean.ofReduceBool, ', 1),
                report.replace('depends on axioms: [', 'depends on axioms: [Inv32Newton.initial._native.bv_decide.ax_1_5, ', 1),
            ]:
                with self.subTest(module=module, report=invalid), self.assertRaises(ValueError):
                    MODULE.audit(module, invalid)

    def test_oracle_inputs_exact_audits(self):
        expected = {
            name: MODULE.STANDARD_AXIOMS
            for name in ['target', 'calldata', 'inputs', 'bodyRun', 'callerRun', 'callerCell']
        }
        expected.update({name: {'propext'} for name in ['word_clean', 'wire_clean']})
        self.assertEqual(MODULE.EXACT_AXIOMS['Inv48OracleInputs'], expected)
        self.assertEqual(MODULE.ROOTS['Inv48OracleInputs'], set(expected))
        report = '\n'.join(
            f"'Inv48.CurrentOracleInputs.{name}' depends on axioms: [{', '.join(sorted(axioms))}]"
            for name, axioms in expected.items()
        )
        MODULE.audit('Inv48OracleInputs', report)
        for invalid in [
            '\n'.join(report.splitlines()[1:]), report + '\n' + report.splitlines()[0],
            report.replace('depends on axioms: [', 'depends on axioms: [sorryAx, ', 1),
            report.replace('depends on axioms: [', 'depends on axioms: [Lean.ofReduceBool, ', 1),
            report.replace('depends on axioms: [', 'depends on axioms: [Inv32Newton.initial._native.bv_decide.ax_1_5, ', 1),
        ]:
            with self.subTest(report=invalid), self.assertRaises(ValueError):
                MODULE.audit('Inv48OracleInputs', invalid)

    def test_observed_minimum_exact_audits(self):
        names = {
            'observed_minimum_source', 'minimum_prelude_never_returns',
            'observed_minimum_prefix_syntax', 'minimum_list_return',
            'minimum_return_never_normal', 'observed_minimum_never_normal',
            'observed_minimum_return_prefix', 'minimum_nonzero_read',
            'minimum_guard_positive', 'quote_observed_current_minimum',
            'minimum_outer_price', 'minimum_observed_guards',
            'quote_observed_minimum_guards', 'minimum_arithmetic_checkpoints',
            'minimum_clean_local', 'minimum_rounded_hoist',
        }
        self.assertEqual(MODULE.ROOTS['Inv48MinimumExecution'], names)
        expected = {name: MODULE.STANDARD_AXIOMS for name in names}
        expected['observed_minimum_source'] = {'propext'}
        expected['observed_minimum_prefix_syntax'] = {'propext'}
        self.assertEqual(MODULE.EXACT_AXIOMS['Inv48MinimumExecution'], expected)
        report = '\n'.join(
            f"'Inv48.MainExecution.{name}' depends on axioms: [{', '.join(sorted(axioms))}]"
            for name, axioms in expected.items()
        )
        MODULE.audit('Inv48MinimumExecution', report)
        for invalid in [
            '\n'.join(report.splitlines()[1:]), report + '\n' + report.splitlines()[0],
            report.replace('depends on axioms: [', 'depends on axioms: [sorryAx, ', 1),
            report.replace('depends on axioms: [', 'depends on axioms: [Lean.ofReduceBool, ', 1),
        ]:
            with self.subTest(report=invalid), self.assertRaises(ValueError):
                MODULE.audit('Inv48MinimumExecution', invalid)

    def test_observed_minimum_max_exact_audits(self):
        names = {
            'source', 'condition_read', 'hoist_execute', 'return_hoist',
            'execute', 'call', 'linked', 'cast_local', 'minimum_max_hoist',
        }
        self.assertEqual(MODULE.ROOTS['Inv48MinimumMax'], names)
        expected = {name: MODULE.STANDARD_AXIOMS for name in names}
        expected['source'] = {'propext'}
        self.assertEqual(MODULE.EXACT_AXIOMS['Inv48MinimumMax'], expected)
        report = '\n'.join(
            f"'Inv48.MinimumMax.{name}' depends on axioms: [{', '.join(sorted(axioms))}]"
            for name, axioms in expected.items()
        )
        MODULE.audit('Inv48MinimumMax', report)
        for invalid in [
            '\n'.join(report.splitlines()[1:]), report + '\n' + report.splitlines()[0],
            report.replace('depends on axioms: [', 'depends on axioms: [sorryAx, ', 1),
            report.replace('depends on axioms: [', 'depends on axioms: [Lean.ofReduceBool, ', 1),
        ]:
            with self.subTest(report=invalid), self.assertRaises(ValueError):
                MODULE.audit('Inv48MinimumMax', invalid)

    def test_request_execution_exact_audits(self):
        names = {
            'captured_source', 'captured_observed_body',
            'public_request_body', 'request_quote_and_escrow',
        }
        self.assertEqual(MODULE.ROOTS['Inv48RequestExecution'], names)
        expected = {name: MODULE.STANDARD_AXIOMS for name in names}
        self.assertEqual(MODULE.EXACT_AXIOMS['Inv48RequestExecution'], expected)
        report = '\n'.join(
            f"'Inv48.RequestExecution.{name}' depends on axioms: [{', '.join(sorted(axioms))}]"
            for name, axioms in expected.items()
        )
        MODULE.audit('Inv48RequestExecution', report)
        for invalid in [
            '\n'.join(report.splitlines()[1:]), report + '\n' + report.splitlines()[0],
            report.replace('depends on axioms: [', 'depends on axioms: [sorryAx, ', 1),
            report.replace('depends on axioms: [', 'depends on axioms: [Lean.ofReduceBool, ', 1),
        ]:
            with self.subTest(report=invalid), self.assertRaises(ValueError):
                MODULE.audit('Inv48RequestExecution', invalid)

    def test_quote_suffix_exact_audits(self):
        names = {'quote_observed_suffix', 'suffix_rep_site', 'suffix_rep_checkpoint', 'ordered_adjacent', 'suffix_rep_predecessor', 'quote_observed_rep_check', 'quote_rep_write_frame', 'ordered_rep_frame', 'rep_write_to_check_bound', 'quote_other_write_frame', 'quote_observed_rep_bound', 'rep_declaration_frame', 'rep_copy_declaration_frame', 'quote_other_resolver', 'rep_other_assignment_frame', 'rep_scalar_return_frame', 'rep_floor_call_frame', 'rep_ceil_call_frame', 'quote_width_runtime', 'rep_collateral_guard_frame', 'rep_clean_other_assignment_frame', 'cleanup_local_fuel_runtime', 'cleanup_field_fuel_runtime', 'quote_halt_runtime', 'rep_actual_halt_frame', 'rep_hoist_declaration_frame', 'rep_check_tail_frames', 'hoist_cleanup_runtime', 'rep_tail_source', 'quote_observed_tail_frames', 'rep_word_assignment_frame', 'lookup_pop_missing', 'rep_pop_scope_frame', 'rep_scalar_hoist_exit', 'rep_ceil_hoist_frame', 'cleanup_immutable_runtime', 'cleanup_immutable_declaration', 'successful_floor_assignment', 'rep_floor_hoist_frame', 'scripted_observed_run', 'aggregate_base_frame', 'aggregate_observed_assignment', 'aggregate_hoist_cut', 'rep_aggregate_hoist_frame', 'rep_floor_write_frame', 'rep_prefix_source', 'rep_hoist_zero', 'rep_check_all_frames', 'quote_observed_all_frames', 'quote_observed_concrete_bound', 'rep_rounded_hoist_frame', 'minimum_hoist_call', 'minimum_quote_site', 'quote_observed_minimum_call', 'quote_observed_minimum_body', 'internal_entry_memory', 'minimum_entry_price', 'minimum_hoist_canonical_call', 'minimum_scalar_signature', 'ordered_before_return', 'block_returned', 'minimum_body_return_boundary', 'quote_observed_minimum_return'}
        self.assertEqual(MODULE.ROOTS['Inv48QuoteSuffix'], names)
        expected = {name: MODULE.STANDARD_AXIOMS for name in names}
        expected['rep_prefix_source'] = {'propext'}
        expected['minimum_quote_site'] = {'propext'}
        expected['minimum_scalar_signature'] = {'propext'}
        self.assertEqual(MODULE.EXACT_AXIOMS['Inv48QuoteSuffix'], expected)
        report = '\n'.join(
            f"'Inv48.MainExecution.{name}' depends on axioms: [{', '.join(sorted(axioms))}]"
            for name, axioms in expected.items()
        )
        MODULE.audit('Inv48QuoteSuffix', report)
        for invalid in [
            '\n'.join(report.splitlines()[1:]), report + '\n' + report.splitlines()[0],
            report.replace('depends on axioms: [', 'depends on axioms: [sorryAx, ', 1),
            report.replace('depends on axioms: [', 'depends on axioms: [Lean.ofReduceBool, ', 1),
            report.replace('depends on axioms: [', 'depends on axioms: [Inv32PanicChoice.computes._native.native_decide.ax_1_1, ', 1),
        ]:
            with self.subTest(report=invalid), self.assertRaises(ValueError):
                MODULE.audit('Inv48QuoteSuffix', invalid)

    def test_memory_exact_audits(self):
        names = {
            'quote_initial_allocation', 'allocation_preserves_earlier', 'raw_assign_allocation', 'quote_localization_frontier',
            'assign_word_allocation', 'cleanup_self_execution', 'cleanup_self_quote_frame',
            'cleanup_sequence_frame', 'cleanup_then_localization',
            'allocation_read', 'raw_assign_memory', 'quote_localization',
            'quote_rep_cell_write', 'quote_rep_resolver', 'rep_writeback_cell_read',
            'rep_guard_from_cell', 'quote_tuple_cell_write', 'quote_other_field_write',
            'assign_word_memory', 'single_word_return_frame', 'floor_call_memory',
            'quote_entry_binding', 'quote_cell_ceiling_funding',
        }
        expected = {name: MODULE.STANDARD_AXIOMS for name in names}
        self.assertEqual(MODULE.EXACT_AXIOMS['Inv48MemoryExecution'], expected)
        self.assertEqual(MODULE.ROOTS['Inv48MemoryExecution'], names)
        report = '\n'.join(
            f"'Inv48.MainExecution.{name}' depends on axioms: [propext, Classical.choice, Quot.sound]"
            for name in sorted(names)
        )
        MODULE.audit('Inv48MemoryExecution', report)
        for invalid in [
            '\n'.join(report.splitlines()[1:]),
            report + '\n' + report.splitlines()[0],
            report.replace('Quot.sound', 'sorryAx', 1),
            report.replace('Quot.sound', 'Lean.ofReduceBool', 1),
            report.replace('Quot.sound', 'Inv32Newton.initial._native.bv_decide.ax_1_5', 1),
            report.replace(', Quot.sound', '', 1),
        ]:
            with self.subTest(report=invalid), self.assertRaises(ValueError):
                MODULE.audit('Inv48MemoryExecution', invalid)

    def test_ceil_div_memory_exact_audits(self):
        names = {'productValue', 'run', 'call', 'call_memory', 'linked_body_sound', 'call_rep_guard'}
        self.assertEqual(MODULE.EXACT_AXIOMS['Inv48CeilDivMemory'],
                         {name: MODULE.STANDARD_AXIOMS for name in names})
        report = '\n'.join(
            f"'Inv48.CurrentCeilDiv.{name}' depends on axioms: [propext, Classical.choice, Quot.sound]"
            for name in sorted(names)
        )
        MODULE.audit('Inv48CeilDivMemory', report)
        for invalid in [
            '\n'.join(report.splitlines()[1:]),
            report + '\n' + report.splitlines()[0],
            report.replace('Quot.sound', 'sorryAx', 1),
            report.replace('Quot.sound', 'Lean.ofReduceBool', 1),
            report.replace('Quot.sound', 'Inv32Newton.initial._native.bv_decide.ax_1_5', 1),
            report.replace(', Quot.sound', '', 1),
        ]:
            with self.subTest(report=invalid), self.assertRaises(ValueError):
                MODULE.audit('Inv48CeilDivMemory', invalid)

    def test_aggregate_exact_audits(self):
        expected = {
            'copyClean': MODULE.STANDARD_AXIOMS,
            'readWordRun': MODULE.STANDARD_AXIOMS,
            'reply_frame': MODULE.STANDARD_AXIOMS,
            'no_catch': {'propext', 'Quot.sound'},
            'declared_write': MODULE.STANDARD_AXIOMS,
            'returned_frame': MODULE.STANDARD_AXIOMS,
            'returned_rep_guard': MODULE.STANDARD_AXIOMS,
            'declared_oracle': MODULE.STANDARD_AXIOMS,
            'oracle_quote_frame': MODULE.STANDARD_AXIOMS,
            'caught_failure': MODULE.STANDARD_AXIOMS,
            'uncaught_failure': MODULE.STANDARD_AXIOMS,
            'oracle_site_sound': {'propext'},
        }
        self.assertEqual(MODULE.EXACT_AXIOMS['Inv48AggregateExecution'], expected)
        self.assertEqual(MODULE.ROOTS['Inv48AggregateExecution'], set(expected))
        report = '\n'.join(
            f"'Inv48.CurrentAggregate.{name}' depends on axioms: [{', '.join(sorted(axioms))}]"
            for name, axioms in expected.items()
        )
        MODULE.audit('Inv48AggregateExecution', report)
        for invalid in [
            '\n'.join(report.splitlines()[1:]),
            report + '\n' + report.splitlines()[0],
            report.replace('Quot.sound', 'sorryAx', 1),
            report.replace('Quot.sound', 'Lean.ofReduceBool', 1),
            report.replace('Quot.sound', 'Inv32Newton.initial._native.bv_decide.ax_1_5', 1),
            report.replace('Quot.sound', '', 1),
        ]:
            with self.subTest(report=invalid), self.assertRaises(ValueError):
                MODULE.audit('Inv48AggregateExecution', invalid)

    def test_complete_boundary_report(self):
        MODULE.audit('Inv48MainRouteBoundary', self.report())

    def test_missing_report_rejected(self):
        with self.assertRaises(ValueError):
            MODULE.audit('Inv48MainRouteBoundary', '\n'.join(self.report().splitlines()[1:]))

    def test_duplicate_report_rejected(self):
        with self.assertRaises(ValueError):
            MODULE.audit('Inv48MainRouteBoundary', self.report() + '\n' + self.report().splitlines()[0])

    def test_sorry_and_native_certificates_rejected(self):
        for axiom in ['sorryAx', 'Lean.ofReduceBool', 'Classical.choice']:
            with self.subTest(axiom=axiom), self.assertRaises(ValueError):
                MODULE.audit('Inv48MainRouteBoundary', self.report().replace('[propext]', f'[propext, {axiom}]', 1))

    def test_wrong_model_rejected_before_tool_invocation(self):
        with tempfile.TemporaryDirectory() as directory:
            model = Path(directory) / 'Model.lean'
            model.write_text('import Lean\n')
            with self.assertRaisesRegex(ValueError, 'model hash mismatch'):
                MODULE.replay(model, Path(directory), '/nonexistent/lean')

    def test_execution_audits(self):
        for module in ['Inv48OrderedExecution', 'Inv48QuoteExecution']:
            report = '\n'.join(
                f"'Inv48.MainExecution.{name}' depends on axioms: [propext, Classical.choice, Quot.sound]"
                for name in sorted(MODULE.ROOTS[module])
            )
            MODULE.audit(module, report)
            for invalid in [
                '\n'.join(report.splitlines()[1:]),
                report + '\n' + report.splitlines()[0],
                report.replace('Quot.sound', 'sorryAx', 1),
                report.replace('Quot.sound', 'Lean.ofReduceBool', 1),
            ]:
                with self.subTest(module=module, report=invalid), self.assertRaises(ValueError):
                    MODULE.audit(module, invalid)

    def test_pinned_execution_audits(self):
        report = '\n'.join(
            f"'Inv48.MainExecution.{name}' depends on axioms: [" +
            ('propext' if name == 'production_rounding_enum' else 'propext, Classical.choice, Quot.sound') + ']'
            for name in sorted(MODULE.ROOTS['Inv48PinnedExecution'])
        )
        MODULE.audit('Inv48PinnedExecution', report)
        for invalid in [
            '\n'.join(report.splitlines()[1:]),
            report + '\n' + report.splitlines()[0],
            report.replace('Quot.sound', 'sorryAx', 1),
            report.replace('Quot.sound', 'Inv32Newton.initial._native.bv_decide.ax_1_5', 1),
        ]:
            with self.subTest(report=invalid), self.assertRaises(ValueError):
                MODULE.audit('Inv48PinnedExecution', invalid)

    def test_ceiling_execution_audits(self):
        for module, namespace in [
            ('Inv48KernelBitVec', 'Inv48.KernelBitVec'),
            ('Inv48CeilingExecution', 'Inv48.MainExecution'),
        ]:
            report = '\n'.join(
                f"'{namespace}.{name}' depends on axioms: [propext, Classical.choice, Quot.sound]"
                for name in sorted(MODULE.ROOTS[module])
            )
            MODULE.audit(module, report)
            for invalid in [
                '\n'.join(report.splitlines()[1:]),
                report + '\n' + report.splitlines()[0],
                report.replace('Quot.sound', 'sorryAx', 1),
                report.replace('Quot.sound', 'Lean.ofReduceBool', 1),
                report.replace('Quot.sound', 'Inv32Newton.initial._native.bv_decide.ax_1_5', 1),
            ]:
                with self.subTest(module=module, report=invalid), self.assertRaises(ValueError):
                    MODULE.audit(module, invalid)

    def test_correspondence_and_operand_exact_audits(self):
        expected = {
            'Inv48ProductionCorrespondence': {
                'checked_source_preserved': {'propext', 'Classical.choice', 'Quot.sound'},
                'source_check_preserved': {'propext', 'Classical.choice', 'Quot.sound'},
                'program_source_preserved': {'propext', 'Classical.choice', 'Quot.sound'},
                'contract_source_and_core': {'propext', 'Classical.choice', 'Quot.sound'},
                'contract_raw_lowering': {'propext', 'Classical.choice', 'Quot.sound'},
                'production_raw_lowering': {'propext', 'Classical.choice', 'Quot.sound'},
            },
            'Inv48OperandExecution': {
                name: ({'propext'} if name == 'atPath_append' else
                       {'propext', 'Quot.sound'} if name in {
                           'caught_success', 'uint_cast_word', 'uint_cleanup_word'
                       } else {'propext', 'Classical.choice', 'Quot.sound'})
                for name in ['caught_success', 'uint_cast_word', 'uint_cleanup_word',
                             'cleanup_execution_word', 'lookup_declare_self',
                             'cleanup_declaration_word', 'atPath_append',
                             'pinned_operand_sites', 'quote_cleanup_operand',
                             'quote_operand_observations', 'ceiling_return_fit', 'ceiling_return_value']
            },
        }
        for module, roots in expected.items():
            self.assertEqual(MODULE.ROOTS[module], set(roots))
            rows = [f"'Inv48.MainExecution.{name}' depends on axioms: [{', '.join(sorted(axioms))}]"
                    for name, axioms in roots.items()]
            report = '\n'.join(rows)
            MODULE.audit(module, report)
            invalid = [report + '\n' + rows[0], '\n'.join(rows[1:])]
            for axiom in ['sorryAx', 'Lean.ofReduceBool', 'untrustedTableAuthentication']:
                invalid.append(report.replace('propext', axiom, 1))
            # Even another standard axiom must match the exact dependency set.
            if module == 'Inv48OperandExecution':
                invalid.append(report.replace('[propext]', '[propext, Classical.choice]', 1))
            for output in invalid:
                with self.subTest(module=module, output=output), self.assertRaises(ValueError):
                    MODULE.audit(module, output)

    def test_readback_exact_audits(self):
        names = [
            'frame_assign_lookup', 'frame_assign_missing', 'locals_assign_lookup',
            'assign_word_lookup', 'variable_word_eval', 'copy_word_eval',
            'copy_word_readback', 'pipeline_returned_word', 'quote_pipeline_returned_word',
        ]
        expected = {
            name: ({'propext'} if name in {
                'frame_assign_lookup', 'frame_assign_missing', 'locals_assign_lookup',
            } else {'propext', 'Classical.choice', 'Quot.sound'})
            for name in names
        }
        self.assertEqual(MODULE.EXACT_AXIOMS['Inv48ReadbackExecution'], expected)
        self.assertEqual(MODULE.ROOTS['Inv48ReadbackExecution'], set(names))
        rows = [f"'Inv48.MainExecution.{name}' depends on axioms: [{', '.join(sorted(axioms))}]"
                for name, axioms in expected.items()]
        report = '\n'.join(rows)
        MODULE.audit('Inv48ReadbackExecution', report)
        invalid = [report + '\n' + rows[0], '\n'.join(rows[1:])]
        for axiom in ['sorryAx', 'Lean.ofReduceBool',
                      'Inv32PanicChoice.computes._native.native_decide.ax_1_1']:
            invalid.append(report.replace('propext', axiom, 1))
        invalid.append(report.replace('[propext]', '[propext, Classical.choice]', 1))
        for output in invalid:
            with self.subTest(output=output), self.assertRaises(ValueError):
                MODULE.audit('Inv48ReadbackExecution', output)

    def test_hoist_exact_audits(self):
        names = [
            'frame_assign_other', 'locals_assign_other', 'assign_word_other',
            'frame_assign_none', 'top_declare_other', 'assign_word_top_other',
            'lookup_push_scope', 'assign_pop_scope', 'assign_word_pop_lookup',
            'declared_pipeline_entry', 'variable_word_list_runtime', 'index_unaliased_runtime',
            'index_variable_runtime', 'cleanup_index_runtime', 'cleanup_index_declaration',
            'pipeline_hoist_word', 'hoist_rhs', 'cast_rhs_preserving',
            'rep_writeback_execution', 'pinned_writeback_site', 'hoisted_region_site',
            'quote_declared_hoist_word', 'quote_hoist_writeback_execution',
        ]
        expected = {
            name: ({'propext'} if name in {
                'frame_assign_other', 'locals_assign_other', 'frame_assign_none',
            } else {'propext', 'Classical.choice', 'Quot.sound'})
            for name in names
        }
        self.assertEqual(MODULE.EXACT_AXIOMS['Inv48HoistExecution'], expected)
        self.assertEqual(MODULE.ROOTS['Inv48HoistExecution'], set(names))
        rows = [f"'Inv48.MainExecution.{name}' depends on axioms: [{', '.join(sorted(axioms))}]"
                for name, axioms in expected.items()]
        report = '\n'.join(rows)
        MODULE.audit('Inv48HoistExecution', report)
        invalid = [report + '\n' + rows[0], '\n'.join(rows[1:])]
        for axiom in ['sorryAx', 'Lean.ofReduceBool',
                      'Inv32PanicChoice.computes._native.native_decide.ax_1_1']:
            invalid.append(report.replace('propext', axiom, 1))
        invalid.append(report.replace('[propext]', '[propext, Classical.choice]', 1))
        invalid.append(report.replace('[Classical.choice, Quot.sound, propext]', '[Quot.sound, propext]', 1))
        for output in invalid:
            with self.subTest(output=output), self.assertRaises(ValueError):
                MODULE.audit('Inv48HoistExecution', output)

    def test_successful_rounded_exact_audits(self):
        for module, namespace, names in [
            ('Inv48SuccessfulFuel', 'Inv48.MainFuel', ['replay', 'replayList']),
            ('Inv48PipelineExecution', 'Inv48.MainExecution', [
                'variable_execution_runtime', 'cleanup_variable_runtime', 'cleanup_variable_declaration',
                'lookup_declare_other', 'pinned_pipeline_site', 'ordered_head', 'precision_declaration',
                'mode_declaration', 'pipeline_call_operands', 'pipeline_ceiling_result', 'quote_pipeline_ceiling_result',
            ]),
            ('Inv48SuccessfulRounded', 'Inv48.MainExecution', [
                'floorHoistOverflow', 'roundedOverflow', 'roundedCallOverflow', 'roundedFits', 'rounded_entry_frame',
                'successful_rounded_call', 'successful_ceiling_call', 'successful_rounded_return', 'quote_successful_ceiling_checkpoint', 'quote_successful_ceiling_funding',
            ]),
        ]:
            self.assertEqual(MODULE.ROOTS[module], set(names))
            report = '\n'.join(f"'{namespace}.{name}' depends on axioms: "
                               '[propext, Classical.choice, Quot.sound]' for name in names)
            MODULE.audit(module, report)
            for invalid in [
                '\n'.join(report.splitlines()[1:]), report + '\n' + report.splitlines()[0],
                *[report.replace('Quot.sound', axiom, 1) for axiom in [
                    'sorryAx', 'Lean.ofReduceBool',
                    'Inv32PanicChoice.computes._native.native_decide.ax_1_1',
                ]],
            ]:
                with self.subTest(module=module, output=invalid), self.assertRaises(ValueError):
                    MODULE.audit(module, invalid)

    def test_kernel_math_sources_override_historical_dependencies(self):
        here = Path(__file__).parent / 'inv48/CurrentFunding'
        with tempfile.TemporaryDirectory() as directory:
            model = Path(directory) / 'Model.lean'
            model.write_text('import Lean\n')
            sources = MODULE.math_sources(model, here)
        self.assertEqual(sources['Inv32Generated'], model)
        for name in ['Inv32ExecutionBridge', 'Inv32WideEntry', 'Inv32ProductValues',
                     'Inv32BoolHelper', 'Inv32Mul512', 'Inv32RoundingHelper', 'Inv32PanicChoice']:
            self.assertEqual(sources[name].parent, here / 'KernelMath')
            source = sources[name].read_text()
            self.assertNotIn('native_decide', source)
            self.assertNotIn('bv_decide', source)
        self.assertIn('RoundedMulDiv', sources)
        self.assertLess(list(sources).index('Inv48KernelBitVec'),
                        list(sources).index('Inv32ExecutionBridge'))

    def test_execution_sites_gate(self):
        markers = ['"CURRENT_QUOTE_SITES_PASS"', '"PINNED_REP_PIPELINE_PASS"', '"CURRENT_MATH_SITES_PASS"', '"HOISTED_REP_PIPELINE_PASS"', '"CURRENT_CEILDIV_BODY_PASS"', '"CURRENT_AGGREGATE_ORACLE_SITE_PASS"', '"CURRENT_CLONE_GETTERS_PASS"', '"CURRENT_REP_TAIL_PASS"', '"CURRENT_REP_PREFIX_PASS"', '"CURRENT_MINIMUM_BODY_PASS"', '"CURRENT_MINIMUM_MAX_PASS"', '"CURRENT_REQUEST_CALLS_PASS"', '"CURRENT_REP_MINIMUM_BODY_PASS"', '"CURRENT_COLLATERAL_MINIMUM_BODY_PASS"']
        valid = '\n'.join(markers)
        MODULE.audit_execution_sites(valid)
        invalid_reports = ['', *markers]
        for marker in markers:
            invalid_reports.extend([valid + '\n' + marker, valid.replace(marker, 'prefix ' + marker),
                                    '\n'.join(item for item in markers if item != marker)])
        for failure in [
            '"FAIL current quote translation"',
            '"FAIL current quote registration"',
            '"FAIL current quote sites"',
            '"FAIL pinned REP translation"',
            '"FAIL pinned REP registration"',
            '"FAIL pinned REP pipeline"',
            '"FAIL production Math translation"',
            '"FAIL production Math links"',
            '"FAIL hoisted REP translation"',
            '"FAIL hoisted REP registration"',
            '"FAIL hoisted REP sites"',
            '"FAIL ceilDiv translation"',
            '"FAIL ceilDiv body"',
            '"FAIL aggregate translation"',
            '"FAIL aggregate registration"',
            '"FAIL aggregate oracle site"',
        ]:
            invalid_reports.extend([failure, valid + '\n' + failure])
        for invalid in invalid_reports:
            with self.subTest(output=invalid), self.assertRaises(ValueError):
                MODULE.audit_execution_sites(invalid)

    def test_production_math_gate_required(self):
        with self.assertRaises(ValueError):
            MODULE.audit_execution_sites('"CURRENT_QUOTE_SITES_PASS"\n"PINNED_REP_PIPELINE_PASS"\n')

    def test_rounded_call_rejects_all_seven_native_certificates(self):
        report = "'RoundedMulDiv.roundedCall' depends on axioms: [propext, Classical.choice, Quot.sound]"
        MODULE.audit('Inv48RoundedCallAudit', report)
        for certificate in [
            'Inv32Newton.initial._native.bv_decide.ax_1_5',
            'Inv32Newton.lowbitOfOdd._native.bv_decide.ax_1_5',
            'Inv32ProductValues.biggest._native.native_decide.ax_1_1',
            'Inv32WideEntry.lowBitPos._native.bv_decide.ax_1_5',
            'Inv32BoolHelper.computed._native.native_decide.ax_1_1✝',
            'Inv32Mul512.impossibleBranch._native.native_decide.ax_1_1✝',
            'Inv32RoundingHelper.operation._native.native_decide.ax_1_1✝',
        ]:
            with self.subTest(certificate=certificate), self.assertRaises(ValueError):
                MODULE.audit('Inv48RoundedCallAudit', report.replace('Quot.sound', certificate))
        for invalid in ['', report + '\n' + report, report.replace('Quot.sound', 'sorryAx')]:
            with self.subTest(report=invalid), self.assertRaises(ValueError):
                MODULE.audit('Inv48RoundedCallAudit', invalid)

    def test_pinned_pipeline_gate_required(self):
        with self.assertRaises(ValueError):
            MODULE.audit_execution_sites('"CURRENT_QUOTE_SITES_PASS"\n')

    def test_arithmetic_roots_required(self):
        with self.assertRaises(ValueError):
            MODULE.audit('Inv48CheckedArithmetic', '')


if __name__ == '__main__':
    unittest.main()
