// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolUtils } from '../SecurityPoolUtils.sol';
import { Collateral } from '../../../Collateral.sol';
import { ISecurityPool } from '../../interfaces/ISecurityPool.sol';
import { ICapitalFeeStreams } from '../../interfaces/ICapitalAccounting.sol';
import { SecurityPoolCommitmentIndex } from '../commitments/SecurityPoolCommitmentIndex.sol';
import { ISecurityPoolRepairAuctionCapital } from '../../interfaces/ISecurityPoolRepairAuctionCapital.sol';
import { SecurityPoolCapitalBindings } from '../../libraries/bindings/SecurityPoolCapitalBindings.sol';
import { SecurityPoolBoundClones } from '../../libraries/SecurityPoolBoundClones.sol';
import { IERC20 } from '../../../IERC20.sol';
import { Zoltar } from '../../../Zoltar.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';

/// @dev Exact shared storage for the custody ledger and its delegates.
/// Under delegatecall the delegates read their bindings from the clone's code; only the
/// ledger holds assets or authorizes calls. Keep all mutable ledger state here.
abstract contract SecurityPoolCapitalState {
	struct TakeoverBounds {
		uint256 maximumOwnerPrincipal;
		uint256 maximumOwnerCommitment;
		uint256 expectedTargetHealthFactorBps;
		uint256 expectedAcceptedPriceEpoch;
		uint96 expectedSourceBatch;
	}

	// The three amounts and exposure bounds have the same static ABI layout
	// after either a uint96 position ID or a full-width auction bid ID.
	struct TakeoverRequest {
		uint256 commitment;
		uint256 minimumReward;
		uint256 maximumOwnAttoRep;
		TakeoverBounds bounds;
	}

	// The ledger and its underwriter operations delegate share these events: the delegate
	// emits them in the ledger's context, and the ledger's ABI carries them.
	event HealthTargetSet(address indexed owner, uint256 targetHealthFactorBps);
	event PrincipalWithdrawn(address indexed owner, address indexed recipient, uint256 amountAttoRep);
	event EarningsClaimed(address indexed owner, uint256 amountRawCollateral);
	event CommitmentAuthorized(address indexed owner, uint96 indexed positionId, uint256 rep, uint256 commitment, uint256 targetHealthFactorBps);
	/// @dev Claiming a winning auction bid pledged the owner's free REP. Anyone can claim, so the owner may not have called.
	event FreePrincipalPledged(address indexed owner, uint96 indexed positionId, uint256 amountAttoRep, uint256 rep, uint256 commitment);
	event CapitalPriceAccepted(uint256 price, uint48 validUntil);
	event UnbackedCommitmentRemoved(uint96 indexed positionId, uint256 removedCommitment);
	event CommitmentTakenOver(uint96 indexed sourceId, uint96 indexed receiverId, uint256 commitment, uint256 takeoverRewardAttoRep);
	/// @dev Not emitted when the reporter is the receiver: takeoverRewardAttoRep then includes the fee.
	event ReporterFeePaid(uint96 indexed sourceId, address indexed reporter, uint256 amountAttoRep);
	SecurityPoolCommitmentIndex public commitmentIndex;
	/// @dev Purchase fees and resolution fees vest over their own periods, in two schedules of one module.
	ICapitalFeeStreams public feeStreams;
	uint256 public acceptedPrice;
	uint256 public conservativePrice;
	uint256 public liquidationPrice;
	uint256 public acceptedPriceEpoch;
	uint48 public priceValidUntil;
	uint256 public demandRawCollateral;
	uint256 public pendingBurnCash;
	uint256 public totalFreeAttoRep;
	uint256 public pendingCreditAttoRep;
	bool public frozen;
	bool public importing;
	bool internal entered;
	bool internal checkpointing;

	struct Owner {
		uint256 freeAttoRep;
		uint256 feesRawCollateral;
		uint256 targetHealthFactorBps;
		uint96 positionId;
	}

	/// @dev REP is in attoREP. Both commitment fields use raw collateral units.
	struct ChoicePosition {
		uint256 rep;
		uint256 commitment;
		uint96 batch;
		uint256 targetCommitment;
		uint64 reductionOrder;
	}

	struct FundingPrice {
		uint256 floor;
		uint256 epoch;
	}

	/// @dev `unclaimedRepairAuctionBids` counts the owner's repair auction bids
	/// not yet claimed; an owner cannot export a fork choice while any remain.
	/// It shares `forkChoiceExported`'s slot.
	struct OwnerState {
		Owner account;
		FundingPrice fundingPrice;
		bool forkChoiceExported;
		uint64 unclaimedRepairAuctionBids;
	}

	mapping(address => OwnerState) internal owners;

	function forkChoiceExported(address owner) public view returns (bool) {
		return owners[owner].forkChoiceExported;
	}

	function universeId() public view returns (uint256) {
		return SecurityPoolBoundClones.word(SecurityPoolCapitalBindings.UNIVERSE_ID, SecurityPoolCapitalBindings.WORDS);
	}

	function repToken() public view returns (IERC20) {
		return IERC20(SecurityPoolBoundClones.boundAddress(SecurityPoolCapitalBindings.REP_TOKEN, SecurityPoolCapitalBindings.WORDS));
	}

	/// @notice The security pool that created this ledger and authorizes its accounting.
	function securityPool() public view returns (address) {
		return SecurityPoolBoundClones.boundAddress(SecurityPoolCapitalBindings.SECURITY_POOL, SecurityPoolCapitalBindings.WORDS);
	}

	function zoltar() public view returns (Zoltar) {
		return Zoltar(SecurityPoolBoundClones.boundAddress(SecurityPoolCapitalBindings.ZOLTAR, SecurityPoolCapitalBindings.WORDS));
	}

	function securityMultiplierBps() public view returns (uint256) {
		return SecurityPoolBoundClones.word(SecurityPoolCapitalBindings.SECURITY_MULTIPLIER_BPS, SecurityPoolCapitalBindings.WORDS);
	}

	function minimumCommitmentRawCollateral() public view returns (uint256) {
		return SecurityPoolBoundClones.word(SecurityPoolCapitalBindings.MINIMUM_COMMITMENT_ATTO_ETH, SecurityPoolCapitalBindings.WORDS);
	}

	function collateralCustody() public view returns (address) {
		return SecurityPoolBoundClones.boundAddress(SecurityPoolCapitalBindings.SETTLEMENT, SecurityPoolCapitalBindings.WORDS);
	}

	function forkAuthority() public view returns (address) {
		return SecurityPoolBoundClones.boundAddress(SecurityPoolCapitalBindings.FORK_AUTHORITY, SecurityPoolCapitalBindings.WORDS);
	}

	function _requireOpen() internal view {
		require(!importing && zoltar().getForkTime(universeId()) == 0, 'Capital universe inactive');
	}

	/// @dev Only an accepted positive price sets a nonzero validity end.
	function isPriceValid() public view returns (bool) {
		return block.timestamp < priceValidUntil;
	}

	/// @notice A funded growth proof keeps its collateral floor until a newer
	/// canonical report covers the enlarged security pool. No owner scan is needed.
	function ownerConservativePrice(address owner) public view returns (uint256) {
		return owners[owner].fundingPrice.epoch == acceptedPriceEpoch ? Math.max(conservativePrice, owners[owner].fundingPrice.floor) : conservativePrice;
	}

	struct UnclaimedAuctionPosition {
		ISecurityPoolRepairAuctionCapital adapter;
		uint96 positionId;
		uint256 remainingLots;
		uint256 repPerLot;
		uint256 commitmentPerLot;
		/// @dev Auction position fees claimed from the index but not yet paid to a claimed bid.
		/// After the last claim it holds only rounding dust, which stays in the
		/// ledger owned by no account.
		uint256 unallocatedFeesRawCollateral;
		/// @dev Cumulative fees per lot, scaled by `RepairAuctionFees.SCALE`.
		/// Each bid receives `filledLots * feesPerLot / scale`, floored.
		uint256 feesPerLot;
		/// @dev The scaled division remainder carried into the next accrual.
		uint256 feesPerLotRemainder;
	}

	UnclaimedAuctionPosition public unclaimedAuctionPosition;

	/// @dev The report behind one index observation. `order` holds the time its evidence first
	/// became eligible above its report id. `claimedOrder` is the order of an earlier report that took over the
	/// observation's reporter fee, or zero.
	struct ObservationEvidence {
		uint256 order;
		uint256 price;
		uint256 claimedOrder;
	}

	/// @dev Bounds the gas of one claim. Each further copy costs its sponsor another funded and settled report.
	uint256 internal constant MAXIMUM_REASSIGNED_OBSERVATIONS = 8;
	mapping(uint64 epoch => ObservationEvidence) internal observationEvidence;
	event ReporterFeeReassigned(uint256 indexed reportId, uint64 indexed epoch, address indexed reporter);

	/// A distressed bid cannot merge with unrelated principal. It remains
	/// outstanding for fork export until a repeat claim settles its own leaf.
	mapping(uint256 bidId => uint96 positionId) public isolatedBidPosition;
	event RepairAuctionBidIsolated(uint256 indexed bidId, address indexed bidder, uint96 positionId);
	event RepairAuctionBidClaimed(uint256 indexed bidId, address indexed bidder, uint96 indexed positionId, uint256 principal, uint256 commitment);

	function _creditOwner(address owner) internal {
		require(owner != address(unclaimedAuctionPosition.adapter), 'Claim an individual repair auction bid');
		Owner storage account = owners[owner].account;
		uint96 id = account.positionId;
		if (id == 0) return;
		(uint256 rep, uint256 collateralFees, uint256 commitment) = commitmentIndex.claim(id);
		account.freeAttoRep += rep;
		totalFreeAttoRep += rep;
		pendingCreditAttoRep -= rep;
		account.feesRawCollateral += collateralFees;
		if (commitment == 0) account.positionId = 0;
	}

	function _target(Owner storage owner) internal view returns (uint256) {
		return owner.targetHealthFactorBps == 0 ? SecurityPoolUtils.BPS_DENOMINATOR : owner.targetHealthFactorBps;
	}

	function _sendCollateral(address recipient, uint256 amount) internal {
		if (amount == 0) return;
		// Earned timed and resolution fees stay in settlement until a payout needs them.
		ISecurityPool pool = ISecurityPool(securityPool());
		pool.collateralCustody().withdrawCapitalFees(universeId());
		Collateral.send(pool.collateralToken(), recipient, amount);
	}
}
