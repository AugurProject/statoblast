import { test, expect } from 'bun:test'
import { solidityStyleIssues } from './lint-solidity.mts'

test('reports production style violations at their source lines', () => {
	expect(
		solidityStyleIssues(`import './Other.sol';
contract Example {
 error Bad();
 function mutate(uint amount) internal {
 if (amount > 0) _update(true);
 else return;
 }
}`),
	).toEqual([
		'1: Import named symbols explicitly',
		'3: Use understandable revert strings instead of custom errors',
		'4: Prefix internal and private contract functions with _',
		'4: Specify the integer width',
		'5: Use braces for nested control flow and if/else branches',
		'6: Use braces for the else branch',
		'5: Use named arguments or a descriptive constant for a boolean mode',
	])
})

test('permits guard clauses, named modes, library operations and braced branches', () => {
	expect(
		solidityStyleIssues(`import { Other } from './Other.sol';
library Math { function double(uint256 x) internal pure returns (uint256) { return x * 2; } }
contract Example {
 function _apply(uint256 x) private {
 if(x == 0) return;
 if(x == 1) revert('Invalid amount');
 if(x == 2) { _update({enabled: true}); } else if (x == 3) { return; } else { _update(DEFAULT_MODE); }
 }
}`),
	).toEqual([])
})

test('requires a pinned pragma and uppercase internal constants while preserving public getters', () => {
	expect(
		solidityStyleIssues(`pragma solidity ^0.8.39;
contract Example {
	uint256 private constant feeBps = 10;
	uint256 public constant feeRate = 10;
}`),
	).toEqual(['1: Pin the exact Solidity version', '3: Use UPPER_SNAKE_CASE for internal constants'])
})

test('keeps standalone statements compact and protects nested control flow', () => {
	expect(
		solidityStyleIssues(`contract Example {
 function _run(uint256 term) private {
  while (true) {
   if (term == 0) break;
   if (term == 1) continue;
   if (term > 2) term -= 1;
   if (term > 3) _update(term);
   if (term == 4) emit Updated(term);
  }
  if (term == 5) { /* Explain why this step is separate. */ _update(term); }
  if (term == 6) { _update(term); return; }
  if (term > 0) { require(valid(term), 'Invalid term'); }
 }
}`),
	).toEqual([])
	expect(solidityStyleIssues('contract C { function f() external { while (true) { if (term == 0) { break; } } } }')).toEqual(['1: Inline the early exit after the if condition'])
	expect(solidityStyleIssues('contract C { function f() external { if (a) if (b) return; } }')).toEqual(['1: Use braces for nested control flow and if/else branches'])
})
