"""Replay the current generated-source boundary and ordered execution decomposition lemmas.

This is deliberately separate from the historical generated endpoint replay.
It rebuilds the Math dependency graph with isolated kernel proof overrides.
It does not certify public-execution-to-QuoteSuccess refinement.
"""

import argparse
import hashlib
import os
from pathlib import Path
import re
import subprocess
import tempfile

MODEL_SHA256 = 'd3f6cd63e54fa66bcd9826f0a74016536138833fa566a0b97dae236aa8aa2763'
CORE_REVISION = 'b0bdbfa7e1fb70efd0de9fdc55f1550695b63a95'
ROOTS = {
    'Inv48MainSourceBoundary': {
        'helper_operands', 'transfer_operands', 'plain_external', 'operations_external',
        'request_private', 'quote_private', 'helper_private',
        'historical_external_helper_absent', 'collateral_assignment', 'rep_assignment',
    },
    'Inv48MainRouteBoundary': {
        'plain_request_arguments', 'operations_request_arguments',
        'both_routes_same_funding_inputs', 'quote_width_guards', 'quote_minimum_guard',
    },
    'Inv48QuoteExecution': {
        'ordered_at', 'path_normal', 'guard_read_at', 'captured_call_normal',
        'quote_muldiv_call', 'quote_muldiv_outcomes', 'quote_funding',
    },
    'Inv48PinnedExecution': {
        'width_site_sound', 'pinned_guard_sites', 'pinned_quote_funding',
        'production_rounding_enum', 'assign_normal_writeback', 'finish_normal_writeback',
        'quote_muldiv_writeback', 'pinned_call_site',
    },
    'Inv48OrderedExecution': {
        'ordered_of_normal', 'ordered_split', 'ordered_checkpoint', 'block_ordered',
        'require_read', 'bound_read', 'funding_from_reads', 'current_quote_ordered', 'internal_call_outcomes',
    },
    'Inv48CheckedArithmetic': {
        'bound_normal', 'require_normal', 'add_normal', 'mul_normal', 'sub_normal', 'div_normal',
        'funding_from_checkpoints',
    },
}

ROOTS['Inv48KernelBitVec'] = {'oddLowbit', 'lowbitPositive', 'initialKernel'}
ROOTS['Inv48CeilingExecution'] = {
    'math_sites_sound', 'checked_body', 'ceiling_call', 'ceiling_observed', 'quote_ceiling_checkpoint', 'generated_ceiling_call',
}
ROOTS['Inv48RoundedCallAudit'] = {'roundedCall'}


