import apiClient from '@/core/api/apiClient';
import type { PromotionRules, PromotionType } from '../utils/promotionPricing';

export type { PromotionType };

export interface Promotion {
  id: string;
  name: string;
  description: string | null;
  type: PromotionType;
  isActive: boolean;
  autoApply: boolean;
  targetPriceListId: string | null;
  targetPriceList: { id: string; code: string; name: string } | null;
  percent: string | null;
  amount: string | null;
  buyQuantity: number | null;
  payQuantity: number | null;
  paymentMethodIds: string[];
  priceListIds: string[];
  productIds: string[];
  daysOfWeek: number[];
  startsAt: string | null;
  endsAt: string | null;
  minPurchaseAmount: string | null;
  createdAt: string;
}

export interface PromotionDto {
  name: string;
  description?: string | null;
  type: PromotionType;
  isActive?: boolean;
  autoApply?: boolean;
  targetPriceListId?: string | null;
  percent?: number | null;
  amount?: number | null;
  buyQuantity?: number | null;
  payQuantity?: number | null;
  paymentMethodIds?: string[];
  priceListIds?: string[];
  productIds?: string[];
  daysOfWeek?: number[];
  /** Formato YYYY-MM-DD: el backend lo guarda como inicio/fin de día argentino */
  startsAt?: string | null;
  endsAt?: string | null;
  minPurchaseAmount?: number | null;
}

export const PROMOTION_TYPE_LABELS: Record<PromotionType, string> = {
  PRICE_LIST: 'Precio de otra lista',
  PERCENT_OFF: 'Porcentaje de descuento',
  BUY_X_PAY_Y: 'Llevá X pagá Y',
  AMOUNT_OFF: 'Monto fijo sobre el total',
};

export const DAY_LABELS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

/** Resumen corto del efecto, para la tabla y el selector de la caja */
export function promotionEffectLabel(promo: Promotion): string {
  switch (promo.type) {
    case 'PRICE_LIST':
      return promo.targetPriceList
        ? `Precio ${priceTierName(promo.targetPriceList.code, promo.targetPriceList.name)}`
        : 'Precio de otra lista';
    case 'PERCENT_OFF':
      return `${fmtNumber(promo.percent)}% off`;
    case 'BUY_X_PAY_Y':
      return `${promo.buyQuantity ?? '?'}x${promo.payQuantity ?? '?'}`;
    case 'AMOUNT_OFF':
      return `$${fmtNumber(promo.amount)} off`;
    default:
      return '';
  }
}

function priceTierName(code: string, name: string): string {
  if (code === 'CASH') return 'Público Efectivo';
  if (code === 'PUBLIC') return 'Público Otros';
  return name;
}

function fmtNumber(value: string | null): string {
  if (value == null) return '0';
  const num = parseFloat(value);
  return Number.isInteger(num)
    ? num.toLocaleString('es-AR')
    : num.toLocaleString('es-AR', { minimumFractionDigits: 2 });
}

/** Pasa la promo de la API al formato que entiende el motor de cálculo */
export function toPromotionRules(promo: Promotion): PromotionRules {
  return {
    type: promo.type,
    isActive: promo.isActive,
    targetPriceListId: promo.targetPriceListId,
    targetPriceListCode: promo.targetPriceList?.code ?? null,
    percent: promo.percent != null ? parseFloat(promo.percent) : null,
    amount: promo.amount != null ? parseFloat(promo.amount) : null,
    buyQuantity: promo.buyQuantity,
    payQuantity: promo.payQuantity,
    paymentMethodIds: promo.paymentMethodIds,
    priceListIds: promo.priceListIds,
    productIds: promo.productIds,
    daysOfWeek: promo.daysOfWeek,
    startsAt: promo.startsAt ? new Date(promo.startsAt) : null,
    endsAt: promo.endsAt ? new Date(promo.endsAt) : null,
    minPurchaseAmount: promo.minPurchaseAmount != null ? parseFloat(promo.minPurchaseAmount) : null,
  };
}

export async function getPromotions(): Promise<Promotion[]> {
  const res = await apiClient.get('/api/promotions');
  return res.data.data ?? [];
}

/** Promos activas y vigentes por fecha y día, para la caja */
export async function getAvailablePromotions(): Promise<Promotion[]> {
  const res = await apiClient.get('/api/promotions/available');
  return res.data.data ?? [];
}

export async function getPromotion(id: string): Promise<Promotion> {
  const res = await apiClient.get(`/api/promotions/${id}`);
  return res.data.data;
}

export async function createPromotion(dto: PromotionDto): Promise<Promotion> {
  const res = await apiClient.post('/api/promotions', dto);
  return res.data.data;
}

export async function updatePromotion(id: string, dto: Partial<PromotionDto>): Promise<Promotion> {
  const res = await apiClient.patch(`/api/promotions/${id}`, dto);
  return res.data.data;
}

export async function deletePromotion(id: string): Promise<void> {
  await apiClient.delete(`/api/promotions/${id}`);
}
