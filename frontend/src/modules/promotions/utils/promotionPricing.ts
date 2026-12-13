/**
 * Motor de cálculo de promociones.
 *
 * Copia fiel de backend/src/modules/promotions/promotion.pricing.ts: la caja tiene que
 * mostrar exactamente los mismos números que después va a recalcular el servidor.
 * Si cambia una regla, hay que cambiar los dos archivos.
 */

export type PromotionType = 'PRICE_LIST' | 'PERCENT_OFF' | 'BUY_X_PAY_Y' | 'AMOUNT_OFF';

/** Código de la lista de precios de los ítems ocasionales (nunca llevan promo). */
export const MISC_PRICE_LIST_CODE = 'MISC';

/** Crédito por devolución: no es plata nueva, no se cuenta como medio de pago de la promo. */
export const EXCHANGE_CREDIT_CODE = 'EXCHANGE_CREDIT';

/** Argentina no tiene horario de verano, así que el offset es fijo. */
const ARGENTINA_UTC_OFFSET = '-03:00';

export interface PromotionRules {
  type: PromotionType;
  isActive: boolean;
  /** PRICE_LIST: lista cuyo precio se cobra */
  targetPriceListId?: string | null;
  /** Código de esa lista, para el snapshot del detalle de venta */
  targetPriceListCode?: string | null;
  percent?: number | null;
  amount?: number | null;
  buyQuantity?: number | null;
  payQuantity?: number | null;
  paymentMethodIds?: string[];
  priceListIds?: string[];
  productIds?: string[];
  daysOfWeek?: number[];
  startsAt?: Date | null;
  endsAt?: Date | null;
  minPurchaseAmount?: number | null;
}

export interface PricingItem {
  productId: string;
  quantity: number;
  /** Precio de la lista base, antes de la promo */
  unitPrice: number;
  /** Precio del producto en cada lista, indexado por id de lista */
  pricesByPriceList?: Record<string, number>;
  appliedPriceListCode?: string | null;
  customName?: string | null;
  discountAmount?: number;
  /**
   * false cuando el precio base no salió del catálogo. Sin un precio de lista confiable
   * no se puede descontar sobre él, porque el precio recibido ya podría venir con promo.
   */
  promotable?: boolean;
}

export interface PromotionLine {
  unitPrice: number;
  /** Precio de lista previo a la promo; null cuando la línea no llevó promo */
  listUnitPrice: number | null;
  /** Descuento extra de la línea (unidades gratis de BUY_X_PAY_Y) */
  lineDiscount: number;
  appliedPriceListCode: string | null;
  applied: boolean;
}

export interface PromotionOutcome {
  lines: PromotionLine[];
  /** Descuento a nivel venta (AMOUNT_OFF) */
  orderDiscount: number;
  /** Ahorro total del cliente por la promo */
  savings: number;
}

export interface EligibilityContext {
  now: Date;
  /** Lista de precios con la que se armó el carrito */
  basePriceListId?: string | null;
  /** Subtotal a precio de lista, antes de la promo */
  baseSubtotal: number;
}

export interface EligibilityResult {
  ok: boolean;
  reason?: string;
}

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function fmtAmount(value: number): string {
  return `$${round2(value).toLocaleString('es-AR', { minimumFractionDigits: 2 })}`;
}

/** Día de la semana en hora de Argentina. 0 = domingo. */
export function argentinaDayOfWeek(date: Date): number {
  const shifted = new Date(date.getTime() - 3 * 60 * 60 * 1000);
  return shifted.getUTCDay();
}

/** "2026-12-12" → 2026-12-12T00:00:00.000-03:00 */
export function argentinaStartOfDay(isoDate: string): Date {
  return new Date(`${isoDate}T00:00:00.000${ARGENTINA_UTC_OFFSET}`);
}

/** "2026-12-12" → 2026-12-12T23:59:59.999-03:00 */
export function argentinaEndOfDay(isoDate: string): Date {
  return new Date(`${isoDate}T23:59:59.999${ARGENTINA_UTC_OFFSET}`);
}

export function isPromotionEligible(
  promo: PromotionRules,
  ctx: EligibilityContext,
): EligibilityResult {
  if (!promo.isActive) {
    return { ok: false, reason: 'La promoción está desactivada' };
  }

  if (promo.startsAt && ctx.now.getTime() < promo.startsAt.getTime()) {
    return { ok: false, reason: 'La promoción todavía no comenzó' };
  }

  if (promo.endsAt && ctx.now.getTime() > promo.endsAt.getTime()) {
    return { ok: false, reason: 'La promoción ya venció' };
  }

  const days = promo.daysOfWeek ?? [];
  if (days.length > 0 && !days.includes(argentinaDayOfWeek(ctx.now))) {
    return { ok: false, reason: 'La promoción no está disponible hoy' };
  }

  const priceLists = promo.priceListIds ?? [];
  if (priceLists.length > 0) {
    if (!ctx.basePriceListId || !priceLists.includes(ctx.basePriceListId)) {
      return { ok: false, reason: 'La promoción no aplica a la lista de precios seleccionada' };
    }
  }

  if (promo.minPurchaseAmount != null && ctx.baseSubtotal < promo.minPurchaseAmount - 0.005) {
    return {
      ok: false,
      reason: `La promoción requiere una compra mínima de ${fmtAmount(promo.minPurchaseAmount)}`,
    };
  }

  return { ok: true };
}