STANDARD_AXIOMS = {'propext', 'Classical.choice', 'Quot.sound'}
EXACT_AXIOMS = {
    'Inv48ProductionCorrespondence': {
        name: STANDARD_AXIOMS for name in [
            'checked_source_preserved', 'source_check_preserved', 'program_source_preserved',
            'contract_source_and_core', 'contract_raw_lowering', 'production_raw_lowering',
        ]
    },
    'Inv48OperandExecution': {
        name: ({'propext'} if name == 'atPath_append' else
               {'propext', 'Quot.sound'} if name in {
                   'caught_success', 'uint_cast_word', 'uint_cleanup_word'
               } else STANDARD_AXIOMS)
        for name in ['caught_success', 'uint_cast_word', 'uint_cleanup_word',
                     'cleanup_execution_word', 'lookup_declare_self',
                     'cleanup_declaration_word', 'atPath_append',
                     'pinned_operand_sites', 'quote_cleanup_operand', 'quote_operand_observations',
                     'ceiling_return_fit', 'ceiling_return_value']
    },
}
EXACT_AXIOMS.update({
    'Inv48AggregateExecution': {
        name: ({'propext', 'Quot.sound'} if name == 'no_catch' else
               {'propext'} if name == 'oracle_site_sound' else STANDARD_AXIOMS)
        for name in ['copyClean', 'readWordRun', 'reply_frame', 'no_catch', 'declared_write', 'returned_frame', 'declared_oracle', 'oracle_quote_frame', 'caught_failure', 'uncaught_failure', 'oracle_site_sound', 'returned_rep_guard']
    },
    'Inv48CeilDivMemory': {name: STANDARD_AXIOMS for name in [
        'productValue', 'run', 'call', 'call_memory', 'linked_body_sound', 'call_rep_guard',
    ]},
    'Inv48MemoryExecution': {name: STANDARD_AXIOMS for name in [
        'quote_initial_allocation', 'allocation_preserves_earlier', 'raw_assign_allocation', 'quote_localization_frontier',
        'assign_word_allocation', 'cleanup_self_execution', 'cleanup_self_quote_frame',
        'cleanup_sequence_frame', 'cleanup_then_localization',
        'allocation_read', 'raw_assign_memory', 'quote_localization',
        'quote_rep_cell_write', 'quote_rep_resolver', 'rep_writeback_cell_read',
        'rep_guard_from_cell', 'quote_tuple_cell_write', 'quote_other_field_write',
        'assign_word_memory', 'single_word_return_frame', 'floor_call_memory',
        'quote_entry_binding', 'quote_cell_ceiling_funding',
    ]},
    'Inv48HoistExecution': {
        name: ({'propext'} if name in {
            'frame_assign_other', 'locals_assign_other', 'frame_assign_none',
        } else STANDARD_AXIOMS)
        for name in [
            'frame_assign_other', 'locals_assign_other', 'assign_word_other',
            'frame_assign_none', 'top_declare_other', 'assign_word_top_other',
            'lookup_push_scope', 'assign_pop_scope', 'assign_word_pop_lookup',
            'declared_pipeline_entry', 'variable_word_list_runtime', 'index_unaliased_runtime',
            'index_variable_runtime', 'cleanup_index_runtime', 'cleanup_index_declaration',
            'pipeline_hoist_word', 'hoist_rhs', 'cast_rhs_preserving',
            'rep_writeback_execution', 'pinned_writeback_site', 'hoisted_region_site',
            'quote_declared_hoist_word', 'quote_hoist_writeback_execution',
        ]
    },
    'Inv48ReadbackExecution': {
        name: ({'propext'} if name in {
            'frame_assign_lookup', 'frame_assign_missing', 'locals_assign_lookup',
        } else STANDARD_AXIOMS)
        for name in ['frame_assign_lookup', 'frame_assign_missing', 'locals_assign_lookup',
                     'assign_word_lookup', 'variable_word_eval', 'copy_word_eval',
                     'copy_word_readback', 'pipeline_returned_word', 'quote_pipeline_returned_word']
    },
    'Inv48PipelineExecution': {name: STANDARD_AXIOMS for name in [
        'variable_execution_runtime', 'cleanup_variable_runtime', 'cleanup_variable_declaration',
        'lookup_declare_other', 'pinned_pipeline_site', 'ordered_head', 'precision_declaration',
        'mode_declaration', 'pipeline_call_operands', 'pipeline_ceiling_result', 'quote_pipeline_ceiling_result',
    ]},
    'Inv48SuccessfulFuel': {name: STANDARD_AXIOMS for name in ['replay', 'replayList']},
    'Inv48SuccessfulRounded': {name: STANDARD_AXIOMS for name in [
        'floorHoistOverflow', 'roundedOverflow', 'roundedCallOverflow', 'roundedFits', 'rounded_entry_frame',
        'successful_rounded_call', 'successful_ceiling_call', 'successful_rounded_return', 'quote_successful_ceiling_checkpoint', 'quote_successful_ceiling_funding',
    ]},
})
EXACT_AXIOMS.update({
    'Inv48CloneBound': {
        'addressRead': STANDARD_AXIOMS,
        'wordBlock': STANDARD_AXIOMS,
        'execute': STANDARD_AXIOMS,
        'call': STANDARD_AXIOMS,
    },
    'Inv48CloneBytes': {
        'byteBound': {'propext'},
        'prefixBound': {'propext', 'Quot.sound'},
        'prefixWordBound': {'propext', 'Quot.sound'},
        'byteLookup': STANDARD_AXIOMS,
        'shiftEight': STANDARD_AXIOMS,
        'combine': STANDARD_AXIOMS,
    },
    'Inv48CloneCall': {
        'call': STANDARD_AXIOMS,
        'post_cell': STANDARD_AXIOMS,
        'post_frame': STANDARD_AXIOMS,
    },
    'Inv48CloneExecution': {
        'memorySetup': STANDARD_AXIOMS,
        'offsetRead': STANDARD_AXIOMS,
        'sizeTest': STANDARD_AXIOMS,
        'decodeBlock': STANDARD_AXIOMS,
        'decode': STANDARD_AXIOMS,
    },
    'Inv48CloneExpressions': {
        'literal': STANDARD_AXIOMS,
        'double': STANDARD_AXIOMS,
        'castBits': STANDARD_AXIOMS,
        'andTrue': STANDARD_AXIOMS,
        'yes': STANDARD_AXIOMS,
        'readIndexOK': STANDARD_AXIOMS,
        'readNextWord': STANDARD_AXIOMS,
    },
    'Inv48CloneFrames': {
        'assigned_frame': STANDARD_AXIOMS,
        'two_allocations': STANDARD_AXIOMS,
        'oracle_return_guard': STANDARD_AXIOMS,
    },
    'Inv48CloneGetters': {
        'wrapper': STANDARD_AXIOMS,
        'universeRun': STANDARD_AXIOMS,
        'poolRun': STANDARD_AXIOMS,
        'getterCall': STANDARD_AXIOMS,
        'universeCall': STANDARD_AXIOMS,
        'poolCall': STANDARD_AXIOMS,
    },
    'Inv48CloneLoop': {
        'loaded': STANDARD_AXIOMS,
        'loopTest': STANDARD_AXIOMS,
        'loopStep': STANDARD_AXIOMS,
        'loop': STANDARD_AXIOMS,
    },
    'Inv48CloneMemory': {
        'bindPure': {'propext', 'Quot.sound'},
        'liftPure': {'propext', 'Quot.sound'},
        'selfRead': STANDARD_AXIOMS,
        'sizeRead': STANDARD_AXIOMS,
        'localBytes': STANDARD_AXIOMS,
        'localSize': STANDARD_AXIOMS,
        'readByte': STANDARD_AXIOMS,
    },
    'Inv48CloneSites': {
        'aggregate_sound': {'propext'},
        'word_sound': {'propext'},
        'bound_sound': {'propext'},
        'universe_sound': {'propext'},
        'pool_sound': {'propext'},
    },
})
EXACT_AXIOMS['Inv48AggregateBody'] = {
    'callerWidth': STANDARD_AXIOMS,
    'hoistRun': STANDARD_AXIOMS,
    'cleanup248': STANDARD_AXIOMS,
    'prefixRun': STANDARD_AXIOMS,
    'runWithBind': STANDARD_AXIOMS,
    'seqRun': STANDARD_AXIOMS,
    'blockRun': STANDARD_AXIOMS,
    'seqAppend': STANDARD_AXIOMS,
    'bodyRun': STANDARD_AXIOMS,
    'callerRun': STANDARD_AXIOMS,
    'callerGuard': STANDARD_AXIOMS,
}
EXACT_AXIOMS['Inv48OracleInputs'] = {
    'target': STANDARD_AXIOMS,
    'calldata': STANDARD_AXIOMS,
    'inputs': STANDARD_AXIOMS,
    'word_clean': {'propext'},
    'wire_clean': {'propext'},
    'bodyRun': STANDARD_AXIOMS,
    'callerRun': STANDARD_AXIOMS,
    'callerCell': STANDARD_AXIOMS,
}
EXACT_AXIOMS['Inv48QuoteSuffix'] = {
    'quote_observed_suffix': STANDARD_AXIOMS,
    'suffix_rep_site': STANDARD_AXIOMS,
    'suffix_rep_checkpoint': STANDARD_AXIOMS,
    'ordered_adjacent': STANDARD_AXIOMS,
    'suffix_rep_predecessor': STANDARD_AXIOMS,
    'quote_observed_rep_check': STANDARD_AXIOMS,
    'quote_rep_write_frame': STANDARD_AXIOMS,
    'ordered_rep_frame': STANDARD_AXIOMS,
    'rep_write_to_check_bound': STANDARD_AXIOMS,
    'quote_other_write_frame': STANDARD_AXIOMS,
    'quote_observed_rep_bound': STANDARD_AXIOMS,
    'rep_declaration_frame': STANDARD_AXIOMS,
    'rep_copy_declaration_frame': STANDARD_AXIOMS,
    'quote_other_resolver': STANDARD_AXIOMS,
    'rep_other_assignment_frame': STANDARD_AXIOMS,
    'rep_scalar_return_frame': STANDARD_AXIOMS,
    'rep_floor_call_frame': STANDARD_AXIOMS,
    'rep_ceil_call_frame': STANDARD_AXIOMS,
    'quote_width_runtime': STANDARD_AXIOMS,
    'rep_collateral_guard_frame': STANDARD_AXIOMS,
    'rep_clean_other_assignment_frame': STANDARD_AXIOMS,
    'cleanup_local_fuel_runtime': STANDARD_AXIOMS,
    'cleanup_field_fuel_runtime': STANDARD_AXIOMS,
    'quote_halt_runtime': STANDARD_AXIOMS,
    'rep_actual_halt_frame': STANDARD_AXIOMS,
    'rep_hoist_declaration_frame': STANDARD_AXIOMS,
    'rep_check_tail_frames': STANDARD_AXIOMS,
    'hoist_cleanup_runtime': STANDARD_AXIOMS,
    'rep_tail_source': STANDARD_AXIOMS,
    'quote_observed_tail_frames': STANDARD_AXIOMS,
    'rep_word_assignment_frame': STANDARD_AXIOMS,
    'lookup_pop_missing': STANDARD_AXIOMS,
    'rep_pop_scope_frame': STANDARD_AXIOMS,
    'rep_scalar_hoist_exit': STANDARD_AXIOMS,
    'rep_ceil_hoist_frame': STANDARD_AXIOMS,
    'cleanup_immutable_runtime': STANDARD_AXIOMS,
    'cleanup_immutable_declaration': STANDARD_AXIOMS,
    'successful_floor_assignment': STANDARD_AXIOMS,
    'rep_floor_hoist_frame': STANDARD_AXIOMS,
    'scripted_observed_run': STANDARD_AXIOMS,
    'aggregate_base_frame': STANDARD_AXIOMS,
    'aggregate_observed_assignment': STANDARD_AXIOMS,
    'aggregate_hoist_cut': STANDARD_AXIOMS,
    'rep_aggregate_hoist_frame': STANDARD_AXIOMS,
    'rep_floor_write_frame': STANDARD_AXIOMS,
    'rep_prefix_source': {'propext'},
    'rep_hoist_zero': STANDARD_AXIOMS,
    'rep_check_all_frames': STANDARD_AXIOMS,
    'quote_observed_all_frames': STANDARD_AXIOMS,
    'quote_observed_concrete_bound': STANDARD_AXIOMS,
    'rep_rounded_hoist_frame': STANDARD_AXIOMS,
    'minimum_hoist_call': STANDARD_AXIOMS,
    'minimum_quote_site': {'propext'},
    'quote_observed_minimum_call': STANDARD_AXIOMS,
    'quote_observed_minimum_body': STANDARD_AXIOMS,
    'internal_entry_memory': STANDARD_AXIOMS,
    'minimum_entry_price': STANDARD_AXIOMS,
    'minimum_hoist_canonical_call': STANDARD_AXIOMS,
    'minimum_scalar_signature': {'propext'},
    'ordered_before_return': STANDARD_AXIOMS,
    'block_returned': STANDARD_AXIOMS,
    'minimum_body_return_boundary': STANDARD_AXIOMS,
    'quote_observed_minimum_return': STANDARD_AXIOMS,
}
ROOTS.update({module: set(roots) for module, roots in EXACT_AXIOMS.items()})


