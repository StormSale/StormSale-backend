import { prisma } from '../config/prisma';

export const STROOPS_PER_XLM = BigInt(10000000);
const STROOPS_PER_XLM_NUM = 10000000;
const SAFE_FAST_XLM_LIMIT = 900000000; // 9e8 * 1e7 = 9e15 < Number.MAX_SAFE_INTEGER
const RATE_SCALE = 10000;
const RATE_DENOMINATOR = BigInt(100 * RATE_SCALE); // 1,000,000 (supports 0.0001% precision)
const ZERO_BIGINT = BigInt(0);

export function xlmToStroops(xlm: number | string): bigint {
  if (typeof xlm === 'number') {
    if (!Number.isFinite(xlm)) {
      throw new Error(`Invalid XLM decimal amount: ${String(xlm)}`);
    }
    if (Math.abs(xlm) <= SAFE_FAST_XLM_LIMIT) {
      return BigInt(Math.round(xlm * STROOPS_PER_XLM_NUM));
    }
    return xlmToStroops(xlm.toFixed(7));
  }

  const raw = xlm.trim();
  if (!/^-?\d+(\.\d+)?$/.test(raw)) {
    throw new Error(`Invalid XLM decimal amount: ${String(xlm)}`);
  }
  const negative = raw.startsWith('-');
  const unsigned = negative ? raw.slice(1) : raw;
  const dotIdx = unsigned.indexOf('.');
  if (dotIdx === -1) {
    const stroops = BigInt(unsigned) * STROOPS_PER_XLM;
    return negative ? -stroops : stroops;
  }
  const wholePart = unsigned.slice(0, dotIdx);
  const fracPart = unsigned.slice(dotIdx + 1);
  const paddedFrac = (fracPart + '0000000').slice(0, 7);
  const stroops = BigInt(wholePart) * STROOPS_PER_XLM + BigInt(paddedFrac);
  return negative ? -stroops : stroops;
}

export function stroopsToXlmString(stroops: bigint): string {
  const negative = stroops < ZERO_BIGINT;
  const abs = negative ? -stroops : stroops;
  const whole = abs / STROOPS_PER_XLM;
  const frac = (abs % STROOPS_PER_XLM).toString().padStart(7, '0');
  return `${negative ? '-' : ''}${whole.toString()}.${frac}`;
}

export function stroopsToXlm(stroops: bigint): number {
  return Number(stroops) / STROOPS_PER_XLM_NUM;
}

export interface RegisterReferralInput {
  recruiterAddress: string;
  childAddress: string;
  tier?: number;
  overrideRatePercent?: number;
  directCommissionRatePercent?: number;
}

export interface CalculateCommissionSplitInput {
  saleAmountXlm: number;
  totalCommissionRatePercent: number;
  sellingAffiliateAddress: string;
  recruiterAddress?: string;
  overrideRatePercent?: number;
}

export interface CommissionSplitResult {
  saleAmountXlm: number;
  saleAmountStroops: string;
  totalCommissionRatePercent: number;
  totalCommissionXlm: number;
  totalCommissionStroops: string;
  sellingAffiliateAddress: string;
  sellingAffiliateRatePercent: number;
  sellingAffiliateCommissionXlm: number;
  sellingAffiliateStroops: string;
  recruiterAddress: string | null;
  recruiterOverrideRatePercent: number;
  recruiterOverrideCommissionXlm: number;
  recruiterOverrideStroops: string;
  hasRecruiter: boolean;
  splitRatioLabel: string;
}

export interface BatchCommissionSplitResult {
  count: number;
  totalSaleStroops: string;
  totalCommissionStroops: string;
  totalDirectStroops: string;
  totalOverrideStroops: string;
  results: CommissionSplitResult[];
}

export class ReferralService {
  async registerReferral(data: RegisterReferralInput) {
    const recruiter = data.recruiterAddress.toLowerCase();
    const child = data.childAddress.toLowerCase();

    if (recruiter === child) {
      throw new Error("Affiliate cannot recruit themselves");
    }

    const existing = await prisma.referralRelation.findUnique({
      where: { childAddress: child }
    });

    if (existing) {
      throw new Error("Sub-affiliate is already recruited by " + existing.recruiterAddress);
    }

    return prisma.referralRelation.create({
      data: {
        recruiterAddress: recruiter,
        childAddress: child,
        tier: data.tier ?? 1,
        overrideRatePercent: data.overrideRatePercent ?? 2.0,
        directCommissionRatePercent: data.directCommissionRatePercent ?? 8.0,
        status: "active",
      }
    });
  }

  async getRecruiterTree(recruiterAddress: string) {
    const recruiter = recruiterAddress.toLowerCase();

    // 1. Fetch Tier 1 referrals
    const tier1 = await prisma.referralRelation.findMany({
      where: { recruiterAddress: recruiter }
    });

    // 2. Fetch Tier 2 referrals
    const childrenTree: Array<Record<string, unknown>> = [];
    let secondTierCount = 0;
    let totalSalesVolumeXlm = 0;
    let totalOverrideEarnedXlm = 0;

    for (const t1 of tier1) {
      totalSalesVolumeXlm += t1.salesVolumeXlm;
      totalOverrideEarnedXlm += t1.overrideEarnedXlm;

      const subRecruits = await prisma.referralRelation.findMany({
        where: { recruiterAddress: t1.childAddress }
      });
      secondTierCount += subRecruits.length;

      childrenTree.push({
        ...t1,
        children: subRecruits
      });
    }

    return {
      masterAddress: recruiter,
      directRecruitsCount: tier1.length,
      secondTierRecruitsCount: secondTierCount,
      totalSalesVolumeXlm,
      totalOverrideEarnedXlm,
      tree: childrenTree
    };
  }

