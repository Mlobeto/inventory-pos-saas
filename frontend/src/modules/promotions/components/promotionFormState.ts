import type { Promotion, PromotionDto, PromotionType } from '../api/promotionsApi';

export type ProductScope = 'ALL' | 'SELECTED';

export interface PromotionFormState {
  name: string;
  description: string;
  isActive: boolean;
  autoApply: boolean;
  type: PromotionType;
  targetPriceListId: string;
  percent: string;
  amount: string;
  buyQuantity: string;
  payQuantity: string;
  paymentMethodIds: string[];
  priceListIds: string[];
  productScope: ProductScope;
  productIds: string[];
  daysOfWeek: number[];
  startsAt: string;
  endsAt: string;
  minPurchaseAmount: string;
}

export const emptyPromotionForm: PromotionFormState = {
  name: '',
  description: '',
  isActive: true,
  autoApply: false,
  type: 'PRICE_LIST',
  targetPriceListId: '',
  percent: '',
  amount: '',
  buyQuantity: '',
  payQuantity: '',
  paymentMethodIds: [],
  priceListIds: [],
  productScope: 'ALL',
  productIds: [],
  daysOfWeek: [],
  startsAt: '',
  endsAt: '',
  minPurchaseAmount: '',
};

/** El backend guarda inicio/fin de día argentino; acá se vuelve a "YYYY-MM-DD" */
export function argDateInput(iso: string | null): string {
  if (!iso) return '';
  const shifted = new Date(new Date(iso).getTime() - 3 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

export function promotionToForm(promo: Promotion): PromotionFormState {
  return {
    name: promo.name,
    description: promo.description ?? '',
    isActive: promo.isActive,
    autoApply: promo.autoApply,
    type: promo.type,
    targetPriceListId: promo.targetPriceListId ?? '',
    percent: promo.percent != null ? String(parseFloat(promo.percent)) : '',
    amount: promo.amount != null ? String(parseFloat(promo.amount)) : '',
    buyQuantity: promo.buyQuantity != null ? String(promo.buyQuantity) : '',
    payQuantity: promo.payQuantity != null ? String(promo.payQuantity) : '',
    paymentMethodIds: promo.paymentMethodIds,
    priceListIds: promo.priceListIds,
    productScope: promo.productIds.length > 0 ? 'SELECTED' : 'ALL',
    productIds: promo.productIds,
    daysOfWeek: promo.daysOfWeek,
    startsAt: argDateInput(promo.startsAt),
    endsAt: argDateInput(promo.endsAt),
    minPurchaseAmount:
      promo.minPurchaseAmount != null ? String(parseFloat(promo.minPurchaseAmount)) : '',
  };
}

/** Mismas reglas que valida el backend, para avisar antes de mandar */
export function validatePromotionForm(form: PromotionFormState): string | null {
  if (!form.name.trim()) return 'Ponele un nombre a la promoción';

  if (form.type === 'PRICE_LIST' && !form.targetPriceListId) {
    return 'Elegí la lista de precios que se va a cobrar';
  }

  if (form.type === 'PERCENT_OFF') {
    const percent = parseFloat(form.percent);
    if (!percent || percent <= 0 || percent > 100) {
      return 'El porcentaje debe estar entre 0 y 100';
    }
  }

  if (form.type === 'AMOUNT_OFF') {
    const amount = parseFloat(form.amount);
    if (!amount || amount <= 0) return 'El monto de descuento debe ser mayor a 0';
  }

  if (form.type === 'BUY_X_PAY_Y') {
    const buy = parseInt(form.buyQuantity, 10);
    const pay = parseInt(form.payQuantity, 10);
    if (!pay || pay < 1) return 'La cantidad que se paga debe ser 1 o más';
    if (!buy || buy <= pay) return 'La cantidad que se lleva debe ser mayor a la que se paga';
  }

  if (form.productScope === 'SELECTED' && form.productIds.length === 0) {
    return 'Elegí al menos un producto o dejá la promo para todos';
  }

  if (form.startsAt && form.endsAt && form.startsAt > form.endsAt) {
    return 'La fecha de inicio no puede ser posterior a la de fin';
  }

  return null;
}

export function formToDto(form: PromotionFormState): PromotionDto {
  const num = (value: string) => {
    const parsed = parseFloat(value);
    return Number.isNaN(parsed) ? null : parsed;
  };

  return {
    name: form.name.trim(),
    description: form.description.trim() || null,
    type: form.type,
    isActive: form.isActive,
    autoApply: form.autoApply,
    targetPriceListId: form.type === 'PRICE_LIST' ? form.targetPriceListId : null,
    percent: form.type === 'PERCENT_OFF' ? num(form.percent) : null,
    amount: form.type === 'AMOUNT_OFF' ? num(form.amount) : null,
    buyQuantity: form.type === 'BUY_X_PAY_Y' ? num(form.buyQuantity) : null,
    payQuantity: form.type === 'BUY_X_PAY_Y' ? num(form.payQuantity) : null,
    paymentMethodIds: form.paymentMethodIds,
    priceListIds: form.priceListIds,
    productIds: form.productScope === 'SELECTED' ? form.productIds : [],
    daysOfWeek: form.daysOfWeek,
    startsAt: form.startsAt || null,
    endsAt: form.endsAt || null,
    minPurchaseAmount: num(form.minPurchaseAmount),
  };
}