def math_sources(model, here):
    """Rebuild the generic Math dependency graph, shadowing only current proof sources."""
    formal = here.parent.parent
    available = {path.stem: path for directory in ['inv32', 'inv03']
                 for path in (formal / directory).glob('*.lean')}
    available.update({path.stem: path for path in (here / 'KernelMath').glob('*.lean')})
    for directory, names in {
        'inv08': ['Inv08ReleaseQuote', 'Inv08GenericReads', 'Inv08MainCloneShapes'],
        'inv40': ['Inv40Thresholds', 'Inv40Evaluation'],
    }.items():
        for name in names:
            available[name] = formal / directory / f'{name}.lean'
    available['Inv32Generated'] = model
    ordered = {}
    visiting = set()

    def visit(name):
        if name in ordered:
            return
        if name in visiting:
            raise ValueError(f'Cyclic Math source import: {name}')
        visiting.add(name)
        source = available[name]
        if name != 'Inv32Generated':
            for dependency in re.findall(r'^import (\w+)$', source.read_text(), re.M):
                if dependency in available:
                    visit(dependency)
        ordered[name] = source
        visiting.remove(name)

    for name in ['Inv48MinimaCeilFormula', 'Inv48MinimaCeilEval']:
        available[name] = formal / 'inv48' / f'{name}.lean'
    visit('RoundedMulDiv')
    visit('Inv48MinimaCeilEval')
    visit('Inv03Expressions')
    visit('Inv08MainCloneShapes')
    return ordered


ROOTS['Inv48RepMinimum'] = {'prefixRun', 'ceilHoistRun', 'target', 'calldata', 'inputs',
                            'wire_clean', 'ceilingFits', 'bodyRun', 'body_sound', 'actualReturn', 'actualReturnAbi'}
EXACT_AXIOMS['Inv48RepMinimum'] = {
    name: ({'propext'} if name in {'wire_clean', 'body_sound'} else
           {'propext', 'Quot.sound'} if name == 'ceilingFits' else STANDARD_AXIOMS)
    for name in ROOTS['Inv48RepMinimum']
}

ROOTS['Inv48MinimumScalars'] = {'hoist_checkpoint', 'minimum_scalar_checkpoints', 'scalar_entry',
        'rep_observed_result', 'aggregate_observed_result', 'rounded_collateral_frame',
        'arithmetic_raw_return', 'arithmetic_abi_return', 'rep_observed_writeback', 'arithmetic_value', 'arithmetic_value_core', 'max_nat_hoist'}
EXACT_AXIOMS['Inv48MinimumScalars'] = {
    name: STANDARD_AXIOMS for name in ROOTS['Inv48MinimumScalars']
}

ROOTS['Inv48CollateralMinimum'] = {'scalarCall', 'hoistRun', 'addValue', 'bodyRun',
                                   'body_sound', 'actualReturn', 'repCallerRun', 'actualReturnAbi'}
EXACT_AXIOMS['Inv48CollateralMinimum'] = {
    name: STANDARD_AXIOMS for name in ROOTS['Inv48CollateralMinimum']
}

ROOTS['Inv48QuoteFrontier'] = {'refl', 'trans', 'of_memory', 'aggregate_return', 'restored_return', 'restored_guard'}
EXACT_AXIOMS['Inv48QuoteFrontier'] = {
    name: STANDARD_AXIOMS for name in ROOTS['Inv48QuoteFrontier']
}

ROOTS['Inv48MinimumExecution'] = {
    'observed_minimum_source', 'minimum_prelude_never_returns',
    'observed_minimum_prefix_syntax', 'minimum_list_return',
    'minimum_return_never_normal', 'observed_minimum_never_normal',
    'observed_minimum_return_prefix', 'minimum_nonzero_read',
    'minimum_guard_positive', 'quote_observed_current_minimum',
    'minimum_outer_price', 'minimum_observed_guards',
    'quote_observed_minimum_guards', 'minimum_arithmetic_checkpoints',
    'minimum_clean_local', 'minimum_rounded_hoist',
}
EXACT_AXIOMS['Inv48MinimumExecution'] = {
    name: ({'propext'} if name in {
        'observed_minimum_source', 'observed_minimum_prefix_syntax',
    } else STANDARD_AXIOMS)
    for name in ROOTS['Inv48MinimumExecution']
}

ROOTS['Inv48MinimumMax'] = {
    'source', 'condition_read', 'hoist_execute', 'return_hoist',
    'execute', 'call', 'linked', 'cast_local', 'minimum_max_hoist',
}
EXACT_AXIOMS['Inv48MinimumMax'] = {
    name: ({'propext'} if name == 'source' else STANDARD_AXIOMS)
    for name in ROOTS['Inv48MinimumMax']
}

ROOTS['Inv48RequestExecution'] = {
    'captured_source', 'captured_observed_body',
    'public_request_body', 'request_quote_and_escrow',
}
EXACT_AXIOMS['Inv48RequestExecution'] = {
    name: STANDARD_AXIOMS for name in ROOTS['Inv48RequestExecution']
}

ROOTS['Inv48ReportMinimum'] = {'body_sound', 'bodyRun', 'prefixRun', 'calldata'}
EXACT_AXIOMS['Inv48ReportMinimum'] = {
    name: ({'propext'} if name == 'body_sound' else STANDARD_AXIOMS)
    for name in ROOTS['Inv48ReportMinimum']
}

ROOTS['Inv48ScalarTransport'] = {'minimum_arithmetic_return', 'hoistRun', 'hoist_observed', 'helper_pair'}
EXACT_AXIOMS['Inv48ScalarTransport'] = {name: STANDARD_AXIOMS for name in ROOTS['Inv48ScalarTransport']}

ROOTS['Inv48CollateralObserved'] = {'bodyRun', 'bodyRunState', 'aggregate_frame', 'report_frame', 'bodyRunFramed', 'checkpoint_result', 'observed_result'}
EXACT_AXIOMS['Inv48CollateralObserved'] = {name: STANDARD_AXIOMS for name in ROOTS['Inv48CollateralObserved']}

ROOTS['Inv48RequestArguments'] = {'words3', 'argument_readback', 'words4', 'observed_arguments', 'argument_site_sound', 'words6'}
EXACT_AXIOMS['Inv48RequestArguments'] = {name: STANDARD_AXIOMS for name in ROOTS['Inv48RequestArguments']}

ROOTS['Inv48MinimumDerived'] = {'whole_checkpoints', 'pair_arithmetic_return', 'collateral_fits', 'pair_result'}
EXACT_AXIOMS['Inv48MinimumDerived'] = {name: STANDARD_AXIOMS for name in ROOTS['Inv48MinimumDerived']}

ROOTS['Inv48LiquidationPrelude'] = {
    'quotientFits', 'ltValue', 'uncertaintyEval', 'body_sound', 'prologue',
    'denominatorFits', 'addChecked', 'denominatorEval', 'hoistEval', 'returnEval',
    'bodyEval', 'callerRun', 'uncertaintyFromRun', 'ordered_execution',
    'observed_uncertainty', 'observed_result', 'caller_frame',
}
EXACT_AXIOMS['Inv48LiquidationPrelude'] = {
    name: ({'propext'} if name == 'body_sound' else
           {'propext', 'Quot.sound'} if name == 'denominatorFits' else STANDARD_AXIOMS)
    for name in ROOTS['Inv48LiquidationPrelude']
}

ROOTS['Inv48LiquidationWrapper'] = {'never_normal', 'observed_call', 'wrapper_call', 'wrapper_frame', 'wrapper_source'}
EXACT_AXIOMS['Inv48LiquidationWrapper'] = {name: ({'propext'} if name == 'wrapper_source' else STANDARD_AXIOMS) for name in ROOTS['Inv48LiquidationWrapper']}

ROOTS['Inv48MinimumJoined'] = {'assign_drop_other', 'wrapper_output', 'guard_frame', 'prelude_frame', 'outer_frame', 'whole_return', 'caller_writeback'}
EXACT_AXIOMS['Inv48MinimumJoined'] = {name: STANDARD_AXIOMS for name in ROOTS['Inv48MinimumJoined']}

ROOTS['Inv48RequestNumeric'] = {'quote_declarations', 'quote_block_arguments', 'request_quote_numeric', 'quote_block_source'}
EXACT_AXIOMS['Inv48RequestNumeric'] = {name: ({'propext'} if name == 'quote_block_source' else STANDARD_AXIOMS) for name in ROOTS['Inv48RequestNumeric']}

