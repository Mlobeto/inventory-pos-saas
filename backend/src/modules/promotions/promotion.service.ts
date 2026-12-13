import { Prisma } from '@prisma/client';
import { AppError } from '../../core/errors/AppError';
import {
  applyPromotion,
  isPromotionEligible,
  paymentsAllowed,
  round2,
  MISC_PRICE_LIST_CODE,
  type PricingItem,
  type PromotionRules,
} from './promotion.pricing';

/** Cliente de Prisma o transacción: el servicio se usa dentro del $transaction de la venta. */
type Db = Prisma.TransactionClient;

export interface PromotionSaleItem {
  productId: string;
  quantity: number;
  unitPrice: number;
  discountAmount?: number;
  appliedPriceListCode: string;
  customName?: string;
}

export interface ResolvedPromotionItem {
  unitPrice: number;
  discountAmount: number;
  appliedPriceListCode: string;
  listUnitPrice: number | null;
}

export interface ResolvedPromotion {
  promotionId: string;
  promotionName: string;
  /** Ahorro total del cliente */
  savings: number;
  /** Descuento a nivel venta (AMOUNT_OFF) */
  orderDiscount: number;
  items: ResolvedPromotionItem[];
  /** Subtotal recalculado en el servidor */
  subtotal: number;
}

interface ResolveParams {
  tenantId: string;
  promotionId: string;
  basePriceListId?: string;
  items: PromotionSaleItem[];
  paymentMethodIds: string[];
  now?: Date;
}

function isMiscItem(item: PromotionSaleItem): boolean {
  return (
    item.appliedPriceListCode === MISC_PRICE_LIST_CODE ||
    (item.customName != null && item.customName.trim() !== '')
  );
}

/**
 * Recalcula los precios de la venta aplicando la promoción, sin confiar en el frontend.
 *
 * El precio base de cada ítem sale de ProductPrice para la lista base, no del unitPrice
 * que llegó en el request: así una promo porcentual no se puede aplicar dos veces.
 */
export async function resolveSalePromotion(
  db: Db,
  params: ResolveParams,
): Promise<ResolvedPromotion> {
  const { tenantId, promotionId, items, paymentMethodIds } = params;
  const now = params.now ?? new Date();

  const promo = await db.promotion.findFirst({
    where: { id: promotionId, tenantId, isActive: true, deletedAt: null },
    include: { targetPriceList: { select: { id: true, code: true } } },
  });
  if (!promo) throw AppError.validation('La promoción no existe o no está activa');

  // Lista base: la que mandó la caja o, si no vino, la de los ítems del carrito
  let basePriceListId = params.basePriceListId ?? null;
  if (!basePriceListId) {
    const baseCode = items.find((i) => !isMiscItem(i))?.appliedPriceListCode;
    if (baseCode) {
      const baseList = await db.paymentMethod.findFirst({
        where: { tenantId, code: baseCode, isPriceTier: true },
        select: { id: true },
      });
      basePriceListId = baseList?.id ?? null;
    }
  } else {
    const baseList = await db.paymentMethod.findFirst({
      where: { id: basePriceListId, tenantId, isPriceTier: true },
      select: { id: true },
    });
    if (!baseList) throw AppError.validation('La lista de precios de la venta no existe');
  }

  // Precios de catálogo de los productos del carrito, por lista
  const productIds = [...new Set(items.filter((i) => !isMiscItem(i)).map((i) => i.productId))];
  const productPrices = productIds.length
    ? await db.productPrice.findMany({
        where: { tenantId, productId: { in: productIds } },
        select: { productId: true, paymentMethodId: true, price: true },
      })
    : [];

  const pricesByProduct = new Map<string, Record<string, number>>();
  for (const row of productPrices) {
    const prices = pricesByProduct.get(row.productId) ?? {};
    prices[row.paymentMethodId] = Number(row.price);
    pricesByProduct.set(row.productId, prices);
  }

  const pricingItems: PricingItem[] = items.map((item) => {
    const prices = pricesByProduct.get(item.productId) ?? {};
    const catalogBase = basePriceListId ? prices[basePriceListId] : undefined;
    const hasCatalogBase = catalogBase != null && catalogBase > 0;

    // Los ocasionales y los productos sin precio en la lista base conservan el precio
    // enviado, y en ese caso quedan fuera de la promo para no descontar dos veces.
    const base = isMiscItem(item) || !hasCatalogBase ? item.unitPrice : catalogBase!;

    return {
      productId: item.productId,
      quantity: item.quantity,
      unitPrice: round2(base),
      pricesByPriceList: prices,
      appliedPriceListCode: item.appliedPriceListCode,
      customName: item.customName,
      discountAmount: item.discountAmount ?? 0,
      promotable: hasCatalogBase,
    };
  });

  const rules: PromotionRules = {
    type: promo.type,
    isActive: promo.isActive,
    targetPriceListId: promo.targetPriceListId,
    targetPriceListCode: promo.targetPriceList?.code ?? null,
    percent: promo.percent != null ? Number(promo.percent) : null,
    amount: promo.amount != null ? Number(promo.amount) : null,
    buyQuantity: promo.buyQuantity,
    payQuantity: promo.payQuantity,
    paymentMethodIds: promo.paymentMethodIds,
    priceListIds: promo.priceListIds,
    productIds: promo.productIds,
    daysOfWeek: promo.daysOfWeek,
    startsAt: promo.startsAt,
    endsAt: promo.endsAt,
    minPurchaseAmount: promo.minPurchaseAmount != null ? Number(promo.minPurchaseAmount) : null,
  };

  const baseSubtotal = round2(
    pricingItems.reduce(
      (acc, i) => acc + i.quantity * i.unitPrice - (i.discountAmount ?? 0),
      0,
    ),
  );

  const eligible = isPromotionEligible(rules, { now, basePriceListId, baseSubtotal });
  if (!eligible.ok) throw AppError.validation(eligible.reason ?? 'La promoción no es aplicable');

  const methods = paymentMethodIds.length
    ? await db.paymentMethod.findMany({
        where: { id: { in: [...new Set(paymentMethodIds)] }, tenantId },
        select: { id: true, code: true },
      })
    : [];

  const allowed = paymentsAllowed(rules, methods);
  if (!allowed.ok) throw AppError.validation(allowed.reason ?? 'Forma de pago no habilitada');

  const outcome = applyPromotion(rules, pricingItems, basePriceListId);

  const resolvedItems: ResolvedPromotionItem[] = outcome.lines.map((line, index) => {
    const item = items[index];
    return {
      unitPrice: line.unitPrice,
      // En las líneas con promo el descuento lo define la promo; el resto mantiene el manual
      discountAmount: line.applied ? line.lineDiscount : round2(item.discountAmount ?? 0),
      appliedPriceListCode: line.appliedPriceListCode ?? item.appliedPriceListCode,
      listUnitPrice: line.listUnitPrice,
    };
  });

  const subtotal = round2(
    resolvedItems.reduce(
      (acc, item, index) => acc + items[index].quantity * item.unitPrice - item.discountAmount,
      0,
    ),
  );

  return {
    promotionId: promo.id,
    promotionName: promo.name,
    savings: outcome.savings,
    orderDiscount: outcome.orderDiscount,
    items: resolvedItems,
    subtotal,
  };
}
