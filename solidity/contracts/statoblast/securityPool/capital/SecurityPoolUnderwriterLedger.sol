// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;
import { SecurityPoolCapitalState } from './SecurityPoolCapitalState.sol';
import { ISecurityPoolRepairAuctionCapital } from '../../interfaces/ISecurityPoolRepairAuctionCapital.sol';
import { SecurityPoolUtils } from '../SecurityPoolUtils.sol';
import { SecurityPoolCapitalBindings } from '../../libraries/bindings/SecurityPoolCapitalBindings.sol';
import { ISecurityPoolForkCoordinator } from '../../interfaces/ISecurityPoolForkCoordinator.sol';
import { SecurityPoolCommitmentIndex } from '../commitments/SecurityPoolCommitmentIndex.sol';
import { SecurityPoolCapitalMath as CapitalMath } from './SecurityPoolCapitalMath.sol';
import { PURCHASE_FEE_SCHEDULE, RESOLUTION_FEE_SCHEDULE, ICapitalFeeStreams, HoldingFeeCheckpoint, MaturedClaims, ICapitalSettlementAccounting } from '../../interfaces/ICapitalAccounting.sol';
import { ISecurityPool } from '../../interfaces/ISecurityPool.sol';
import { SecurityPoolUnderwriterOperationsDelegate } from './SecurityPoolUnderwriterOperationsDelegate.sol';

import { SecurityPoolBoundClones } from '../../libraries/SecurityPoolBoundClones.sol';
import { SecurityPoolCapitalLens } from './SecurityPoolCapitalLens.sol';
import { DelegateCall } from '../../libraries/DelegateCall.sol';
import { IERC20 } from '../../../IERC20.sol';
import { SafeERC20Ops } from '../../../SafeERC20Ops.sol';
import { Constants } from '../../../Constants.sol';

