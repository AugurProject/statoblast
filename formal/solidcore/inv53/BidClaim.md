# INV-53 and auction claim flags

The catalogue requires that “Replaying the canonical log history reconstructs the corresponding published state for each deployment.” On main `5959f91315e5e728f0c47dd977d31a09f52d297c` the scope of “corresponding” matters.

- `solidity/contracts/statoblast/securityPool/repair/SecurityPoolRepairAuction.sol` lines 29–38, 92 and 276–297 distinguish the refund flag from the claim flag. The first capital claim sets `bids[id].claimed`, emits `BidClaimed` and makes the flag readable through both `bids` and `bidPosition`.
- `solidity/ts/tests/eventReplay/eventReplayModel.ts` lines 29–36 and 759–803 omit the claim flag from `AuctionBidReplay`. The unscoped reducer handles submission and refund and ignores `BidClaimed`. Lines 870–880 explicitly skip auctions in relationship-scoped replay.
- [The projection theorem](BidClaim.lean) shows that the same per-bid record cannot decode both the before and after claim flags. The canonical event identity set changes. A different reducer could reconstruct the flag from the emitted event.

If the catalogue includes all public bid fields, the reference reducer is incomplete. If it covers only the fields listed in the replay model, the flag falls outside that scope and the remaining per-event correspondence proofs are still required. This is a distinction about the test oracle. It does not show lost funds or a missing contract event.

## Reducer reproduction

In a dependency-installed checkout at the stated main revision, run the following command from the root. It extends the unscoped auction fixture in `solidity/ts/tests/eventReplay/eventReplay.test.ts` lines 103–117 by one claim. These are synthetic inputs to the production test reducer, independent of the question of transaction reachability.

```bash
bun -e "
import { replayZoltarEvents } from './solidity/ts/tests/eventReplay/eventReplayModel.ts'
import assert from 'node:assert/strict'
const bidder='0x'+'11'.repeat(20), emitter='0x'+'22'.repeat(20)
const row=(eventName,args,index)=>({chainId:1n,blockNumber:BigInt(index+1),blockHash:'0x'+String(index+1).repeat(64),transactionHash:'0x'+String(index+4).repeat(64),transactionIndex:0,logIndex:0,emitter,eventName,args})
const rows=[
 row('RepairAuctionOpened',{closesAt:20n,lotAttoEth:5n,targetLots:3n,inventoryAttoRep:60n,conservativePrice:2n,minimumCollateralAttoRepPerLot:10n,maximumBidAttoRepPerLot:60n},0),
 row('BidSubmitted',{bidId:1n,bidder,lots:4n,minimumAttoRepPerLot:20n},1),
 row('RepairAuctionFinalized',{attoRepPerLot:20n,filledLots:3n,raisedAttoEth:15n,soldAttoRep:60n},2),
 row('BidSettled',{bidId:1n,bidder,filledLots:3n,refundAttoEth:5n},3)]
const claim=row('BidClaimed',{bidId:1n,bidder,filledLots:3n},4)
const before=replayZoltarEvents(rows),after=replayZoltarEvents([...rows,claim])
assert.equal(after.identities.size,5)
assert.deepEqual(before.auctionBids,after.auctionBids)
assert.equal('claimed' in after.auctionBids.get(emitter).get('1'),false)
console.log('PASS',after.identities.size,after.auctionBids.get(emitter).get('1'))
"
```
