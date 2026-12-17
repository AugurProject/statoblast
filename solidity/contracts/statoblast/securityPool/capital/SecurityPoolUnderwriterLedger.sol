// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;
import { SecurityPoolCapitalState } from './SecurityPoolCapitalState.sol';
import { RepairAuctionFees } from './RepairAuctionFees.sol';
import { ISecurityPoolRepairAuctionCapital } from '../../interfaces/ISecurityPoolRepairAuctionCapital.sol';
import { SecurityPoolUtils } from '../SecurityPoolUtils.sol';
import { SecurityPoolCapitalBindings } from '../../libraries/bindings/SecurityPoolCapitalBindings.sol';
import { ISecurityPoolForkCoordinator } from '../../interfaces/ISecurityPoolForkCoordinator.sol';
import { SecurityPoolCommitmentIndex } from '../commitments/SecurityPoolCommitmentIndex.sol';
import { SecurityPoolCapitalMath as CapitalMath } from './SecurityPoolCapitalMath.sol';
import { PURCHASE_FEE_SCHEDULE, RESOLUTION_FEE_SCHEDULE, ICapitalFeeStreams, HoldingFeeCheckpoint, ICapitalSettlementAccounting } from '../../interfaces/ICapitalAccounting.sol';
import { ISecurityPool } from '../../interfaces/ISecurityPool.sol';
import { SecurityPoolUnderwriterOperationsDelegate } from './SecurityPoolUnderwriterOperationsDelegate.sol';

import { SecurityPoolBoundClones } from '../../libraries/SecurityPoolBoundClones.sol';
import { SecurityPoolCapitalLens } from './SecurityPoolCapitalLens.sol';
import { DelegateCall } from '../../libraries/DelegateCall.sol';
import { IERC20 } from '../../../IERC20.sol';
import { SafeERC20Ops } from '../../../SafeERC20Ops.sol';
import { Constants } from '../../../Constants.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';

