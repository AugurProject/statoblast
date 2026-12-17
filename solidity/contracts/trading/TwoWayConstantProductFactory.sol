// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { IQuestionLedger, ISecurityPoolFactory } from '../statoblast/interfaces/IQuestionLedger.sol';
import { IShareToken } from '../statoblast/interfaces/IShareToken.sol';
import { TwoWayConstantProductPair } from './TwoWayConstantProductPair.sol';
import { PredeploymentShareSink } from './PredeploymentShareSink.sol';
import { ITwoWayConstantProductPair } from './interfaces/ITwoWayConstantProductPair.sol';
import { TwoWayConstantProductMath } from './TwoWayConstantProductMath.sol';

/// @notice Creates at most one pair per registered question ledger, using the factory-wide fee in basis points.
contract TwoWayConstantProductFactory {
	ISecurityPoolFactory public immutable securityPoolFactory;
	uint256 public immutable feeBps;
	address public immutable predeploymentShareSink;
	mapping(IQuestionLedger => ITwoWayConstantProductPair) public getPair;
	mapping(address => bool) public isPair;

	event PairCreated(IQuestionLedger indexed questionLedger, IShareToken indexed shareToken, uint248 indexed universeId, ITwoWayConstantProductPair pair, uint256 feeBps);

	constructor(ISecurityPoolFactory _securityPoolFactory, uint256 _feeBps) {
		require(address(_securityPoolFactory) != address(0), 'Security pool factory is zero');
		require(_feeBps < TwoWayConstantProductMath.BPS_DENOMINATOR, 'Invalid fee');
		securityPoolFactory = _securityPoolFactory;
		feeBps = _feeBps;
		predeploymentShareSink = address(new PredeploymentShareSink());
	}

	function createPair(IQuestionLedger questionLedger) external returns (ITwoWayConstantProductPair pair) {
		(IShareToken shareToken, uint248 universeId) = _validateCanonicalQuestionLedger(questionLedger);
		pair = getPair[questionLedger];
		if (address(pair) != address(0)) return pair;
		bytes32 salt = keccak256(abi.encode(questionLedger));
		pair = ITwoWayConstantProductPair(address(new TwoWayConstantProductPair{ salt: salt }(questionLedger, feeBps, predeploymentShareSink)));
		getPair[questionLedger] = pair;
		isPair[address(pair)] = true;
		emit PairCreated(questionLedger, shareToken, universeId, pair, feeBps);
	}

	/// @dev Returns the canonical ledger's immutable share token and universe. The security pool factory
	/// registers a ledger and makes it its share token's canonical ledger in the same call.
	function _validateCanonicalQuestionLedger(IQuestionLedger questionLedger) private view returns (IShareToken shareToken, uint248 universeId) {
		require(securityPoolFactory.securityPoolOf(questionLedger) != address(0), 'Noncanonical question ledger');
		universeId = questionLedger.universeId();
		shareToken = questionLedger.shareToken();
	}
}