  private computeSplitInternal(input: CalculateCommissionSplitInput) {
    const {
      saleAmountXlm,
      totalCommissionRatePercent,
      sellingAffiliateAddress,
      recruiterAddress,
      overrideRatePercent = 2.0
    } = input;

    const saleStroops = xlmToStroops(saleAmountXlm);
    const totalRateScaled = BigInt(Math.round(totalCommissionRatePercent * RATE_SCALE));
    const totalCommissionStroops = (saleStroops * totalRateScaled) / RATE_DENOMINATOR;

    const hasRecruiter = Boolean(recruiterAddress && recruiterAddress.trim().length > 0);

    let recruiterRate = 0;
    let sellingRate = totalCommissionRatePercent;
    let recruiterOverrideStroops = ZERO_BIGINT;
    let sellingAffiliateStroops = totalCommissionStroops;

    if (hasRecruiter) {
      recruiterRate = Math.min(overrideRatePercent, totalCommissionRatePercent);
      sellingRate = Math.max(0, Math.round((totalCommissionRatePercent - recruiterRate) * 10000) / 10000);
      const overrideRateScaled = BigInt(Math.round(recruiterRate * RATE_SCALE));
      const rawOverride = (saleStroops * overrideRateScaled) / RATE_DENOMINATOR;
      recruiterOverrideStroops = rawOverride > totalCommissionStroops ? totalCommissionStroops : rawOverride;
      // Direct stroops receives exact remainder so directStroops + overrideStroops === totalCommissionStroops
      sellingAffiliateStroops = totalCommissionStroops - recruiterOverrideStroops;
    }

    const splitRatioLabel = hasRecruiter
      ? `${Math.round((sellingRate / totalCommissionRatePercent) * 100)}% / ${Math.round((recruiterRate / totalCommissionRatePercent) * 100)}%`
      : '100% / 0%';

    const result: CommissionSplitResult = {
      saleAmountXlm,
      saleAmountStroops: saleStroops.toString(),
      totalCommissionRatePercent,
      totalCommissionXlm: stroopsToXlm(totalCommissionStroops),
      totalCommissionStroops: totalCommissionStroops.toString(),
      sellingAffiliateAddress: sellingAffiliateAddress.toLowerCase(),
      sellingAffiliateRatePercent: sellingRate,
      sellingAffiliateCommissionXlm: stroopsToXlm(sellingAffiliateStroops),
      sellingAffiliateStroops: sellingAffiliateStroops.toString(),
      recruiterAddress: recruiterAddress ? recruiterAddress.toLowerCase() : null,
      recruiterOverrideRatePercent: recruiterRate,
      recruiterOverrideCommissionXlm: stroopsToXlm(recruiterOverrideStroops),
      recruiterOverrideStroops: recruiterOverrideStroops.toString(),
      hasRecruiter,
      splitRatioLabel
    };

    return {
      result,
      saleStroops,
      totalCommissionStroops,
      sellingAffiliateStroops,
      recruiterOverrideStroops
    };
  }

  calculateCommissionSplit(input: CalculateCommissionSplitInput): CommissionSplitResult {
    return this.computeSplitInternal(input).result;
  }

  calculateBatchCommissionSplit(items: CalculateCommissionSplitInput[]): BatchCommissionSplitResult {
    let totalSaleStroops = ZERO_BIGINT;
    let totalCommissionStroops = ZERO_BIGINT;
    let totalDirectStroops = ZERO_BIGINT;
    let totalOverrideStroops = ZERO_BIGINT;

    const results: CommissionSplitResult[] = new Array(items.length);

    for (let i = 0; i < items.length; i++) {
      const computed = this.computeSplitInternal(items[i]);
      results[i] = computed.result;
      totalSaleStroops += computed.saleStroops;
      totalCommissionStroops += computed.totalCommissionStroops;
      totalDirectStroops += computed.sellingAffiliateStroops;
      totalOverrideStroops += computed.recruiterOverrideStroops;
    }

    return {
      count: results.length,
      totalSaleStroops: totalSaleStroops.toString(),
      totalCommissionStroops: totalCommissionStroops.toString(),
      totalDirectStroops: totalDirectStroops.toString(),
      totalOverrideStroops: totalOverrideStroops.toString(),
      results
    };
  }

  async recordSale(childAddress: string, saleAmountXlm: number, overrideEarnedXlm: number) {
    const child = childAddress.toLowerCase();
    const relation = await prisma.referralRelation.findUnique({
      where: { childAddress: child }
    });

    if (!relation) {
      return null;
    }

    return prisma.referralRelation.update({
      where: { id: relation.id },
      data: {
        salesVolumeXlm: relation.salesVolumeXlm + saleAmountXlm,
        overrideEarnedXlm: relation.overrideEarnedXlm + overrideEarnedXlm,
        salesCount: relation.salesCount + 1
      }
    });
  }
}
