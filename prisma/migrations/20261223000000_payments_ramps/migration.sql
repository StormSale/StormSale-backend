-- CreateEnum
CREATE TYPE "PaymentOrderStatus" AS ENUM ('PENDING', 'PAID', 'FULFILLING', 'AWAITING_TRUSTLINE', 'FULFILLED', 'FAILED', 'EXPIRED', 'REFUNDED');

-- CreateEnum
CREATE TYPE "RampKind" AS ENUM ('DEPOSIT', 'WITHDRAWAL');

-- CreateTable
CREATE TABLE "PaymentOrder" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'polar',
    "address" TEXT NOT NULL,
    "campaignId" INTEGER,
    "asset" TEXT NOT NULL,
    "usdCents" INTEGER NOT NULL,
    "assetAmount" TEXT NOT NULL,
    "rate" TEXT NOT NULL,
    "feeBps" INTEGER NOT NULL,
    "status" "PaymentOrderStatus" NOT NULL DEFAULT 'PENDING',
    "checkoutId" TEXT NOT NULL,
    "checkoutUrl" TEXT NOT NULL,
    "providerOrderId" TEXT,
    "memo" TEXT NOT NULL,
    "txHash" TEXT,
    "failureReason" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "paidAt" TIMESTAMP(3),
    "fulfilledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RampTransaction" (
    "id" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "anchorDomain" TEXT NOT NULL,
    "kind" "RampKind" NOT NULL,
    "assetCode" TEXT NOT NULL,
    "anchorTxId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'incomplete',
    "amountIn" TEXT,
    "amountOut" TEXT,
    "amountFee" TEXT,
    "quoteId" TEXT,
    "stellarTxId" TEXT,
    "externalTxId" TEXT,
    "moreInfoUrl" TEXT,
    "message" TEXT,
    "callbackToken" TEXT NOT NULL,
    "lastCallbackAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RampTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PaymentOrder_checkoutId_key" ON "PaymentOrder"("checkoutId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentOrder_providerOrderId_key" ON "PaymentOrder"("providerOrderId");

-- CreateIndex
CREATE INDEX "PaymentOrder_address_createdAt_idx" ON "PaymentOrder"("address", "createdAt");

-- CreateIndex
CREATE INDEX "PaymentOrder_status_idx" ON "PaymentOrder"("status");

-- CreateIndex
CREATE UNIQUE INDEX "RampTransaction_callbackToken_key" ON "RampTransaction"("callbackToken");

-- CreateIndex
CREATE INDEX "RampTransaction_address_createdAt_idx" ON "RampTransaction"("address", "createdAt");

-- CreateIndex
CREATE INDEX "RampTransaction_status_idx" ON "RampTransaction"("status");

-- CreateIndex
CREATE UNIQUE INDEX "RampTransaction_anchorDomain_anchorTxId_key" ON "RampTransaction"("anchorDomain", "anchorTxId");

