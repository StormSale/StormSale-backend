/**
 * Two-tier commission split, computed with integer math in stroops and basis
 * points (the same units the contract uses) so results never drift.
 * Pure function: no I/O.
 */

export const STROOPS_PER_XLM = 10_000_000n;
const MAX_BPS = 10_000n;

export interface CommissionSplitInput {
  saleAmountXlm: number;
  totalCommissionRatePercent: number;
  sellingAffiliateAddress: string;
  recruiterAddress?: string;
  overrideRatePercent?: number;
}

export const percentToBps = (percent: number) => BigInt(Math.round(percent * 100));
export const xlmToStroops = (xlm: number) => BigInt(Math.round(xlm * Number(STROOPS_PER_XLM)));
const stroopsToXlm = (stroops: bigint) => Number(stroops) / Number(STROOPS_PER_XLM);
const bpsToPercent = (bps: bigint) => Number(bps) / 100;

export function calculateCommissionSplit(input: CommissionSplitInput) {
  const saleStroops = xlmToStroops(input.saleAmountXlm);
  const totalBps = percentToBps(input.totalCommissionRatePercent);
  const hasRecruiter = Boolean(input.recruiterAddress);

  // Contract semantics: floor(amount * rate / 10_000)
  const totalStroops = (saleStroops * totalBps) / MAX_BPS;

  // The recruiter override is carved out of the commission pool and can never exceed it.
  const overrideBps = hasRecruiter
    ? (() => {
        const requested = percentToBps(input.overrideRatePercent ?? 2);
        return requested > totalBps ? totalBps : requested;
      })()
    : 0n;
  const recruiterStroops = (() => {
    const raw = (saleStroops * overrideBps) / MAX_BPS;
    return raw > totalStroops ? totalStroops : raw;
  })();
  const sellerStroops = totalStroops - recruiterStroops;
  const sellerBps = totalBps - overrideBps;

  const share = (part: bigint) => (totalStroops === 0n ? 0 : Math.round((Number(part) / Number(totalStroops)) * 100));

  return {
    saleAmountXlm: stroopsToXlm(saleStroops),
    totalCommissionRatePercent: bpsToPercent(totalBps),
    totalCommissionXlm: stroopsToXlm(totalStroops),
    totalCommissionStroops: totalStroops.toString(),
    sellingAffiliateAddress: input.sellingAffiliateAddress,
    sellingAffiliateRatePercent: bpsToPercent(sellerBps),
    sellingAffiliateCommissionXlm: stroopsToXlm(sellerStroops),
    sellingAffiliateStroops: sellerStroops.toString(),
    recruiterAddress: input.recruiterAddress ?? null,
    recruiterOverrideRatePercent: bpsToPercent(overrideBps),
    recruiterOverrideCommissionXlm: stroopsToXlm(recruiterStroops),
    recruiterOverrideStroops: recruiterStroops.toString(),
    overrideCapped: hasRecruiter && percentToBps(input.overrideRatePercent ?? 2) > totalBps,
    hasRecruiter,
    splitRatioLabel: hasRecruiter ? `${share(sellerStroops)}% / ${share(recruiterStroops)}%` : '100% / 0%',
  };
}