ROOTS['Inv48RequestFields'] = {'quote_field', 'gas_read', 'cleanup32_local', 'public_prefix_words', 'escrow_prefix_words', 'prefix_call', 'public_block_arguments', 'escrow_block_arguments', 'public_source', 'escrow_source', 'public_numeric', 'escrow_numeric'}
EXACT_AXIOMS['Inv48RequestFields'] = {name: ({'propext'} if name in {'public_source', 'escrow_source'} else STANDARD_AXIOMS) for name in ROOTS['Inv48RequestFields']}

ROOTS['Inv48RequestTransport'] = {
    'assign_reference', 'quote_return', 'reference_copy', 'quote_alias', 'quote_to_escrow',
    'request_entry', 'numeric_request_entry', 'frame_assign_same', 'locals_assign_same',
    'source_cleanup', 'source_prefix', 'transport_source', 'quote_entry', 'operations_gas_guard',
    'gas_getter_body', 'gas_getter_source', 'request_signature', 'operations_gas_source',
    'gas_getter_call', 'quote_return_to_escrow', 'source_prefix_source', 'gas_hoist',
    'plain_gas_prefix', 'plain_request_numeric', 'plain_route_numeric', 'plain_skeleton_source',
    'plain_route_source', 'plain_source_request',
    'operations_callback_eval', 'operations_callback_prefix', 'operations_callback_request',
    'operations_callback_source',
}
EXACT_AXIOMS['Inv48RequestTransport'] = {
    name: ({'propext'} if name in {'frame_assign_same', 'locals_assign_same', 'transport_source',
        'gas_getter_source', 'request_signature', 'operations_gas_source', 'source_prefix_source',
        'plain_skeleton_source', 'operations_callback_source'} else STANDARD_AXIOMS)
    for name in ROOTS['Inv48RequestTransport']
}


# Current operations validation: exact roots and exact kernel axiom sets.
ROOTS['Inv48OperationsEntry'] = {
    'budgetRead', 'budget_eval', 'deadlineRead', 'lengthRead',
    'operations_request', 'priceRead', 'validation_prefix', 'validation_source',
}
EXACT_AXIOMS['Inv48OperationsEntry'] = {
    'budgetRead': {'propext'},
    'budget_eval': STANDARD_AXIOMS,
    'deadlineRead': {'propext'},
    'lengthRead': {'propext'},
    'operations_request': STANDARD_AXIOMS,
    'priceRead': {'propext'},
    'validation_prefix': STANDARD_AXIOMS,
    'validation_source': {'propext'},
}

ROOTS['Inv48OperationsLoop'] = {
    'bindFalls', 'envDropLookup', 'forSuccessful', 'initializedInvariant',
    'iterationFalls', 'iterationInvariant', 'leafFalls', 'listFalls',
    'postFalls', 'postInvariant', 'pureFalls', 'scopeFalls',
    'scopedFor', 'validationInputs', 'writeDeep',
}
EXACT_AXIOMS['Inv48OperationsLoop'] = {
    'bindFalls': STANDARD_AXIOMS,
    'envDropLookup': {'propext'},
    'forSuccessful': STANDARD_AXIOMS,
    'initializedInvariant': STANDARD_AXIOMS,
    'iterationFalls': STANDARD_AXIOMS,
    'iterationInvariant': STANDARD_AXIOMS,
    'leafFalls': STANDARD_AXIOMS,
    'listFalls': STANDARD_AXIOMS,
    'postFalls': STANDARD_AXIOMS,
    'postInvariant': STANDARD_AXIOMS,
    'pureFalls': STANDARD_AXIOMS,
    'scopeFalls': STANDARD_AXIOMS,
    'scopedFor': STANDARD_AXIOMS,
    'validationInputs': STANDARD_AXIOMS,
    'writeDeep': STANDARD_AXIOMS,
}

ROOTS['Inv48OperationsPrefix'] = {
    'bindSuccessful', 'blockNormal', 'frozen', 'frozenBind',
    'frozenLift', 'pureResult', 'readFuel', 'requireRuntime',
    'sequenceNormal',
}
EXACT_AXIOMS['Inv48OperationsPrefix'] = {
    'bindSuccessful': {'propext', 'Quot.sound'},
    'blockNormal': STANDARD_AXIOMS,
    'frozen': STANDARD_AXIOMS,
    'frozenBind': STANDARD_AXIOMS,
    'frozenLift': STANDARD_AXIOMS,
    'pureResult': {'propext', 'Quot.sound'},
    'readFuel': STANDARD_AXIOMS,
    'requireRuntime': STANDARD_AXIOMS,
    'sequenceNormal': STANDARD_AXIOMS,
}

ROOTS['Inv48OperationsRoute'] = {
    'operations_route', 'operations_route_source', 'operations_skeleton_source', 'operations_source_request',
}
EXACT_AXIOMS['Inv48OperationsRoute'] = {
    'operations_route': STANDARD_AXIOMS,
    'operations_route_source': STANDARD_AXIOMS,
    'operations_skeleton_source': {'propext'},
    'operations_source_request': STANDARD_AXIOMS,
}

ROOTS['Inv48OperationsSyntax'] = {
    'actualAssignmentShape', 'actualLoopShape', 'conditionFrozen', 'conditionRead',
    'firstFrozen', 'firstRead', 'iterationShape', 'rhsFrozen',
    'rhsRead', 'secondFrozen', 'secondRead',
}
EXACT_AXIOMS['Inv48OperationsSyntax'] = {
    'actualAssignmentShape': {'propext'},
    'actualLoopShape': {'propext'},
    'conditionFrozen': STANDARD_AXIOMS,
    'conditionRead': {'propext'},
    'firstFrozen': STANDARD_AXIOMS,
    'firstRead': {'propext'},
    'iterationShape': {'propext'},
    'rhsFrozen': STANDARD_AXIOMS,
    'rhsRead': {'propext'},
    'secondFrozen': STANDARD_AXIOMS,
    'secondRead': {'propext'},
}

ROOTS['Inv48OperationsWrites'] = {
    'assignmentWrite', 'cleanupWord', 'envAssigned', 'envLookup',
    'frameAssigned', 'frameLookup', 'frameMissing', 'gasWrite',
    'incWrite', 'iterationWrite', 'postWrite', 'pushInputs',
    'scalarPushWrite', 'scalarWrite', 'wordAssigned', 'writeInputs',
}
EXACT_AXIOMS['Inv48OperationsWrites'] = {
    'assignmentWrite': STANDARD_AXIOMS,
    'cleanupWord': STANDARD_AXIOMS,
    'envAssigned': {'propext'},
    'envLookup': {'propext'},
    'frameAssigned': {'propext'},
    'frameLookup': {'propext'},
    'frameMissing': {'propext'},
    'gasWrite': STANDARD_AXIOMS,
    'incWrite': STANDARD_AXIOMS,
    'iterationWrite': STANDARD_AXIOMS,
    'postWrite': STANDARD_AXIOMS,
    'pushInputs': STANDARD_AXIOMS,
    'scalarPushWrite': STANDARD_AXIOMS,
    'scalarWrite': STANDARD_AXIOMS,
    'wordAssigned': STANDARD_AXIOMS,
    'writeInputs': STANDARD_AXIOMS,
}

# Current private-prefix and same-invocation quote/escrow transport.
ROOTS['Inv48PrivateBounty'] = {
    'bountyFrame',
    'bountyInnerFrame',
}
EXACT_AXIOMS['Inv48PrivateBounty'] = {
    'bountyFrame': STANDARD_AXIOMS,
    'bountyInnerFrame': STANDARD_AXIOMS,
}

ROOTS['Inv48PrivateContinuation'] = {
    'guards_hoist',
    'quote_copy_end',
    'request_suffix',
}
EXACT_AXIOMS['Inv48PrivateContinuation'] = {
    'guards_hoist': STANDARD_AXIOMS,
    'quote_copy_end': STANDARD_AXIOMS,
    'request_suffix': STANDARD_AXIOMS,
}

ROOTS['Inv48PrivateExternal'] = {
    'externalLocals',
    'replyLocals',
    'singleBinding',
}
EXACT_AXIOMS['Inv48PrivateExternal'] = {
    'externalLocals': STANDARD_AXIOMS,
    'replyLocals': STANDARD_AXIOMS,
    'singleBinding': {'propext'},
}

