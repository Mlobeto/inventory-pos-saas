import {
  getPriceTierLabel,
  type PaymentMethod,
} from '@/modules/payment-methods/api/paymentMethodsApi';
import { DAY_LABELS } from '../api/promotionsApi';
import type { PromotionFormState } from './promotionFormState';

interface Props {
  form: PromotionFormState;
  /** Medios con los que se cobra de verdad (sin listas de precio ni crédito por cambio) */
  collectMethods: PaymentMethod[];
  priceTiers: PaymentMethod[];
  onChange: (patch: Partial<PromotionFormState>) => void;
}

function toggle(list: string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

export function PromotionConditions({ form, collectMethods, priceTiers, onChange }: Props) {
  return (
    <div className="space-y-4">
      {/* Medios de pago */}
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1.5">Formas de pago</label>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {collectMethods.map((method) => (
            <label key={method.id} className="flex items-center gap-2 text-sm text-gray-700">
              <input
                type="checkbox"
                checked={form.paymentMethodIds.includes(method.id)}
                onChange={() =>
                  onChange({ paymentMethodIds: toggle(form.paymentMethodIds, method.id) })
                }
                className="rounded border-gray-300 text-brand-600 focus:ring-brand-500"
              />
              {method.name}
            </label>
          ))}
        </div>
        <p className="text-xs text-gray-400 mt-1">
          {form.paymentMethodIds.length === 0
            ? 'Sin tildar nada vale con cualquier forma de pago.'
            : 'La promo solo se aplica si todo el cobro usa estas formas de pago.'}
        </p>
      </div>

      {/* Listas de precio base */}
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1.5">
          Listas de precio en las que vale
        </label>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {priceTiers.map((tier) => (
            <label key={tier.id} className="flex items-center gap-2 text-sm text-gray-700">
              <input
                type="checkbox"
                checked={form.priceListIds.includes(tier.id)}
                onChange={() => onChange({ priceListIds: toggle(form.priceListIds, tier.id) })}
                className="rounded border-gray-300 text-brand-600 focus:ring-brand-500"
              />
              {getPriceTierLabel(tier)}
            </label>
          ))}
        </div>
        <p className="text-xs text-gray-400 mt-1">
          {form.priceListIds.length === 0
            ? 'Sin tildar nada vale con cualquier lista.'
            : 'Es la lista con la que la caja armó la venta.'}
        </p>
      </div>

      {/* Días de la semana */}
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1.5">Días</label>
        <div className="flex flex-wrap gap-1.5">
          {DAY_LABELS.map((label, day) => {
            const selected = form.daysOfWeek.includes(day);
            return (
              <button
                key={day}
                type="button"
                onClick={() =>
                  onChange({
                    daysOfWeek: selected
                      ? form.daysOfWeek.filter((d) => d !== day)
                      : [...form.daysOfWeek, day],
                  })
                }
                className={`px-3 py-1.5 rounded-md text-xs font-medium border transition-colors ${
                  selected
                    ? 'bg-brand-600 border-brand-600 text-white'
                    : 'bg-white border-gray-300 text-gray-600 hover:bg-gray-50'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
        <p className="text-xs text-gray-400 mt-1">
          {form.daysOfWeek.length === 0 ? 'Sin elegir días vale todos los días.' : 'Solo esos días.'}
        </p>
      </div>

      {/* Vigencia y compra mínima */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Desde</label>
          <input
            type="date"
            value={form.startsAt}
            onChange={(e) => onChange({ startsAt: e.target.value })}
            className="block w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Hasta</label>
          <input
            type="date"
            value={form.endsAt}
            onChange={(e) => onChange({ endsAt: e.target.value })}
            className="block w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Compra mínima</label>
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm pointer-events-none">
              $
            </span>
            <input
              type="number"
              min="0"
              step="0.01"
              value={form.minPurchaseAmount}
              onChange={(e) => onChange({ minPurchaseAmount: e.target.value })}
              placeholder="0"
              className="w-full pl-7 pr-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
