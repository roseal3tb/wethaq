import { ShipmentContract } from './contract';
import { SupplyContract } from './supply/contract';
export { ShipmentContract } from './contract';
export { SupplyContract } from './supply/contract';
// GP1's WethaqShipment stays first, so it remains the default contract and its functions keep their plain names.
// GP2 functions are called as WethaqSupply:<function> (Implementation Plan P0-10).
export const contracts: unknown[] = [ShipmentContract, SupplyContract];