ROOTS['Inv48PrivateFlow'] = {
    'escrow_entry',
    'escrow_signature',
    'numeric_escrow_entry',
    'flow_source',
    'four_rows',
    'quote_copy_source',
    'quote_signature',
    'request_quote_escrow',
    'suffix_path',
}
EXACT_AXIOMS['Inv48PrivateFlow'] = {
    'escrow_entry': STANDARD_AXIOMS,
    'escrow_signature': {'propext'},
    'numeric_escrow_entry': STANDARD_AXIOMS,
    'flow_source': STANDARD_AXIOMS,
    'four_rows': {'propext'},
    'quote_copy_source': {'propext'},
    'quote_signature': {'propext'},
    'request_quote_escrow': STANDARD_AXIOMS,
    'suffix_path': STANDARD_AXIOMS,
}

ROOTS['Inv48PrivateFrame'] = {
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
}
EXACT_AXIOMS['Inv48PrivateFrame'] = {
    'assignHead': STANDARD_AXIOMS,
    'assignSecond': STANDARD_AXIOMS,
    'assignVar': STANDARD_AXIOMS,
    'capturedScalar': STANDARD_AXIOMS,
    'castVarFrozen': STANDARD_AXIOMS,
    'cleanupVarFrozen': STANDARD_AXIOMS,
    'declarationNormal': STANDARD_AXIOMS,
    'defaultNormal': STANDARD_AXIOMS,
    'enteredSaved': STANDARD_AXIOMS,
    'foldedFrozen': STANDARD_AXIOMS,
    'immutableFrozen': STANDARD_AXIOMS,
    'refVarFrozen': STANDARD_AXIOMS,
    'refVarsFrozen': STANDARD_AXIOMS,
    'scalarBlock': STANDARD_AXIOMS,
    'singleList': STANDARD_AXIOMS,
    'varFrozen': STANDARD_AXIOMS,
}

ROOTS['Inv48NormalEvidence'] = {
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
    'quote_allocated_funding_priority_terminal',
    'escrow_production_immutable_layout', 'escrow_successive_stages',
    'escrow_start_responded', 'escrow_start_response_world',
    'escrow_callee_response_worlds', 'escrow_successive_ledger', 'escrow_successive_funding',
    'escrow_production_immutable_assignment', 'escrow_production_immutable_store',
    'escrow_production_initialized_fields', 'escrow_production_constructor_run',
    'escrow_production_report_run', 'escrow_production_report_storage', 'escrow_production_report_layout', 'escrow_production_start_run', 'escrow_production_start_observed',
    'quote_halt_guards_priority_tail',
    'escrow_production_constructor_source', 'escrow_production_start_source',
    'quote_settlement_fee_sum', 'quote_settlement_fee_floor', 'quote_settlement_fee_source',
    'quote_settlement_fee_body', 'quote_settlement_fee_priority_body',
    'quote_funding_middle', 'quote_funding_pre_halt', 'quote_settlement_fee_tail',
}
EXACT_AXIOMS['Inv48NormalEvidence'] = {
    root: ({'propext', 'Quot.sound'} if root == 'escrow_constructor_encoding' else {'propext'} if root in {'escrow_composition_source', 'allocation_source', 'fee_source', 'halt_max_source',
                           'escrow_create_source', 'escrow_pull_source', 'escrow_rep_source', 'escrow_start_source', 'quote_priority_source', 'quote_settlement_fee_source', 'escrow_production_constructor_source', 'escrow_production_start_source'} else STANDARD_AXIOMS)
    for root in ROOTS['Inv48NormalEvidence']
}

ROOTS['Inv48NormalJoin'] = {
    'quote_join_normal', 'quote_then_escrow_normal', 'request_quote_escrow_normal',
}
EXACT_AXIOMS['Inv48NormalJoin'] = {
    root: STANDARD_AXIOMS for root in ROOTS['Inv48NormalJoin']
}

ROOTS['Inv48NormalCapture'] = {
    'never_returns', 'finish_refines_normal', 'captured_normal', 'public_request_normal',
    'captured_request_entry', 'quote_invocation_normal',
}
EXACT_AXIOMS['Inv48NormalCapture'] = {
    root: STANDARD_AXIOMS for root in ROOTS['Inv48NormalCapture']
}

ROOTS['Inv48PrivateJoin'] = {
    'quote_join',
    'quote_then_escrow',
}
EXACT_AXIOMS['Inv48PrivateJoin'] = {
    'quote_join': STANDARD_AXIOMS,
    'quote_then_escrow': STANDARD_AXIOMS,
}

ROOTS['Inv48PrivatePrefix'] = {
    'entry_prefix',
    'eth_guard',
    'gas_cleanup',
    'guards_inputs',
    'hoist_allocation',
    'valueFrozen',
}
EXACT_AXIOMS['Inv48PrivatePrefix'] = {
    'entry_prefix': STANDARD_AXIOMS,
    'eth_guard': STANDARD_AXIOMS,
    'gas_cleanup': STANDARD_AXIOMS,
    'guards_inputs': STANDARD_AXIOMS,
    'hoist_allocation': STANDARD_AXIOMS,
    'valueFrozen': STANDARD_AXIOMS,
}

ROOTS['Inv48PrivateQuote'] = {
    'assign_reference_head',
    'callRuntimeLocals',
    'callRuntimeRead',
    'quoteAllocation',
    'quote_finish_locals',
    'quote_invocation',
}
EXACT_AXIOMS['Inv48PrivateQuote'] = {
    'assign_reference_head': STANDARD_AXIOMS,
    'callRuntimeLocals': STANDARD_AXIOMS,
    'callRuntimeRead': STANDARD_AXIOMS,
    'quoteAllocation': STANDARD_AXIOMS,
    'quote_finish_locals': STANDARD_AXIOMS,
    'quote_invocation': STANDARD_AXIOMS,
}

ROOTS['Inv48PrivateReporting'] = {
    'controllerDataFrozen',
    'reportingDataFrozen',
    'reportingFrame',
}
EXACT_AXIOMS['Inv48PrivateReporting'] = {
    'controllerDataFrozen': STANDARD_AXIOMS,
    'reportingDataFrozen': STANDARD_AXIOMS,
    'reportingFrame': STANDARD_AXIOMS,
}

ROOTS['Inv48PrivateRoute'] = {
    'request_original_quote',
    'request_quote_checkpoint',
}
EXACT_AXIOMS['Inv48PrivateRoute'] = {
    'request_original_quote': STANDARD_AXIOMS,
    'request_quote_checkpoint': STANDARD_AXIOMS,
}

ROOTS['Inv48PrivateSyntax'] = {
    'prefix_source',
}
EXACT_AXIOMS['Inv48PrivateSyntax'] = {
    'prefix_source': {'propext'},
}

def audit_quote_terminal_sites(output):
    for marker in ['"CURRENT_QUOTE_FEE_TAIL_PASS"', '"CURRENT_ESCROW_STAGES_PASS"',
                   '"CURRENT_QUOTE_HALT_MAX_PASS"', '"CURRENT_ESCROW_EFFECT_SITES_PASS"', '"CURRENT_PRIORITY_FEE_BODY_PASS"', '"CURRENT_SETTLEMENT_FEE_BODY_PASS"',
                   '"CURRENT_ESCROW_PRODUCTION_CONSTRUCTOR_PASS"', '"CURRENT_ESCROW_PRODUCTION_START_PASS"', '"CURRENT_ESCROW_PRODUCTION_IMMUTABLE_LAYOUT_PASS"', '"CURRENT_ESCROW_PRODUCTION_REPORT_LAYOUT_PASS"']:
        if output.splitlines().count(marker) != 1:
            raise ValueError('Missing or duplicate terminal quote/escrow authentication')
    if any('FAIL' in line for line in output.splitlines()):
        raise ValueError('Terminal quote/escrow authentication failed')


def audit_quote_allocation_site(output):
    if output.splitlines().count('"CURRENT_QUOTE_ALLOCATION_PASS"') != 1:
        raise ValueError('Missing or duplicate quote allocation authentication')
    if any('FAIL' in line for line in output.splitlines()):
        raise ValueError('Quote allocation authentication failed')


