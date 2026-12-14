// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

/// @dev One immutable shortcut per continuation. A child resumes at least one
/// pool second after its parent, so uint48 pool time also bounds chain depth.
struct CarryLink {
	address jump;
	uint48 depth;
	uint48 span;
}

interface IGameLineage {
	function carryLink() external view returns (CarryLink memory);
	function sourceGame() external view returns (address);
}

/// @dev A skew-binary list of source games. Adjacent runs of equal length
/// merge with the new edge into a run of length 2 * span + 1. Only the two
/// newest runs can have equal length. Construction reads at most two links.
library EscalationGameLineage {
	function extend(address source) internal view returns (CarryLink memory) {
		CarryLink memory first = IGameLineage(source).carryLink();
		if (first.span != 0) {
			CarryLink memory second = IGameLineage(first.jump).carryLink();
			if (first.span == second.span) return CarryLink(second.jump, first.depth + 1, 2 * first.span + 1);
		}
		return CarryLink(source, first.depth + 1, 1);
	}

	/// @dev Skip whole runs until the target is inside one. Taking a single
	/// source edge then exposes its two half-runs. Only trusted source edges
	/// supply addresses. The candidate's depth is just a search hint, and a
	/// sibling or unrelated game at the right depth still fails the address check.
	function contains(CarryLink storage self, address source, address candidate) internal view returns (bool) {
		if (candidate == address(0) || source == address(0)) return false;
		if (source == candidate) return true;
		CarryLink memory link = self;
		if (link.jump == candidate) return true;
		if (link.depth <= 1 || candidate.code.length == 0) return false;
		uint48 target;
		try IGameLineage(candidate).carryLink() returns (CarryLink memory hint) {
			target = hint.depth;
		} catch {
			return false;
		}
		if (target >= link.depth) return false;
		address game = address(this);
		while (link.depth > target) {
			if (link.depth - target >= link.span) game = link.jump;
			else game = IGameLineage(game).sourceGame();
			if (game == candidate) return true;
			link = IGameLineage(game).carryLink();
		}
		return false;
	}
}
