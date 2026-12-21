import { StrKey } from '@stellar/stellar-sdk';
import { z } from 'zod';

/**
 * Stellar addresses are stored and compared in their canonical StrKey form
 * (uppercase base32 with CRC16 checksum). Never lowercase them: a lowercased
 * StrKey is not accepted by the Stellar SDK or the contract.
 */
export const normalizeAddress = (value: string) => value.trim().toUpperCase();

export const isAccountAddress = (value: string) => StrKey.isValidEd25519PublicKey(value);
export const isContractAddress = (value: string) => StrKey.isValidContract(value);

/** A classic account (G...), checksum-verified. */
export const accountAddressSchema = z
  .string()
  .transform(normalizeAddress)
  .refine(isAccountAddress, { message: 'Invalid Stellar account address (expected a valid G... key)' });

/** A classic account (G...) or a contract account (C...), checksum-verified. */
export const accountOrContractAddressSchema = z
  .string()
  .transform(normalizeAddress)
  .refine((value) => isAccountAddress(value) || isContractAddress(value), {
    message: 'Invalid Stellar address (expected a valid G... account or C... contract)',
  });
