import { BadgePercent, Layers, Package, Wallet } from 'lucide-react';
import { getPriceTierLabel, type PaymentMethod } from '@/modules/payment-methods/api/paymentMethodsApi';
import { PROMOTION_TYPE_LABELS, type PromotionType } from '../api/promotionsApi';
import type { PromotionFormState } from './promotionFormState';

const TYPE_CARDS: Array<{
  type: PromotionType;
  icon: React.ElementType;
  hint: string;
}> = [
  {
    type: 'PRICE_LIST',
    icon: Layers,
    hint: 'Cobrá con el precio de otra lista, por ejemplo transferencia al precio de efectivo',
  },
  { type: 'PERCENT_OFF', icon: BadgePercent, hint: 'Un porcentaje menos sobre el precio de lista' },
  { type: 'BUY_X_PAY_Y', icon: Package, hint: 'Lleva 3 y paga 2, por producto' },
  { type: 'AMOUNT_OFF', icon: Wallet, hint: 'Un monto fijo menos sobre el total de la venta' },
];

interface Props {
  form: PromotionFormState;
  priceTiers: PaymentMethod[];
  onChange: (patch: Partial<PromotionFormState>) => void;
}

export function PromotionTypePicker({ form, priceTiers, onChange }: Props) {
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {TYPE_CARDS.map(({ type, icon: Icon, hint }) => {
          const selected = form.type === type;
          return (
            <button
              key={type}
              type="button"
              onClick={() => onChange({ type })}
              className={`flex gap-2 text-left p-3 rounded-lg border transition-colors ${
                selected
                  ? 'border-brand-500 bg-brand-50 ring-1 ring-brand-500'
                  : 'border-gray-200 hover:border-brand-300 hover:bg-gray-50'
              }`}
            >
              <Icon
                className={`h-4 w-4 mt-0.5 flex-shrink-0 ${
                  selected ? 'text-brand-600' : 'text-gray-400'
                }`}
              />
              <div className="min-w-0">
                <p
                  className={`text-sm font-medium ${
                    selected ? 'text-brand-900' : 'text-gray-800'
                  }`}
                >
                  {PROMOTION_TYPE_LABELS[type]}
                </p>
                <p className="text-xs text-gray-500 mt-0.5 leading-snug">{hint}</p>
              </div>
            </button>
          );
        })}
      </div>

      {/* Campo del efecto según el tipo elegido */}
      {form.type === 'PRICE_LIST' && (
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            Lista de precios a cobrar *
          </label>
          <select
            value={form.targetPriceListId}
            onChange={(e) => onChange({ targetPriceListId: e.target.value })}
            className="block w-full border border-gray-300 rounded-md px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand-500"
          >
            <option value="">Seleccionar...</option>
            {priceTiers.map((tier) => (
              <option key={tier.id} value={tier.id}>
                {getPriceTierLabel(tier)}
              </option>
            ))}
          </select>
          <p className="text-xs text-gray-400 mt-1">
            El precio nunca sube: si el de esta lista es más alto, queda el precio original.
          </p>
        </div>
      )}

      {form.type === 'PERCENT_OFF' && (
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            Porcentaje de descuento *
          </label>
          <div className="relative w-32">
            <input
              type="number"
              min="0.01"
              max="100"
              step="0.01"
              value={form.percent}
              onChange={(e) => onChange({ percent: e.target.value })}
              placeholder="10"
              className="w-full pr-7 pl-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
            />
            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm pointer-events-none">
              %
            </span>
          </div>
        </div>
      )}

      {form.type === 'BUY_X_PAY_Y' && (
        <div className="flex items-end gap-3">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Lleva *</label>
            <input
              type="number"
              min="2"
              step="1"
              value={form.buyQuantity}
              onChange={(e) => onChange({ buyQuantity: e.target.value })}
              placeholder="3"
              className="w-24 px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
            />
          </div>
          <span className="pb-2 text-gray-400 text-sm">y paga</span>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Paga *</label>
            <input
              type="number"
              min="1"
              step="1"
              value={form.payQuantity}
              onChange={(e) => onChange({ payQuantity: e.target.value })}
              placeholder="2"
              className="w-24 px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
            />
          </div>
        </div>
      )}

      {form.type === 'AMOUNT_OFF' && (
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            Monto de descuento *
          </label>
          <div className="relative w-40">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm pointer-events-none">
              $
            </span>
            <input
              type="number"
              min="0.01"
              step="0.01"
              value={form.amount}
              onChange={(e) => onChange({ amount: e.target.value })}
              placeholder="5000"
              className="w-full pl-7 pr-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
            />
          </div>
          <p className="text-xs text-gray-400 mt-1">
            Se descuenta del total, hasta el importe de los productos alcanzados.
          </p>
        </div>
      )}
    </div>
  );
}
