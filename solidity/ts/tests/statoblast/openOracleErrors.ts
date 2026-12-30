import { keccak256, toHex } from '@zoltar/core-shared/evm/ethereum'

/** The text a failed call carries when OpenOracle reverts with this argument-free custom error. */
export const openOracleError = (name: 'AddressCannotBeZero' | 'AlreadySettled' | 'SettleTooEarly') => `custom error ${keccak256(toHex(`${name}()`)).slice(0, 10)}`