def audit_normal_capture_site(output):
    if output.splitlines().count('"CURRENT_PRIVATE_NORMAL_CAPTURE_PASS"') != 1:
        raise ValueError('Missing or duplicate private normal capture authentication')
    if any('FAIL' in line for line in output.splitlines()):
        raise ValueError('Private normal capture authentication failed')


def audit_private_flow_site(output):
    if output.splitlines().count('"CURRENT_PRIVATE_PREFIX_FLOW_PASS"') != 1:
        raise ValueError('Missing or duplicate private prefix/flow authentication')
    if any('FAIL' in line for line in output.splitlines()):
        raise ValueError('Private prefix/flow authentication failed')

def audit_operations_prefix_site(output):
    if output.splitlines().count('"CURRENT_OPERATIONS_PREFIX_PASS"') != 1:
        raise ValueError('Missing or duplicate operations prefix authentication')
    if any('FAIL' in line for line in output.splitlines()):
        raise ValueError('Operations prefix authentication failed')

def audit_operations_callback_site(output):
    if output.splitlines().count('"CURRENT_OPERATIONS_CALLBACK_PASS"') != 1:
        raise ValueError('Missing or duplicate operations callback authentication')
    if any('FAIL' in line for line in output.splitlines()):
        raise ValueError('Operations callback authentication failed')

def audit_request_transport_site(output):
    if output.splitlines().count('"CURRENT_REQUEST_TRANSPORT_PASS"') != 1:
        raise ValueError('Missing or duplicate request transport authentication')
    if any('FAIL' in line for line in output.splitlines()):
        raise ValueError('Request transport authentication failed')

def audit_funding_fields_site(output):
    if output.splitlines().count('"CURRENT_REQUEST_FUNDING_FIELDS_PASS"') != 1:
        raise ValueError('Missing or duplicate numeric funding field authentication')
    if any('FAIL' in line for line in output.splitlines()):
        raise ValueError('Numeric funding field authentication failed')


def audit_numeric_quote_site(output):
    if output.splitlines().count('"CURRENT_REQUEST_NUMERIC_QUOTE_PASS"') != 1:
        raise ValueError('Missing or duplicate numeric quote declaration authentication')
    if any('FAIL' in line for line in output.splitlines()):
        raise ValueError('Numeric quote declaration authentication failed')


def audit_liquidation_site(output):
    if output.splitlines().count('"CURRENT_LIQUIDATION_BODY_PASS"') != 1:
        raise ValueError('Missing or duplicate current liquidation body authentication')
    if any('FAIL' in line for line in output.splitlines()):
        raise ValueError('Current liquidation body authentication failed')

def audit_public_minimum_site(output):
    if output.splitlines().count('"CURRENT_PUBLIC_MINIMUM_ENTRY_PASS"') != 1:
        raise ValueError('Missing or duplicate public minimum selector/entry check')


def audit_public_concrete_examples(output):
    for marker in ('CURRENT_PUBLIC_CONCRETE_SUCCESS_PASS', 'CURRENT_PUBLIC_CONCRETE_OVERFLOW_PASS'):
        if output.splitlines().count(marker) != 1:
            raise ValueError('Missing or duplicate concrete public minimum execution')
    if any('FAIL' in line for line in output.splitlines()):
        raise ValueError('Concrete public minimum execution failed')


def audit_initial_rep_prefix_site(output):
    if output.splitlines().count('"CURRENT_INITIAL_REP_PREFIX_PASS"') != 1:
        raise ValueError('Missing or duplicate initial REP prefix authentication')
    if any('FAIL' in line for line in output.splitlines()):
        raise ValueError('Initial REP prefix authentication failed')