/**
 * Los medios con los que se cobra tienen que estar habilitados en la promo.
 * El crédito por devolución se ignora porque no es una forma de cobro elegida.
 */
export function paymentsAllowed(
  promo: PromotionRules,
  payments: Array<{ id: string; code?: string | null }>,
): EligibilityResult {
  const allowed = promo.paymentMethodIds ?? [];
  if (allowed.length === 0) return { ok: true };

  const rejected = payments.filter(
    (p) => p.code !== EXCHANGE_CREDIT_CODE && !allowed.includes(p.id),
  );

  if (rejected.length > 0) {
    return { ok: false, reason: 'La promoción no se puede usar con esa forma de pago' };
  }

  return { ok: true };
}

/** Los ítems ocasionales y los productos fuera del alcance nunca llevan promo. */
function isPromotable(promo: PromotionRules, item: PricingItem): boolean {
  if (item.promotable === false) return false;
  if (item.customName && item.customName.trim() !== '') return false;
  if (item.appliedPriceListCode === MISC_PRICE_LIST_CODE) return false;

  const products = promo.productIds ?? [];
  if (products.length > 0 && !products.includes(item.productId)) return false;

  return true;
}

function untouched(item: PricingItem): PromotionLine {
  return {
    unitPrice: round2(item.unitPrice),
    listUnitPrice: null,
    lineDiscount: 0,
    appliedPriceListCode: item.appliedPriceListCode ?? null,
    applied: false,
  };
}

export function applyPromotion(
  promo: PromotionRules,
  items: PricingItem[],
  _basePriceListId?: string | null,
): PromotionOutcome {
  const lines: PromotionLine[] = items.map((item) => {
    const base = round2(item.unitPrice);

    if (!isPromotable(promo, item)) return untouched(item);

    switch (promo.type) {
      case 'PRICE_LIST': {
        const targetId = promo.targetPriceListId;
        const target = targetId ? item.pricesByPriceList?.[targetId] : undefined;

        // Sin precio cargado en la lista destino se respeta el precio base.
        if (target == null || target <= 0) return untouched(item);

        // La promo nunca puede encarecer la venta.
        const unitPrice = round2(Math.min(base, target));
        if (unitPrice >= base - 0.005) return untouched(item);

        return {
          unitPrice,
          listUnitPrice: base,
          lineDiscount: 0,
          appliedPriceListCode: promo.targetPriceListCode ?? item.appliedPriceListCode ?? null,
          applied: true,
        };
      }

      case 'PERCENT_OFF': {
        const percent = promo.percent ?? 0;
        if (percent <= 0) return untouched(item);

        const unitPrice = round2(base * (1 - percent / 100));
        if (unitPrice >= base - 0.005) return untouched(item);

        return {
          unitPrice,
          listUnitPrice: base,
          lineDiscount: 0,
          appliedPriceListCode: item.appliedPriceListCode ?? null,
          applied: true,
        };
      }

      case 'BUY_X_PAY_Y': {
        const buy = promo.buyQuantity ?? 0;
        const pay = promo.payQuantity ?? 0;
        if (buy <= pay || pay < 1) return untouched(item);

        const freeUnits = Math.floor(item.quantity / buy) * (buy - pay);
        if (freeUnits <= 0) return untouched(item);

        return {
          unitPrice: base,
          listUnitPrice: base,
          lineDiscount: round2(freeUnits * base),
          appliedPriceListCode: item.appliedPriceListCode ?? null,
          applied: true,
        };
      }

      // AMOUNT_OFF descuenta sobre el total, las líneas no cambian.
      case 'AMOUNT_OFF':
      default:
        return untouched(item);
    }
  });

  let orderDiscount = 0;

  if (promo.type === 'AMOUNT_OFF') {
    const amount = promo.amount ?? 0;
    const reachedSubtotal = items.reduce((acc, item) => {
      if (!isPromotable(promo, item)) return acc;
      const lineTotal = item.quantity * round2(item.unitPrice) - (item.discountAmount ?? 0);
      return acc + Math.max(0, lineTotal);
    }, 0);

    orderDiscount = round2(Math.min(Math.max(amount, 0), round2(reachedSubtotal)));
  }

  const lineSavings = lines.reduce((acc, line, index) => {
    if (!line.applied) return acc;
    const base = line.listUnitPrice ?? line.unitPrice;
    const perUnit = round2(base - line.unitPrice) * items[index].quantity;
    return acc + perUnit + line.lineDiscount;
  }, 0);

  return {
    lines,
    orderDiscount,
    savings: round2(lineSavings + orderDiscount),
  };
}