/// @notice Exact REP custody and individually authorized underwriting.
/// @dev Each owner controls one primary position. Distressed auction bids
/// stay separate until resolved or explicitly adopted by the bidder.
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
		index.initialize(securityMultiplierBps(), minimumCommitmentRawCollateral());
		streams.initialize();
		commitmentIndex = index;
		feeStreams = streams;
		if (universeId() == 0) repToken().safeApprove(address(zoltar()), type(uint256).max);
	}

	function ownerAccount(address owner) external view returns (Owner memory) {
		return owners[owner].account;
	}

	/// @notice Healthy commitment uses the last accepted conservative price. Check isPriceValid() separately for operations requiring a fresh price.
	function totals() external view returns (uint256 rep, uint256 commitment, uint256 healthy) {
		(rep, commitment) = commitmentIndex.totals();
		healthy = _hasAcceptedPrice() ? commitmentIndex.healthyCommitment(conservativePrice) : 0;
	}

	/// @notice Active commitment that can still be sold while leaving the safety buffer, at the last accepted conservative price even after it expires.
	/// @dev Read the live index so purchases, redemptions and queued reductions
	/// change capacity between price observations without a second cached balance.
	function remainingActiveCapacity() external view returns (uint256) {
		if (importing || !_hasAcceptedPrice() || zoltar().getForkTime(universeId()) != 0) return 0;
		return _remainingActiveCapacity();
	}

	function _remainingActiveCapacity() private view returns (uint256) {
		uint256 active = commitmentIndex.healthyCommitmentForNewDemand(CapitalMath.bufferedPrice(conservativePrice));
		return active > demandRawCollateral ? active - demandRawCollateral : 0;
	}

	function requiredRep(uint256 commitment, uint256 health) public view returns (uint256) {
		return CapitalMath.requiredRepOf(commitment, conservativePrice, securityMultiplierBps(), health);
	}

	function _hasAcceptedPrice() private view returns (bool) {
		return acceptedPrice != 0;
	}

	function _requireFreshPrice() private view {
		require(isPriceValid(), 'Capital price stale');
	}

	// Principal and health targets
	/// @dev Every deposit immediately backs the owner's entire live commitment. Whether it ends liquidation
	/// depends on the last accepted price even after that price expires, as takeovers do.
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
		_checkpoint(MaturedClaims.KeepPending);
		_creditOwner(owner);
		Owner storage account = owners[owner].account;
		if (account.positionId == 0) {
			account.freeAttoRep += amount;
			totalFreeAttoRep += amount;
		} else {
			SecurityPoolCommitmentIndex.Account memory position = commitmentIndex.accountOf(account.positionId);
			uint256 pledged = position.rep + amount;
			uint256 threshold = CapitalMath.maximumHealthyPriceOf(pledged, position.commitment, securityMultiplierBps());
			commitmentIndex.pledgeDeposit(account.positionId, pledged, threshold);
		}
		repToken().safeTransferFrom(owner, address(this), amount);
		emit PrincipalDeposited(owner, amount);
	}

	function withdrawPrincipal(uint256 amount, address recipient) external nonReentrant {
		_withdrawPrincipal(msg.sender, amount, recipient);
	}

	function _withdrawPrincipal(address owner, uint256 amount, address recipient) private {
		_checkpoint(MaturedClaims.KeepPending);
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
		_checkpoint(MaturedClaims.KeepPending);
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
			require(liquidationStarted(id) == 0, 'Liquidation active');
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
		if (isPriceValid()) {
			uint256 removed = commitmentIndex.removeUnbackedCommitment(id, liquidationPrice, demandRawCollateral, targetCommitment);
			if (removed != 0) emit UnbackedCommitmentRemoved(id, removed);
			current -= removed;
		}
		if (current > targetCommitment && !pending) commitmentIndex.requestReduction(id, targetCommitment, minimumCommitmentRawCollateral());
		_tryExecuteReduction(id);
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
		_requireOpen();
		// An exiter can release all mature demand in one aggregate checkpoint.
		// Execution still requires a fresh price, even if demand has reached zero.
		_checkpoint(MaturedClaims.Reserve);
		// The unclaimed auction position must be claimed bid by bid, never reduced as an owner's position.
		require(id == 0 || id != unclaimedAuctionPosition.positionId, 'Claim an individual repair auction bid');
		_tryExecuteReduction(id);
	}

	/// @dev The caller has required an unforked universe.
	function _tryExecuteReduction(uint96 id) private {
		if (id == 0 || !isPriceValid()) return;
		SecurityPoolCommitmentIndex.Account memory position = commitmentIndex.accountOf(id);
		uint256 reducedMaxPrice = CapitalMath.maximumHealthyPriceOf(position.rep, position.targetCommitment, securityMultiplierBps());
		SecurityPoolCommitmentIndex.Reduction memory result = commitmentIndex.tryExecuteReduction(conservativePrice, demandRawCollateral, id, reducedMaxPrice);
		pendingCreditAttoRep += result.rep;
		if (result.commitment != 0) emit ReductionExecuted(result.rep, result.commitment);
	}

	/// @dev A purchase reserves its full cash before the claim ledger mints. Only an
	/// increase consumes active capacity, measured one safety buffer beyond the last accepted conservative price even after it expires.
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

	/// @notice Adopt the canonical feed's newly accepted price. The feed calls only after it
	/// has required open reporting, a fresh report and a nonzero liquidation price, outside any
	/// report operation, and passes its new acceptance epoch, dispute uncertainty, the report's evidence order, its sponsor and that sponsor's fee budget.
	/// @dev Reserve final claims before determining whether a shortage starts; see `MaturedClaims`.
	function acceptPrice(uint256 price, uint48 validUntil, uint256 epoch, uint256 uncertainty, uint256 evidenceOrder, address reporter, uint256 reporterBudgetAttoRep) external onlyPriceFeed {
		_checkpoint(MaturedClaims.Reserve);
		_invokeOperations(abi.encodeCall(SecurityPoolUnderwriterOperationsDelegate.acceptPrice, (price, validUntil, epoch, uncertainty, evidenceOrder, reporter, reporterBudgetAttoRep)));
	}

	/// @notice Hand the unspent fee of the shortage that a later report started to the sponsor of this fresh, earlier report.
	function creditEarlierReport(uint256 price, uint256 uncertainty, uint256 evidenceOrder, address reporter) external onlyPriceFeed {
		_invokeOperations(abi.encodeCall(SecurityPoolUnderwriterOperationsDelegate.creditEarlierReport, (price, uncertainty, evidenceOrder, reporter)));
	}

	// Settlement checkpoints and fees
	function checkpoint() external nonReentrant {
		_checkpoint(MaturedClaims.KeepPending);
	}

	/// @notice Remove a liquidating position's uncovered commitment while the pool covers demand. This ends the liquidation,
	/// unless the REP backs less than the minimum. Then a queued partial reduction is cut to its target and the rest stays in liquidation.
	/// @dev The cut is permanent and the pool does not need it, so it is the owner's choice. A queued
	/// position already asked to shrink, and its reservation holds back later exits, so anyone may cut
	/// it at the fresh price that executing its reduction needs. Unclaimed auction lots are claimed first.
	function settleFreeCut(uint96 id) external nonReentrant {
		_prepareOpenOperation();
		SecurityPoolCommitmentIndex.Account memory position = commitmentIndex.accountOf(id);
		require(msg.sender == position.owner || (position.batch != 0 && isPriceValid()), 'Only the owner can cut commitment');
		uint256 removed = commitmentIndex.settleFreeCut(id);
		if (removed != 0) emit UnbackedCommitmentRemoved(id, removed);
	}

	/// @dev The bound settlement has already reserved the collateral state income. Apply
	/// it at the same weights and in the same order as an owner checkpoint.
	function checkpointFromSettlement(HoldingFeeCheckpoint calldata result) external onlySettlement nonReentrant {
		require(!importing, 'Capital imports are not complete');
		_applyCheckpoint(result);
	}

	function _checkpoint(MaturedClaims maturedClaims) private {
		if (importing || checkpointing) return;
		checkpointing = true;
		_applyCheckpoint(ICapitalSettlementAccounting(collateralCustody()).checkpointCapitalFees(universeId(), maturedClaims));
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
		pendingBurnCash += commitmentIndex.creditProportionalFees(collateralFees, demandRawCollateral, conservativePrice);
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
		_checkpoint(MaturedClaims.KeepPending);
		_invokeOperations(abi.encodeCall(SecurityPoolUnderwriterOperationsDelegate.claimEarnings, (owner, recipient)));
	}

	enum EpochPolicy {
		Exact,
		AllowUnspecified
	}

	// Takeovers and report operations
	/// @notice Keeper-owned acquisition with signed owner exposure and quote bounds.
	function takeOverWithBounds(uint96 id, uint256 commitment, uint256 minimumTakeoverReward, uint256 maximumOwnAttoRep, TakeoverBounds calldata bounds) external nonReentrant returns (uint96 receiverId) {
		_prepareOpenOperation();
		return _takeOver(msg.sender, EpochPolicy.Exact, id, TakeoverRequest({ commitment: commitment, minimumReward: minimumTakeoverReward, maximumOwnAttoRep: maximumOwnAttoRep, bounds: bounds }));
	}

	struct TakeoverLeg {
		uint96 positionId;
		TakeoverRequest request;
	}

	/// @notice Acquire up to eight positions with one fee checkpoint. Every
	/// leg uses the preceding fills' state and the caller's own signed bounds.
	/// A failed leg reverts the entire bundle.
	function takeOverBatch(TakeoverLeg[] calldata legs) external nonReentrant {
		require(legs.length != 0 && legs.length <= 8, 'Invalid takeover batch size');
		_prepareOpenOperation();
		for (uint256 i; i < legs.length; i++) {
			TakeoverLeg calldata leg = legs[i];
			_takeOver(msg.sender, EpochPolicy.Exact, leg.positionId, leg.request);
		}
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
	/// The source retains trigger prices through expiry. Receiver backing uses current terms.
	function _takeOver(address owner, EpochPolicy epochPolicy, uint96 id, TakeoverRequest memory request) private returns (uint96) {
		bytes memory operation = abi.encodeCall(SecurityPoolUnderwriterOperationsDelegate.takeOver, (owner, epochPolicy == EpochPolicy.AllowUnspecified, id, request));
		return abi.decode(_invokeOperations(operation), (uint96));
	}

	// Fork freeze, position migration and backing release
	/// @notice Freeze weights at the fork once. Returns the pledged backing and commitment that
	/// owners then divide among the branches; the fork coordinator keeps them.
	function freeze() external onlyForkAuthority returns (uint256 backingAttoRep, uint256 commitmentRawCollateral) {
		require(zoltar().getForkTime(universeId()) != 0, 'Universe has not forked');
		require(!frozen, 'Capital already frozen');
		_checkpoint(MaturedClaims.KeepPending);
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
		commitmentIndex.sealImports(unclaimedAuctionPosition.positionId, unclaimedAuctionPosition.commitmentPerLot);
		importing = false;
		demandRawCollateral = fundedDemand;
	}

	/// @notice Record a price accepted while the branch prepared as its first observation.
	/// @dev The coordinator calls this once the child's clock runs, because the claims its fork decided are final only
	/// from then. Reserve them first, as in `acceptPrice`. A child that has itself forked admits no takeovers, so it
	/// leaves matured claims for its fork seal to reserve. It still records the observation, so its liquidation state
	/// matches a child that forked after activation. Preparation reports earn no reporter fee.
	function recordActivationPrice() external onlyForkAuthority {
		if (!isPriceValid()) return;
		if (zoltar().getForkTime(universeId()) == 0) _checkpoint(MaturedClaims.Reserve);
		commitmentIndex.recordObservation(liquidationPrice, conservativePrice, demandRawCollateral, address(0), 0);
	}

	/// @notice Send the frozen pledged backing to the fork coordinator, which migrates it once.
	function releaseForkBacking(uint256 backingAttoRep) external onlyForkAuthority {
		require(frozen, 'Fork backing release unavailable');
		if (backingAttoRep != 0) repToken().safeTransfer(msg.sender, backingAttoRep);
	}

	function liquidationElapsed(uint96 id) external view returns (uint256) {
		return commitmentIndex.liquidationElapsed(id);
	}

	function takeoverRewardPaidAttoRep(uint96 id) external view returns (uint256) {
		(, uint256 paid) = commitmentIndex.liquidationStatus(id);
		return paid;
	}

	function liquidationStarted(uint96 id) public view returns (uint48 started) {
		return commitmentIndex.liquidationStarted(id);
	}

	// Unclaimed auction position installation and bid claims
	event UnclaimedAuctionPositionInstalled(address indexed adapter, uint96 indexed positionId, uint256 lots, uint256 repPerLot, uint256 commitmentPerLot);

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
		_checkpoint(MaturedClaims.KeepPending);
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

	function _claimRepairAuctionBid(uint256 bidId) private returns (uint96) {
		return abi.decode(_invokeOperations(abi.encodeCall(SecurityPoolUnderwriterOperationsDelegate.claimBid, (bidId))), (uint96));
	}
}