ROOTS['Inv48PublicRejection'] = {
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
EXACT_AXIOMS['Inv48PublicRejection'] = {
    name: frozenset({'propext'}) if name == 'escrow_prefix_source' else STANDARD_AXIOMS
    for name in ROOTS['Inv48PublicRejection']
}
EXACT_AXIOMS['Inv48PublicRejection']['overflow_numeric_domain_nonempty'] = frozenset({'propext'})

ROOTS['Inv48CreateFrame'] = {'frozenHead', 'encode', 'create'}
EXACT_AXIOMS['Inv48CreateFrame'] = {name: STANDARD_AXIOMS for name in ROOTS['Inv48CreateFrame']}

ROOTS['Inv48Checkpoint'] = {
    'observe', 'echo', 'afterCode', 'collateral', 'repSeed',
    'finalCode', 'middleCode', 'pair', 'rollback',
}
EXACT_AXIOMS['Inv48Checkpoint'] = {name: STANDARD_AXIOMS for name in ROOTS['Inv48Checkpoint']}

ROOTS['Inv48Success'] = {
    'rounded', 'maximum', 'suffix', 'appendRun', 'pop', 'publicEight',
    'recorded', 'zeroImmutable', 'publicTraces',
}
EXACT_AXIOMS['Inv48Success'] = {name: STANDARD_AXIOMS for name in ROOTS['Inv48Success']}

ROOTS['Inv48EscrowBindings'] = {'scalar_entry', 'arguments', 'creation'}
EXACT_AXIOMS['Inv48EscrowBindings'] = {
    name: STANDARD_AXIOMS for name in ROOTS['Inv48EscrowBindings']
}

ROOTS['Inv48Catalogue'] = {
    'least_minimum', 'supplied_rep', 'minimum_execution',
    'initial_rep_execution', 'zero_guard_reverts', 'rep_bound_reverts',
}
EXACT_AXIOMS['Inv48Catalogue'] = {
    name: STANDARD_AXIOMS for name in ROOTS['Inv48Catalogue']
}

ROOTS['Inv48TokenCustody'] = {
    'read_store', 'transfer_effects', 'maximum_unspent',
    'approval_effects', 'assignment_write', 'adopted_token_word', 'adoption_preserves_immutables',
}
EXACT_AXIOMS['Inv48TokenCustody'] = {
    name: ({'propext'} if name == 'maximum_unspent' else STANDARD_AXIOMS)
    for name in ROOTS['Inv48TokenCustody']
}


def audit(module, output):
    namespace = {
        'Inv48EscrowBindings': 'Inv48.EscrowBindings',
        'Inv48Checkpoint': 'Inv48.Checkpoint',
        'Inv48CreateFrame': 'Inv48.CreateFrame',
        'Inv48Success': 'Inv48.Success',
        'Inv48Catalogue': 'Inv48.Catalogue',
        'Inv48PublicRejection': 'Inv48.PublicRejection',
        'Inv48TokenCustody': 'Inv48.TokenCustody',
        'Inv48NormalCapture': 'Inv48.NormalCapture',
        'Inv48NormalJoin': 'Inv48.NormalCapture',
        'Inv48NormalEvidence': 'Inv48.NormalCapture',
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

        'Inv48OperationsEntry': 'Inv48.OperationsPrefix',
        'Inv48OperationsLoop': 'Inv48.OperationsPrefix',
        'Inv48OperationsPrefix': 'Inv48.OperationsPrefix',
        'Inv48OperationsRoute': 'Inv48.OperationsPrefix',
        'Inv48OperationsSyntax': 'Inv48.OperationsPrefix',
        'Inv48OperationsWrites': 'Inv48.OperationsPrefix',

        'Inv48LiquidationPrelude': 'Inv48.CurrentLiquidation',
        'Inv48LiquidationWrapper': 'Inv48.CurrentLiquidation',
        'Inv48MinimumJoined': 'Inv48.MinimumJoined',
        'Inv48RequestNumeric': 'Inv48.RequestNumeric',
        'Inv48RequestFields': 'Inv48.RequestFields',
        'Inv48RequestTransport': 'Inv48.RequestTransport',
        'Inv48ReportMinimum': 'Inv48.CurrentReportMinimum',
        'Inv48ScalarTransport': 'Inv48.ScalarTransport',
        'Inv48CollateralObserved': 'Inv48.CollateralObserved',
        'Inv48RequestArguments': 'Inv48.RequestArguments',
        'Inv48MinimumDerived': 'Inv48.MinimumDerived',

        'Inv48RepMinimum': 'Inv48.CurrentRepMinimum',
        'Inv48CollateralMinimum': 'Inv48.CurrentCollateralMinimum',
        'Inv48MinimumScalars': 'Inv48.MinimumScalars',
        'Inv48AggregateBody': 'Inv48.CurrentAggregateBody',
        'Inv48OracleInputs': 'Inv48.CurrentOracleInputs',
        'Inv48QuoteFrontier': 'Inv48.QuoteFrontier',
        'Inv48QuoteSuffix': 'Inv48.MainExecution',
        'Inv48MinimumExecution': 'Inv48.MainExecution',
        'Inv48MinimumMax': 'Inv48.MinimumMax',
        'Inv48RequestExecution': 'Inv48.RequestExecution',
        'Inv48CloneCall': 'Inv48.CurrentClone',
        'Inv48CloneExecution': 'Inv48.CurrentClone',
        'Inv48CloneLoop': 'Inv48.CurrentClone',
        'Inv48CloneExpressions': 'Inv48.CurrentClone',
        'Inv48CloneMemory': 'Inv48.CurrentClone',
        'Inv48CloneBytes': 'Inv48.CurrentClone',
        'Inv48CloneFrames': 'Inv48.CurrentCloneFrames',
        'Inv48CloneSites': 'Inv48.CurrentCloneSites',
        'Inv48CloneGetters': 'Inv48.CurrentGetters',
        'Inv48CloneBound': 'Inv48.CurrentBound',
        'Inv48AggregateExecution': 'Inv48.CurrentAggregate',
        'Inv48CeilDivMemory': 'Inv48.CurrentCeilDiv',
        'Inv48KernelBitVec': 'Inv48.KernelBitVec',
        'Inv48RoundedCallAudit': 'RoundedMulDiv',
        'Inv48SuccessfulFuel': 'Inv48.MainFuel',
    }.get(module, 'Inv48.MainExecution' if module in {
        'Inv48CheckedArithmetic', 'Inv48OrderedExecution', 'Inv48QuoteExecution',
        'Inv48PinnedExecution', 'Inv48CeilingExecution',
        'Inv48ProductionCorrespondence', 'Inv48OperandExecution', 'Inv48SuccessfulRounded', 'Inv48PipelineExecution', 'Inv48ReadbackExecution', 'Inv48HoistExecution', 'Inv48MemoryExecution',
    } else 'Inv48.MainSourceBoundary')
    rows = re.findall(r"'" + re.escape(namespace) + r"\.(\w+)' depends on axioms: \[([^\[\]]*)\]", output)
    if module == 'Inv48EscrowBindings' and (
            output.splitlines().count('"CURRENT_ESCROW_RETURNS_PASS"') != 1 or 'FAIL' in output):
        raise ValueError('Escrow parameter or return signature mismatch')
    expected = ROOTS[module]
    if len(rows) != len(expected) or {name for name, _ in rows} != expected:
        raise ValueError(f'{module}: missing, duplicate or unexpected axiom reports')
    for name, axioms in rows:
        allowed = {'propext'}
        if (module in {'Inv48OrderedExecution', 'Inv48QuoteExecution', 'Inv48PinnedExecution', 'Inv48KernelBitVec',
                       'Inv48CeilingExecution', 'Inv48RoundedCallAudit'}
                and name != 'production_rounding_enum') or name in {'funding_from_checkpoints', 'require_normal', 'bound_normal'}:
            allowed |= {'Classical.choice', 'Quot.sound'}
        allowed = EXACT_AXIOMS.get(module, {}).get(name, allowed)
        if set(axioms.replace(',', ' ').split()) != allowed:
            raise ValueError(f'{module}.{name}: unexpected axioms: {axioms}')


def audit_execution_sites(output):
    for marker in ['CURRENT_QUOTE_SITES_PASS', 'PINNED_REP_PIPELINE_PASS', 'CURRENT_MATH_SITES_PASS', 'HOISTED_REP_PIPELINE_PASS', 'CURRENT_CEILDIV_BODY_PASS', 'CURRENT_AGGREGATE_ORACLE_SITE_PASS', 'CURRENT_CLONE_GETTERS_PASS', 'CURRENT_REP_TAIL_PASS', 'CURRENT_REP_PREFIX_PASS', 'CURRENT_MINIMUM_BODY_PASS', 'CURRENT_MINIMUM_MAX_PASS', 'CURRENT_REQUEST_CALLS_PASS', 'CURRENT_REP_MINIMUM_BODY_PASS', 'CURRENT_COLLATERAL_MINIMUM_BODY_PASS']:
        if output.splitlines().count(f'"{marker}"') != 1:
            raise ValueError('Current quote checkpoint authentication failed')
    if any(line.startswith('"FAIL ') for line in output.splitlines()):
        raise ValueError('Current quote checkpoint authentication failed')


def audit_derived_sites(output):
    for marker in ['CURRENT_REPORT_MINIMUM_BODY_PASS', 'CURRENT_REQUEST_ARGUMENTS_PASS']:
        if output.splitlines().count(f'"{marker}"') != 1:
            raise ValueError(f'Missing or duplicate derived execution site: {marker}')
    if any('FAIL' in line for line in output.splitlines()):
        raise ValueError('Derived execution site reported failure')


def replay(model, core, lean):
    if hashlib.sha256(model.read_bytes()).hexdigest() != MODEL_SHA256:
        raise ValueError('Current generated model hash mismatch')
    revision = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=core, text=True).strip()
    if revision != CORE_REVISION:
        raise ValueError('SolidCore revision mismatch')
    subprocess.run(['git', 'diff', '--exit-code', 'HEAD'], cwd=core, check=True, stdout=subprocess.DEVNULL)
    version = subprocess.check_output([lean, '--version'], text=True)
    if not version.startswith('Lean (version 4.36.0,'):
        raise ValueError('Lean 4.36.0 required')
    libraries = subprocess.check_output(['lake', 'env', 'printenv', 'LEAN_PATH'], cwd=core, text=True).strip()
    here = Path(__file__).resolve().parent
    math_model = model.parents[3] / 'contracts/trading/test/TwoWayConstantProductMathHarness.sol/TwoWayConstantProductMathHarness.lean'
    if hashlib.sha256(math_model.read_bytes()).hexdigest() != '8a2a2cb6c5aa1cad7b3a2eb24e38cd7ce6466fc103af4e2a93fedba55b3d5eeb':
        raise ValueError('Historical Math fixture hash mismatch')
    sources = {
        'Inv48Generated': model,
        **math_sources(math_model, here),
        'Inv48Minimum': here.parent / 'Inv48Minimum.lean',
    }
    for name in ['Inv48MainSourceBoundary', 'Inv48MainRouteBoundary', 'Inv48CheckedArithmetic',
                 'Inv48OrderedExecution', 'Inv48QuoteExecution', 'Inv48PinnedExecution',
                 'Inv48CeilingExecution', 'Inv48RoundedCallAudit',
                 'Inv48ProductionCorrespondence', 'Inv48OperandExecution',
                 'Inv48SuccessfulFuel', 'Inv48SuccessfulRounded', 'Inv48PipelineExecution', 'Inv48ReadbackExecution', 'Inv48HoistExecution', 'Inv48MemoryExecution', 'Inv48CeilDivMemory', 'Inv48AggregateExecution',
                 'Inv48CloneBytes', 'Inv48CloneMemory', 'Inv48CloneExpressions', 'Inv48CloneLoop',
                 'Inv48CloneExecution', 'Inv48CloneCall', 'Inv48CloneBound', 'Inv48CloneGetters',
                 'Inv48CloneFrames', 'Inv48AggregateBody', 'Inv48OracleInputs', 'Inv48QuoteFrontier', 'Inv48QuoteSuffix', 'Inv48MinimumExecution', 'Inv48MinimumMax', 'Inv48RequestExecution', 'Inv48CloneSites', 'Inv48RepMinimum', 'Inv48CollateralMinimum', 'Inv48MinimumScalars', 'Inv48ReportMinimum', 'Inv48ScalarTransport', 'Inv48CollateralObserved', 'Inv48RequestArguments', 'Inv48MinimumDerived', 'Inv48LiquidationPrelude', 'Inv48LiquidationWrapper', 'Inv48MinimumJoined', 'Inv48RequestNumeric', 'Inv48RequestFields', 'Inv48RequestTransport', 'Inv48OperationsPrefix', 'Inv48OperationsSyntax', 'Inv48OperationsWrites', 'Inv48OperationsLoop', 'Inv48OperationsEntry', 'Inv48OperationsRoute', 'Inv48PrivateFrame', 'Inv48PrivateSyntax', 'Inv48PrivateExternal', 'Inv48PrivateReporting', 'Inv48PrivateBounty', 'Inv48PrivatePrefix', 'Inv48PrivateRoute', 'Inv48PrivateQuote', 'Inv48PrivateContinuation', 'Inv48PrivateJoin', 'Inv48PrivateFlow', 'Inv48NormalCapture', 'Inv48NormalJoin', 'Inv48NormalEvidence', 'Inv48TokenCustody', 'Inv48Catalogue', 'Inv48CreateFrame', 'Inv48PublicRejection', 'Inv48Checkpoint', 'Inv48Success', 'Inv48EscrowBindings', 'Inv48RequestSites']:
        sources[name] = here / f'{name}.lean'
    with tempfile.TemporaryDirectory(prefix='inv48-main-') as directory:
        work = Path(directory)
        env = {**os.environ, 'LEAN_PATH': directory + os.pathsep + libraries}
        site_output = ''
        for name, source in sources.items():
            target = work / f'{name}.lean'
            target.write_bytes(source.read_bytes())
            result = subprocess.run(
                [lean, '--root=' + directory, '-s', '131072', '-DwarningAsError=true',
                 '-o', str(work / f'{name}.olean'), str(target)],
                cwd=core, env=env, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            )
            print(result.stdout, end='', flush=True)
            result.check_returncode()
            if name in {'Inv48Generated', 'Inv32Generated'} and result.stdout.strip() != '"PASS"':
                raise ValueError('Checked model translation did not report PASS')
            if name in {'Inv48QuoteExecution', 'Inv48PinnedExecution', 'Inv48CeilingExecution', 'Inv48HoistExecution', 'Inv48CeilDivMemory', 'Inv48AggregateExecution', 'Inv48CloneSites', 'Inv48QuoteSuffix', 'Inv48MinimumExecution', 'Inv48MinimumMax', 'Inv48RequestExecution', 'Inv48RepMinimum', 'Inv48CollateralMinimum', 'Inv48ReportMinimum', 'Inv48RequestArguments'}:
                site_output += result.stdout
            if name == 'Inv48NormalEvidence':
                audit_quote_allocation_site(result.stdout)
                audit_quote_terminal_sites(result.stdout)
            if name == 'Inv48RequestSites':
                audit_normal_capture_site(result.stdout)
                audit_private_flow_site(result.stdout)
                audit_operations_prefix_site(result.stdout)
                audit_operations_callback_site(result.stdout)
                audit_request_transport_site(result.stdout)
                audit_numeric_quote_site(result.stdout)
                audit_funding_fields_site(result.stdout)
            if name == 'Inv48PublicRejection':
                audit_public_minimum_site(result.stdout)
                audit_public_concrete_examples(result.stdout)
                audit_initial_rep_prefix_site(result.stdout)
            if name == 'Inv48LiquidationPrelude':
                audit_liquidation_site(result.stdout)
            if name in ROOTS:
                audit(name, result.stdout)
        audit_execution_sites(site_output)
        audit_derived_sites(site_output)
    print('PASS: retained source/route and funding roots; kernel Math ceiling semantics; checked-to-raw correspondence; actual declaration-to-call operands; whole-call-derived rounded fit, numeric writeback and ordered checked-add return witness; current three-word clone allocation/decoder and getters; whole aggregate body with derived target/calldata and caller write; observed rounded REP write, all eleven actual suffix frame certificates with checkpoint-local aggregate conditions, and pre-write rounded-hoist memory preservation')
    print('PASS: original private request scalars through actual reporting-window and bounty callees, ETH guard and quote allocation; same-invocation named quote capture/copy/alias to numeric escrow arguments')
    print('OPEN: actual quote-result funding cell and width witnesses, public successful-callee normalization, production environment/calldata and token/escrow ledger correspondence')
    print('OPEN: kernel production-table/site and rejection-helper authentication; canonical pre-write recovery through minimum execution and operand/minimum read refinement; explicit checkpoint-local external responder/decode/world conditions; public/helper execution extraction')
    print('PASS: exact registered minimum nested body and terminal prefix; positive proposed price and liquidation output from its two actual guards; actual minimum Ceil and Math.max hoists with numeric writeback, memory and allocation frontiers; exact current Math.max body through generalized kernel ternary execution')
    print('PASS: actual public-route private-request callee bodies and actual private-request quote/escrow callee bodies, with separate argument/body transcripts and caller restoration')
    print('PASS: whole authenticated REP-minimum body returns ceilDiv of its separately decoded oracleRepExposure; collateral-minimum body returns observed minimumReportCollateral plus ceilDiv of observed aggregateExposure on successful checked addition; scalar ABI encodings and REP caller return coercion')
    print('OPEN: connect observed token-minimum helper outputs across the whole minimum prefix; collateral/REP exposure and immutable-read refinement at distinct actual external worlds; complete minimum frame and public request/escrow refinement')
    print('PASS: both scalar call checkpoints from the actual ordered minimum prefix; response-derived observed REP return and writeback, separately observed aggregate result; collateral preservation through the rounded hoist and ordered arithmetic suffix through actual raw return and ABI encoding')
    print('OPEN: minimumReportCollateral external-read derivation; joining both helper-derived values and guarded price at arithmetic suffix entry; allocation-safe whole minimum/liquidation frame and public request/quote/escrow argument refinement')

    print('PASS: actual minimumReportCollateral clone getter and staticcall; both collateral nested responses at their actual worlds; derived helper scalar copies, price preservation and allocation prefix through arithmetic and terminal return; exact public/quote/escrow argument vectors and pure word readback')
    print('PASS: actual liquidation wrapper declarations recover original price and immutable uncertainty; observed call/body/finish derives uncertainty guard and quotient; actual scalar copy and scope exit preserve original price, quote binding, complete memory and both allocation counters')
    print('PASS: actual liquidation prelude joins the original proposed price and both nonzero guards to the helper-derived arithmetic return; both enclosing minimum scopes and actual minimum caller writeback retain the allocated memory prefix and caller quote binding')
    print('PASS: exact public, private quote and escrow declaration blocks derive numeric argument values from their source scalar locals, callback gas and actual allocated quote fields, with the original context sponsor and actual callee entry/body')
    print('OPEN: original-input refinement of the actual quote-result funding cell and widths; production-table/rejection authentication, compatible response existence and environmental decode/world conditions remain explicit; complete catalogue closure is not claimed')

    print('PASS: complete authenticated plain public route preserves original source funding scalars through cleanup, scopes and actual constant callback getter/capture/copy; the same private request body receives these exact parameters and callback gas 4000000')
    print('PASS: actual operations callback guard derives the 10000000 bound and uint32 fit; private numeric quote entry preserves source parameter bindings; quote return coercion, saved caller restoration, hoist reference copy, scope exit and alias declarations retain one exact allocated quote cell through numeric escrow arguments')
    print('PASS: authenticated operations public body preserves entry funding scalars and decoded tuple batch through cleanup, deadline/price/length checks, arbitrary successful validation iterations, index updates and both scope exits; original batch budget feeds the checked callback sum and same private request parameters')
    print('PASS: authenticated return-free request and quote bodies refine successful captures to actual normal callee results, preserving original argument reads, numeric request entry, transcript partitions and successful finish evidence')
    print('OPEN: production calldata batch decoding into the entry tuple; actual quote-result funding cell and width witnesses; production-table/rejection authentication, compatible external response/decode/world witnesses and canonical token/escrow execution correspondence remain explicit; full INV-48 correspondence and catalogue closure are not claimed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--model', type=Path, required=True)
    parser.add_argument('--solidcore', type=Path, required=True)
    args = parser.parse_args()
    replay(args.model.resolve(), args.solidcore.resolve(), os.environ.get('LEAN', 'lean'))