/// @notice Exact REP custody and individually authorized underwriting.
/// @dev One live position contains all an owner's deposited principal and
/// commitment. Reduction never leaves a sibling position with stale health.
/// Index paths, not the number of owners or questions, bound work.
contract SecurityPoolUnderwriterLedger is SecurityPoolCapitalState {
	using SafeERC20Ops for IERC20;
	/// @notice Shared stateless reader, deployed once with this implementation.
	SecurityPoolCapitalLens public immutable lens = new SecurityPoolCapitalLens();
	bool private constant USE_FUNDED_REPORT = true;
	bool private constant USE_ACCEPTED_PRICE = false;

	event PrincipalDeposited(address indexed owner, uint256 amountAttoRep);
	event ReductionExecuted(uint256 releasedAttoRep, uint256 commitmentReductionRawCollateral);
	event UnassignedFeesBurned(uint256 amountRawCollateral);

	function underwriterOperationsDelegate() public view returns (SecurityPoolUnderwriterOperationsDelegate) {
		return SecurityPoolUnderwriterOperationsDelegate(SecurityPoolBoundClones.boundAddress(SecurityPoolCapitalBindings.UNDERWRITER_OPERATIONS_DELEGATE, SecurityPoolCapitalBindings.WORDS));
	}

	/// @dev The custody ledger authenticates each operation and builds its typed calldata.
	/// No caller supplies a delegate address or a raw payload.
	function _invokeOperations(bytes memory operation) private returns (bytes memory) {
		return DelegateCall.invoke(address(underwriterOperationsDelegate()), operation);
	}

	function _requireInitialized() private view {
		require(address(commitmentIndex) != address(0), 'Capital not initialized');
	}

	modifier onlyForkAuthority() {
		_requireInitialized();
		require(msg.sender == securityPool() || msg.sender == forkAuthority(), 'Only fork authority');
		_;
	}

	modifier onlyDemandAccounting() {
		_requireInitialized();
		require(msg.sender == collateralCustody(), 'Only demand accounting');
		_;
	}

	modifier onlyPriceFeed() {
		_requireInitialized();
		require(msg.sender == ISecurityPool(securityPool()).priceFeed(universeId()), 'Only canonical shared feed');
		_;
	}

	modifier nonReentrant() {
		_requireInitialized();
		require(!entered, 'Capital operation active');
		entered = true;
		_;
		entered = false;
	}

	/// @notice Installs this ledger's commitment index and fee streams, which are bound to it.
	/// The security pool calls this once, in the transaction that creates the clone.
	function initialize(SecurityPoolCommitmentIndex index, ICapitalFeeStreams streams) external {
		require(msg.sender == securityPool(), 'Only security pool');
		require(address(commitmentIndex) == address(0), 'Capital already initialized');
		index.initialize();
		streams.initialize();
		commitmentIndex = index;
		feeStreams = streams;
		if (universeId() == 0) repToken().safeApprove(address(zoltar()), type(uint256).max);
	}

	function ownerAccount(address owner) external view returns (Owner memory) {
		return owners[owner].account;
	}

	function effectiveTime() public view returns (uint48) {
		uint256 timestamp = block.timestamp;
		uint256 forkTimestamp = zoltar().getForkTime(universeId());
		if (forkTimestamp != 0) timestamp = Math.min(timestamp, forkTimestamp);
		require(timestamp <= type(uint48).max, 'Capital clock exhausted');
		return uint48(timestamp);
	}

	/// @notice Healthy commitment uses the last accepted conservative price. Check isPriceValid() separately for operations requiring a fresh price.
	function totals() external view returns (uint256 rep, uint256 commitment, uint256 healthy) {
		(rep, commitment) = commitmentIndex.totals();
		healthy = _hasAcceptedPrice() ? commitmentIndex.healthyCommitment(conservativePrice) : 0;
	}

	/// @notice Unused active commitment at the last accepted conservative price.
	/// @dev Read the live index so purchases, redemptions and queued reductions
	/// change capacity between price observations without a second cached balance.
	function remainingActiveCapacity() external view returns (uint256) {
		if (importing || !_hasAcceptedPrice() || zoltar().getForkTime(universeId()) != 0) return 0;
		return _remainingActiveCapacity();
	}

	function _remainingActiveCapacity() private view returns (uint256) {
		uint256 active = commitmentIndex.healthyCommitmentForNewDemand(conservativePrice);
		return active > demandRawCollateral ? active - demandRawCollateral : 0;
	}

	function requiredRep(uint256 commitment, uint256 health) public view returns (uint256) {
		return commitmentIndex.requiredRep(commitment, conservativePrice, securityMultiplierBps(), health);
	}

	function _hasAcceptedPrice() private view returns (bool) {
		return acceptedPrice != 0;
	}

	function _requireFreshPrice() private view {
		require(isPriceValid(), 'Capital price stale');
	}

	// Principal and health targets
	/// @dev Every deposit immediately backs the owner's entire live commitment.
	function deposit(uint256 amount) external nonReentrant {
		_deposit(msg.sender, amount);
	}

	function depositAndSetHealthTarget(uint256 amount, uint256 targetHealthFactorBps) external nonReentrant {
		_depositAndSetHealthTarget(msg.sender, amount, targetHealthFactorBps);
	}

	function _depositAndSetHealthTarget(address owner, uint256 amount, uint256 targetHealthFactorBps) private {
		_deposit(owner, amount);
		_setHealthTarget(owner, targetHealthFactorBps);
	}

	function _deposit(address owner, uint256 amount) private {
		_requireOpen();
		require(owner != forkAuthority() && amount > 0, 'Invalid capital deposit');
		_checkpointAccounting();
		_creditOwner(owner);
		Owner storage account = owners[owner].account;
		if (account.positionId == 0) {
			account.freeAttoRep += amount;
			totalFreeAttoRep += amount;
		} else {
			SecurityPoolCommitmentIndex.Account memory position = commitmentIndex.accountOf(account.positionId);
			// Rescue remains available for the life of the auction. The last accepted
			// conservative price sets the same full-repair floor as a funded takeover.
			if (position.maxHealthyPrice < liquidationPrice) {
				require(CapitalMath.maximumHealthyPriceOf(position.rep + amount, position.commitment, securityMultiplierBps()) >= conservativePrice, 'Deposit must fully rescue the liquidating position');
			}
			_replace(account.positionId, position.rep + amount, position.commitment);
		}
		repToken().safeTransferFrom(owner, address(this), amount);
		emit PrincipalDeposited(owner, amount);
	}

	function withdrawPrincipal(uint256 amount, address recipient) external nonReentrant {
		_withdrawPrincipal(msg.sender, amount, recipient);
	}

	function _withdrawPrincipal(address owner, uint256 amount, address recipient) private {
		_checkpointAccounting();
		if (zoltar().getForkTime(universeId()) == 0) _tryExecuteReduction(owners[owner].account.positionId);
		_invokeOperations(abi.encodeCall(SecurityPoolUnderwriterOperationsDelegate.withdrawPrincipal, (owner, amount, recipient)));
	}

	function setHealthTarget(uint256 targetHealthFactorBps) external nonReentrant {
		_changeHealthTarget(msg.sender, targetHealthFactorBps);
	}

	function _changeHealthTarget(address owner, uint256 targetHealthFactorBps) private {
		_prepareOwnerOperation(owner);
		_setHealthTarget(owner, targetHealthFactorBps);
	}

	/// @dev Keep operation preparation ordered: validate openness, allocate old income,
	/// then claim the owner's existing position before changing its weights.
	function _prepareOwnerOperation(address owner) private {
		_prepareOpenOperation();
		_creditOwner(owner);
	}

	/// @dev Also used before takeovers can materialize bids or change weights.
	function _prepareOpenOperation() private {
		_requireOpen();
		_checkpointAccounting();
	}

	/// @dev The caller has required an open universe, checkpointed fees, and settled the owner.
	function _setHealthTarget(address owner, uint256 targetHealthFactorBps) private {
		_invokeOperations(abi.encodeCall(SecurityPoolUnderwriterOperationsDelegate.setHealthTarget, (owner, targetHealthFactorBps)));
	}

	// Commitments and reduction
	/// @notice Set the owner's single commitment, which all deposited principal backs.
	/// @dev Raising or keeping it applies at once and must meet the owner's health
	/// target at a fresh price. Lowering can remove unbacked commitment immediately
	/// when it meets the economic minimum and capacity permits; a smaller deficit
	/// queues the whole reduction for partial and full exits alike. A pending
	/// request accepts only its saved value, which may remove unbacked commitment in place.
	function setCommitment(uint256 commitment) external nonReentrant returns (uint96 id) {
		return _setCommitment(msg.sender, commitment, 0, USE_ACCEPTED_PRICE);
	}

	/// @notice Raise the commitment under a funded growth report's price floor.
	function setCommitmentWithReport(uint256 reportId, uint256 commitment) external nonReentrant returns (uint96 id) {
		return _setCommitment(msg.sender, commitment, reportId, USE_FUNDED_REPORT);
	}

	function _setCommitment(address owner, uint256 commitment, uint256 reportId, bool useReport) private returns (uint96 id) {
		_prepareOwnerOperation(owner);
		id = owners[owner].account.positionId;
		SecurityPoolCommitmentIndex.Account memory position = commitmentIndex.accountOf(id);
		bool pending = position.batch != 0;
		require(!pending || commitment == position.targetCommitment, 'Reduction pending');
		if (commitment >= position.commitment) {
			_requireFreshPrice();
			return _authorizeCommitment(owner, commitment, reportId, useReport, position);
		}
		require(!useReport, 'Reports price growth only');
		_reduceCommitment(id, position.commitment, commitment, pending);
	}

	/// @dev Remove the unbacked portion first. Queue only the remaining reduction
	/// and preserve an existing request's place when its owner retries.
	function _reduceCommitment(uint96 id, uint256 current, uint256 targetCommitment, bool pending) private {
		require(targetCommitment == 0 || targetCommitment >= minimumCommitmentRawCollateral(), 'Commitment below minimum');
		if (isPriceValid()) current -= _removeUnbackedCommitment(id, targetCommitment, targetCommitment == 0);
		if (current > targetCommitment && !pending) commitmentIndex.requestReduction(id, targetCommitment, minimumCommitmentRawCollateral());
		_tryExecuteReduction(id);
	}

	/// @dev Remove unbacked commitment toward `targetCommitment`. Only the owner's own
	/// `setCommitment` and a takeover, which needs an adverse observation, do this.
	function _removeUnbackedCommitment(uint96 id, uint256 targetCommitment, bool ownerExit) private returns (uint256) {
		return abi.decode(_invokeOperations(abi.encodeCall(SecurityPoolUnderwriterOperationsDelegate.removeUnbackedCommitment, (id, targetCommitment, ownerExit))), (uint256));
	}

	/// @dev Authorization binds the new commitment to the position read after settlement.
	function _authorizeCommitment(address owner, uint256 commitment, uint256 reportId, bool useReport, SecurityPoolCommitmentIndex.Account memory position) private returns (uint96) {
		bytes memory operation = abi.encodeCall(SecurityPoolUnderwriterOperationsDelegate.authorize, (owner, commitment, reportId, useReport, position.rep, position.commitment));
		return abi.decode(_invokeOperations(operation), (uint96));
	}

	/// @notice Try to execute an owner's ready reduction request. Execution only carries out
	/// the owner's own request and its REP stays with that owner, so anyone may call
	/// it; an owner cannot keep an ineligible request reserving spare it does not supply.
	/// A stale price or a request that is not ready can leave the position unchanged.
	function tryExecuteReduction(uint96 id) external nonReentrant {
		_tryExecuteOwnerReduction(id);
	}

	function _tryExecuteOwnerReduction(uint96 id) private {
		_prepareOpenOperation();
		// The unclaimed auction position must be claimed bid by bid, never reduced as an owner's position.
		require(id == 0 || id != unclaimedAuctionPosition.positionId, 'Claim an individual repair auction bid');
		_tryExecuteReduction(id);
	}

	/// @dev The caller has required an unforked universe.
	function _tryExecuteReduction(uint96 id) private {
		if (id == 0 || !isPriceValid()) return;
		SecurityPoolCommitmentIndex.Reduction memory result = commitmentIndex.tryExecuteReduction(conservativePrice, demandRawCollateral, id);
		pendingCreditAttoRep += result.rep;
		// Partial reduction retains all REP. Reprice the smaller commitment immediately.
		if (result.positionIdToReprice != 0) _repriceAfterReduction(id);
		if (result.commitment != 0) emit ReductionExecuted(result.rep, result.commitment);
	}

	/// @dev The index changed this leaf's commitment without its health key.
	/// Finish the update before any other operation can use aggregate capacity.
	function _repriceAfterReduction(uint96 id) private {
		SecurityPoolCommitmentIndex.Account memory position = commitmentIndex.accountOf(id);
		_replace(id, position.rep, position.commitment);
	}

	/// @dev A purchase reserves its full cash before the claim ledger mints. Only an
	/// increase consumes active capacity at the last accepted price.
	function setDemandForPurchase(uint256 newDemandRawCollateral) external onlyDemandAccounting {
		// Settlement already checkpointed the collateral state and vested both schedules.
		_requireOpen();
		if (newDemandRawCollateral > demandRawCollateral) {
			require(_hasAcceptedPrice() && newDemandRawCollateral - demandRawCollateral <= _remainingActiveCapacity(), 'Healthy commitment insufficient');
		}
		demandRawCollateral = newDemandRawCollateral;
	}

	/// @dev Release demand when the fork authority seals the source collateral state.
	function reduceDemandTo(uint256 newDemandRawCollateral) external onlyForkAuthority {
		_reduceDemandTo(newDemandRawCollateral);
	}

	function _reduceDemandTo(uint256 newDemandRawCollateral) private {
		require(newDemandRawCollateral <= demandRawCollateral, 'Cannot increase demand during release');
		demandRawCollateral = newDemandRawCollateral;
	}

	/// @notice Account for collateral donated to restore existing claims.
	/// The canonical settlement checkpoints old fees before receiving cash,
	/// then supplies its actual active cash balance. No new shares are minted.
	function setDemandAfterTopUp(uint256 newDemandRawCollateral) external {
		_requireInitialized();
		require(msg.sender == address(ISecurityPool(securityPool()).collateralCustody()), 'Only canonical settlement');
		_invokeOperations(abi.encodeCall(SecurityPoolUnderwriterOperationsDelegate.setDemandAfterTopUp, (newDemandRawCollateral)));
	}

	/// @notice Adopt the canonical feed's newly accepted price. The feed calls only after it
	/// has required open reporting, a fresh report and a nonzero liquidation price, outside any
	/// report operation, and passes its new acceptance epoch and dispute uncertainty.
	/// @dev Checkpoint outstanding demand before updating the price and liquidation state.
	function acceptPrice(uint256 price, uint48 validUntil, uint256 epoch, uint256 uncertainty) external onlyPriceFeed {
		_checkpointAccounting();
		_invokeOperations(abi.encodeCall(SecurityPoolUnderwriterOperationsDelegate.acceptPrice, (price, validUntil, epoch, uncertainty)));
	}

	// Settlement checkpoints and fees
	function checkpoint() external nonReentrant {
		_checkpointAccounting();
	}

	/// @dev The bound settlement has already reserved the collateral state income. Apply
	/// it at the same weights and in the same order as an owner checkpoint.
	function checkpointFromSettlement(HoldingFeeCheckpoint calldata result) external onlySettlement nonReentrant {
		require(!importing, 'Capital imports are not complete');
		_applyCheckpoint(result);
	}

	function _checkpointAccounting() private {
		if (importing || checkpointing) return;
		checkpointing = true;
		_applyCheckpoint(ICapitalSettlementAccounting(collateralCustody()).checkpointCapitalFees(universeId()));
		checkpointing = false;
	}

	/// @dev Sealing stops holding fees and preserves demand. Both independent
	/// schedules still vest through forks and price lapses at the old weights.
	function _applyCheckpoint(HoldingFeeCheckpoint memory result) private {
		if (result.active) _applySettlement(result.earnedFees, result.demand);
		_creditEarnings(feeStreams.checkpoint());
	}

	/// @dev Income earned with no outstanding underwriting cannot be claimed by future providers.
	function _creditEarnings(uint256 collateralFees) private {
		if (collateralFees == 0) return;
		pendingBurnCash += commitmentIndex.creditProportionalFees(collateralFees);
	}

	/// @notice Flush quarantined collateral independently of REP operations.
	function flushBurn() external nonReentrant {
		uint256 amount = pendingBurnCash;
		pendingBurnCash = 0;
		_sendCollateral(Constants.BURN_ADDRESS, amount);
		if (amount != 0) emit UnassignedFeesBurned(amount);
	}

	modifier onlySettlement() {
		require(msg.sender == collateralCustody(), 'Only capital settlement');
		_;
	}

	/// @dev Settlement keeps the earned cash, owed to this ledger, until an earnings or burn payout needs it.
	function applySettlement(uint256 earnedFees, uint256 activeCash) external onlySettlement {
		_applySettlement(earnedFees, activeCash);
	}

	/// @dev Always credit the old weights before releasing demand, even on a full exit.
	function _applySettlement(uint256 earnedFees, uint256 activeCash) private {
		_requireInitialized();
		_creditEarnings(earnedFees);
		_reduceDemandTo(activeCash);
	}

	/// @notice Vest a purchase fee over the purchase-fee period.
	/// @dev Settlement has already transferred `cash` collateral from the buyer to this ledger.
	function fundVestedFees(uint256 cash) external onlySettlement {
		_fundFees(PURCHASE_FEE_SCHEDULE, cash);
	}

	/// @notice Vest a resolution fee over the resolution-fee period while settlement keeps its custody,
	/// owed to this ledger, so reporting never depends on a collateral transfer.
	function fundDeferredResolutionFees(uint256 cash) external onlySettlement {
		_fundFees(RESOLUTION_FEE_SCHEDULE, cash);
	}

	function _fundFees(uint8 kind, uint256 cash) private {
		require(!importing, 'Capital imports are not complete');
		// Settlement has applied the collateral state snapshot. Only the two independent
		// vesting schedules must be current before starting a new stream.
		_creditEarnings(feeStreams.checkpoint());
		feeStreams.addStream(kind, cash);
	}

	function claimEarnings(address recipient) external nonReentrant {
		_claimEarnings(msg.sender, recipient);
	}

	function _claimEarnings(address owner, address recipient) private {
		_checkpointAccounting();
		_invokeOperations(abi.encodeCall(SecurityPoolUnderwriterOperationsDelegate.claimEarnings, (owner, recipient)));
	}

	enum EpochPolicy {
		Exact,
		AllowUnspecified
	}

	// The three amounts and exposure bounds have the same static ABI layout
	// after either a uint96 position ID or a full-width auction bid ID.
	struct TakeoverRequest {
		uint256 commitment;
		uint256 minimumReward;
		uint256 maximumOwnAttoRep;
		TakeoverBounds bounds;
	}

	// Takeovers and report operations
	/// @notice Keeper-owned acquisition with signed owner exposure and quote bounds.
	function takeOverWithBounds(uint96 id, uint256 commitment, uint256 minimumTakeoverReward, uint256 maximumOwnAttoRep, TakeoverBounds calldata bounds) external nonReentrant returns (uint96 receiverId) {
		_prepareOpenOperation();
		return _takeOver(msg.sender, EpochPolicy.Exact, id, TakeoverRequest({ commitment: commitment, minimumReward: minimumTakeoverReward, maximumOwnAttoRep: maximumOwnAttoRep, bounds: bounds }));
	}

	function takeOverRepairAuctionBid(uint256 bidId, uint256 commitment, uint256 minimumTakeoverReward, uint256 maximumOwnAttoRep, TakeoverBounds calldata bounds) external nonReentrant returns (uint96 receiverId) {
		_prepareOpenOperation();
		uint96 id = _claimRepairAuctionBid(bidId);
		return _takeOver(msg.sender, EpochPolicy.Exact, id, TakeoverRequest({ commitment: commitment, minimumReward: minimumTakeoverReward, maximumOwnAttoRep: maximumOwnAttoRep, bounds: bounds }));
	}

	/// @notice Execute one listed operation as its funding sponsor, authenticated by the feed.
	/// @dev The feed isolates each attempt. Shared operations receive the owner explicitly.
	function executeReportOperation(address sponsor, bytes calldata data) external onlyPriceFeed nonReentrant {
		require(sponsor != address(0), 'Invalid report sponsor');
		require(data.length >= 4, 'Not a report operation');
		bytes4 selector = bytes4(data);
		bytes calldata arguments = data[4:];
		if (selector == this.deposit.selector) {
			_deposit(sponsor, abi.decode(arguments, (uint256)));
		} else if (selector == this.depositAndSetHealthTarget.selector) {
			(uint256 amount, uint256 target) = abi.decode(arguments, (uint256, uint256));
			_depositAndSetHealthTarget(sponsor, amount, target);
		} else if (selector == this.withdrawPrincipal.selector) {
			(uint256 amount, address recipient) = abi.decode(arguments, (uint256, address));
			_withdrawPrincipal(sponsor, amount, recipient);
		} else if (selector == this.setHealthTarget.selector) {
			_changeHealthTarget(sponsor, abi.decode(arguments, (uint256)));
		} else if (selector == this.setCommitment.selector) {
			_setCommitment(sponsor, abi.decode(arguments, (uint256)), 0, USE_ACCEPTED_PRICE);
		} else if (selector == this.setCommitmentWithReport.selector) {
			(uint256 reportId, uint256 commitment) = abi.decode(arguments, (uint256, uint256));
			_setCommitment(sponsor, commitment, reportId, USE_FUNDED_REPORT);
		} else if (selector == this.claimEarnings.selector) {
			_claimEarnings(sponsor, abi.decode(arguments, (address)));
		} else if (selector == this.tryExecuteReduction.selector) {
			_tryExecuteOwnerReduction(abi.decode(arguments, (uint96)));
		} else if (selector == this.claimRepairAuctionBids.selector) {
			_claimRepairAuctionBids(abi.decode(arguments, (uint256[])));
		} else if (selector == this.takeOverWithBounds.selector || selector == this.takeOverRepairAuctionBid.selector) {
			_executeReportTakeover(sponsor, selector, arguments);
		} else {
			revert('Not a report operation');
		}
	}

	/// @dev Only a feed-authenticated sponsor can omit the epoch. Claim auction
	/// lots before the takeover so the source is an individual owner position.
	/// @dev Auction bid IDs use a full word. Direct position IDs must decode as uint96.
	function _executeReportTakeover(address sponsor, bytes4 selector, bytes calldata arguments) private {
		_prepareOpenOperation();
		uint96 id;
		TakeoverRequest memory request;
		if (selector == this.takeOverRepairAuctionBid.selector) {
			uint256 bidId;
			(bidId, request) = abi.decode(arguments, (uint256, TakeoverRequest));
			id = _claimRepairAuctionBid(bidId);
		} else {
			(id, request) = abi.decode(arguments, (uint96, TakeoverRequest));
		}
		_takeOver(sponsor, EpochPolicy.AllowUnspecified, id, request);
	}

	/// @dev The caller has required an open universe and checkpointed fees. The
	/// index requires an adverse observation before it removes unbacked commitment.
	/// Both that removal and the transfer use the last accepted prices even after expiry.
	function _takeOver(address owner, EpochPolicy epochPolicy, uint96 id, TakeoverRequest memory request) private returns (uint96) {
		bytes memory operation = abi.encodeCall(SecurityPoolUnderwriterOperationsDelegate.takeOver, (owner, epochPolicy == EpochPolicy.AllowUnspecified, id, request.commitment, request.minimumReward, request.maximumOwnAttoRep, request.bounds));
		return abi.decode(_invokeOperations(operation), (uint96));
	}

	// Fork freeze, position migration and backing release
	/// @notice Freeze weights at the fork once. Returns the pledged backing and commitment that
	/// owners then divide among the branches; the fork coordinator keeps them.
	function freeze() external onlyForkAuthority returns (uint256 backingAttoRep, uint256 commitmentRawCollateral) {
		require(zoltar().getForkTime(universeId()) != 0, 'Universe has not forked');
		require(!frozen, 'Capital already frozen');
		_checkpointAccounting();
		(backingAttoRep, commitmentRawCollateral) = commitmentIndex.totals();
		frozen = true;
	}

	/// @notice Export one owner's active backing and reduction intent exactly once.
	function exportChoice(address owner) external onlyForkAuthority returns (ChoicePosition memory choice, uint256 target) {
		require(frozen && !owners[owner].forkChoiceExported, 'Fork choice unavailable');
		require(owners[owner].unclaimedRepairAuctionBids == 0, 'Claim repair auction bids before choosing');
		_creditOwner(owner);
		Owner storage account = owners[owner].account;
		uint96 id = account.positionId;
		if (id != 0) {
			SecurityPoolCommitmentIndex.Account memory position = commitmentIndex.accountOf(id);
			uint96 batch;
			if (position.batch != 0) batch = position.batch == commitmentIndex.currentBatch() ? 1 : 2;
			choice = ChoicePosition({ rep: position.rep, commitment: position.commitment, batch: batch, targetCommitment: position.targetCommitment, reductionOrder: commitmentIndex.reductionOrder(id) });
		}
		owners[owner].forkChoiceExported = true;
		target = _target(account);
	}

	/// @dev The index accepts imports only on a fresh index, before any position
	/// or earlier import, and opens and seals them together with `importing`.
	function beginForkImport() external onlyForkAuthority {
		importing = true;
		commitmentIndex.initBatches(1, 2);
	}

	function importChoice(address owner, ChoicePosition calldata position, uint256 target) external onlyForkAuthority {
		require(importing && target >= SecurityPoolUtils.BPS_DENOMINATOR, 'Fork import unavailable');
		Owner storage account = owners[owner].account;
		require(account.positionId == 0 && account.freeAttoRep == 0, 'Owner already imported');
		account.targetHealthFactorBps = target;
		require(position.commitment != 0 && position.rep != 0, 'Empty fork choice');
		uint96 id = commitmentIndex.importPosition(owner, position.rep, position.commitment, CapitalMath.maximumHealthyPriceOf(position.rep, position.commitment, securityMultiplierBps()), position.batch, position.targetCommitment, position.reductionOrder);
		account.positionId = id;
	}

	function finishForkImport(uint256 fundedDemand) external onlyForkAuthority {
		(uint256 pledged, ) = commitmentIndex.totals();
		require(repToken().balanceOf(address(this)) >= pledged + totalFreeAttoRep + pendingCreditAttoRep, 'Fork principal unfunded');
		commitmentIndex.sealImports();
		importing = false;
		demandRawCollateral = fundedDemand;
		if (isPriceValid()) commitmentIndex.observeHealthy(liquidationPrice);
	}

	/// @notice Send the frozen pledged backing to the fork coordinator, which migrates it once.
	function releaseForkBacking(uint256 backingAttoRep) external onlyForkAuthority {
		require(frozen, 'Fork backing release unavailable');
		if (backingAttoRep != 0) repToken().safeTransfer(msg.sender, backingAttoRep);
	}

	/// @notice Recovery invalidates the old interval immediately, before a keeper
	/// touches the position. Uninterrupted distress retains its original clock.
	function liquidationElapsed(uint96 id) external view returns (uint256) {
		return commitmentIndex.liquidationElapsed(id);
	}

	function takeoverRewardPaidAttoRep(uint96 id) external view returns (uint256) {
		return commitmentIndex.takeoverRewardPaidAttoRep(id);
	}

	function liquidationStarted(uint96 id) public view returns (uint48 started) {
		return commitmentIndex.liquidationStarted(id);
	}

	function _replace(uint96 id, uint256 rep, uint256 commitment) private {
		uint256 maxPrice = CapitalMath.maximumHealthyPriceOf(rep, commitment, securityMultiplierBps());
		_replaceAndClear(id, rep, commitment, maxPrice);
	}

	// Unclaimed auction position installation and bid claims
	event UnclaimedAuctionPositionInstalled(address indexed adapter, uint96 indexed positionId, uint256 lots, uint256 repPerLot, uint256 commitmentPerLot);
	event RepairAuctionBidClaimed(uint256 indexed bidId, address indexed bidder, uint96 indexed positionId, uint256 principal, uint256 commitment);

	function installUnclaimedAuctionPosition(address adapter, uint256 lots, uint256 repPerLot, uint256 commitmentPerLot) external onlyForkAuthority nonReentrant {
		_installUnclaimedAuctionPosition(adapter, lots, repPerLot, commitmentPerLot);
	}

	/// @notice Count one more unclaimed bid for `bidder`. Only this universe's auction calls.
	function registerRepairAuctionBidder(address bidder) external {
		require(msg.sender == address(ISecurityPoolForkCoordinator(forkAuthority()).repairAuctions(universeId())), 'Only the repair auction');
		owners[bidder].unclaimedRepairAuctionBids += 1;
	}

	function unclaimedRepairAuctionBids(address owner) external view returns (uint256) {
		return owners[owner].unclaimedRepairAuctionBids;
	}

	/// @notice Anyone may claim bids: each bid's winning lots join its bidder's
	/// account, and a bid that won nothing only stops counting as unclaimed.
	/// Returns each bidder's resulting position identifier.
	function claimRepairAuctionBids(uint256[] calldata bidIds) external nonReentrant returns (uint96[] memory positionIds) {
		positionIds = _claimRepairAuctionBids(bidIds);
	}

	function _claimRepairAuctionBids(uint256[] memory bidIds) private returns (uint96[] memory positionIds) {
		_checkpointAccounting();
		positionIds = new uint96[](bidIds.length);
		for (uint256 slot = 0; slot < bidIds.length; slot++) positionIds[slot] = _claimRepairAuctionBid(bidIds[slot]);
	}

	function _installUnclaimedAuctionPosition(address adapter, uint256 lots, uint256 repPerLot, uint256 commitmentPerLot) private {
		require(importing && address(unclaimedAuctionPosition.adapter) == address(0), 'Auction position installation unavailable');
		require(adapter.code.length != 0 && lots != 0 && repPerLot != 0 && commitmentPerLot >= minimumCommitmentRawCollateral(), 'Invalid auction position');
		// The ordinary index floors REP before dividing by K. This congruence
		// makes that first division exact per lot, including a one-lot winner.
		uint256 multiplier = securityMultiplierBps();
		require(mulmod(repPerLot, SecurityPoolUtils.BPS_DENOMINATOR, multiplier) == 0, 'Auction collateral ratio rounds per vault');
		uint256 principal = lots * repPerLot;
		uint256 commitment = lots * commitmentPerLot;
		(uint256 existing, ) = commitmentIndex.totals();
		require(repToken().balanceOf(address(this)) >= existing + principal + totalFreeAttoRep + pendingCreditAttoRep, 'Auction principal unfunded');
		uint256 threshold = CapitalMath.maximumHealthyPriceOf(repPerLot, commitmentPerLot, multiplier);
		uint96 id = commitmentIndex.importPosition(adapter, principal, commitment, threshold, 0, 0, 0);
		unclaimedAuctionPosition = UnclaimedAuctionPosition({ adapter: ISecurityPoolRepairAuctionCapital(adapter), positionId: id, remainingLots: lots, repPerLot: repPerLot, commitmentPerLot: commitmentPerLot, unallocatedFeesRawCollateral: 0, feesPerLot: 0, feesPerLotRemainder: 0 });
		emit UnclaimedAuctionPositionInstalled(adapter, id, lots, repPerLot, commitmentPerLot);
	}

	/// @dev A first claim removes one pending bid. Winning lots create or
	/// extend the bidder's position. Repeated claims return the current ID.
	/// Filled lots always come from the active unclaimed auction position.
	function _claimRepairAuctionBid(uint256 bidId) private returns (uint96) {
		require(!importing, 'Auction capital unavailable');
		ISecurityPoolRepairAuctionCapital auction = _repairAuction(forkAuthority(), universeId());
		// An unfinalized auction claims only bids already excluded by better ones.
		ISecurityPoolRepairAuctionCapital.BidPosition memory bid = auction.claimBid(bidId);
		address bidder = bid.bidder;
		require(bidder != address(0), 'Auction bid missing');
		OwnerState storage state = owners[bidder];
		Owner storage account = state.account;
		if (bid.claimed) return account.positionId;
		state.unclaimedRepairAuctionBids -= 1;
		if (bid.filledLots == 0) return account.positionId;
		UnclaimedAuctionPosition storage auctionPosition = unclaimedAuctionPosition;
		// Claim released REP and fees first, so the receiving position is live.
		_creditOwner(bidder);
		require(!state.forkChoiceExported, 'Auction bidder already exported');
		uint256 fees = _claimAuctionPositionFees(auctionPosition, bid.filledLots);
		uint256 principal = bid.filledLots * auctionPosition.repPerLot;
		uint256 commitment = bid.filledLots * auctionPosition.commitmentPerLot;
		auctionPosition.remainingLots -= bid.filledLots;
		uint96 id = _moveWinningLots(auctionPosition.positionId, bidder, account.positionId, principal, commitment);
		account.positionId = id;
		account.feesRawCollateral += fees;
		// Free REP backs the whole commitment, as it does for a deposit. After a fork it stays
		// claimable in this universe, because the fork froze how much REP backs commitments.
		if (account.freeAttoRep != 0 && zoltar().getForkTime(universeId()) == 0) _invokeOperations(abi.encodeCall(SecurityPoolUnderwriterOperationsDelegate.pledgeFreePrincipal, (bidder)));
		emit RepairAuctionBidClaimed(bidId, bidder, id, principal, commitment);
		return id;
	}

	/// @dev New positions inherit the auction position health key. A merge must reprice
	/// the receiver's combined backing and can end its existing liquidation.
	function _moveWinningLots(uint96 auctionPositionId, address bidder, uint96 existingId, uint256 principal, uint256 commitment) private returns (uint96 resultingId) {
		uint256 maxPrice;
		if (existingId != 0) {
			// A stale merge cannot prove that the combined position ended its liquidation.
			// Once forked, prices cannot refresh and the owner must claim before exporting.
			require(isPriceValid() || liquidationStarted(existingId) == 0 || zoltar().getForkTime(universeId()) != 0, 'Capital price stale');
			SecurityPoolCommitmentIndex.Account memory current = commitmentIndex.accountOf(existingId);
			maxPrice = CapitalMath.maximumHealthyPriceOf(current.rep + principal, current.commitment + commitment, securityMultiplierBps());
		}
		resultingId = commitmentIndex.moveRepairAuctionShare(auctionPositionId, bidder, existingId, principal, commitment, maxPrice);
		if (existingId != 0 && maxPrice >= liquidationPrice && isPriceValid()) commitmentIndex.clearLiquidation(resultingId);
	}

	/// @dev Accrue against the pre-claim lot count, then debit only this bid's share.
	function _claimAuctionPositionFees(UnclaimedAuctionPosition storage auctionPosition, uint256 filledLots) private returns (uint256 fees) {
		(, uint256 newFees, ) = commitmentIndex.claim(auctionPosition.positionId);
		if (newFees != 0) {
			(auctionPosition.feesPerLot, auctionPosition.feesPerLotRemainder) = RepairAuctionFees.accrue(auctionPosition.feesPerLot, auctionPosition.feesPerLotRemainder, newFees, auctionPosition.remainingLots);
			auctionPosition.unallocatedFeesRawCollateral += newFees;
		}
		// remainingLots * feesPerLot + remainder never exceeds scaled unallocated fees, so this floor is funded.
		// Final dust is unowned: less than one raw collateral unit per claimed winning bid, plus the
		// carried remainder / scale. That remainder is below the lot count at the last accrual, so its
		// contribution is below one raw unit when that count is below 1e18.
		fees = RepairAuctionFees.earned(filledLots, auctionPosition.feesPerLot);
		auctionPosition.unallocatedFeesRawCollateral -= fees;
	}

	function _repairAuction(address authority, uint248 universe) private view returns (ISecurityPoolRepairAuctionCapital auction) {
		auction = ISecurityPoolForkCoordinator(authority).repairAuctions(universe);
		require(address(auction) != address(0), 'Auction capital unavailable');
	}
}
