import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import {
  getPaymentMethods,
  getPriceTierMethods,
} from '@/modules/payment-methods/api/paymentMethodsApi';
import { Button } from '@/shared/components/ui/Button';
import { Input } from '@/shared/components/ui/Input';
import { Modal } from '@/shared/components/ui/Modal';
import type { Promotion, PromotionDto } from '../api/promotionsApi';
import { PromotionTypePicker } from './PromotionTypePicker';
import { PromotionConditions } from './PromotionConditions';
import { ProductScopePicker } from './ProductScopePicker';
import {
  emptyPromotionForm,
  formToDto,
  promotionToForm,
  validatePromotionForm,
  type PromotionFormState,
} from './promotionFormState';

/** Medios que la plantilla deja tildados */
const TEMPLATE_PAYMENT_CODES = ['TRANSFER', 'CARD'];

interface Props {
  isOpen: boolean;
  editing: Promotion | null;
  isSaving: boolean;
  error: string;
  onClose: () => void;
  onSubmit: (dto: PromotionDto) => void;
}

export function PromotionFormModal({
  isOpen,
  editing,
  isSaving,
  error,
  onClose,
  onSubmit,
}: Props) {
  const [form, setForm] = useState<PromotionFormState>(emptyPromotionForm);
  const [formError, setFormError] = useState('');

  const { data: allMethods = [] } = useQuery({
    queryKey: ['payment-methods'],
    queryFn: getPaymentMethods,
    enabled: isOpen,
  });

  const { data: priceTiers = [] } = useQuery({
    queryKey: ['price-tier-methods'],
    queryFn: getPriceTierMethods,
    enabled: isOpen,
  });

  // Formas de cobro reales: no son listas de precio, salvo efectivo
  const collectMethods = allMethods.filter(
    (m) => (!m.isPriceTier || m.code === 'CASH') && m.code !== 'EXCHANGE_CREDIT',
  );

  useEffect(() => {
    if (!isOpen) return;
    setForm(editing ? promotionToForm(editing) : emptyPromotionForm);
    setFormError('');
  }, [isOpen, editing]);

  function patch(changes: Partial<PromotionFormState>) {
    setForm((prev) => ({ ...prev, ...changes }));
    setFormError('');
  }

  function applyTemplate() {
    const cashTier = priceTiers.find((m) => m.code === 'CASH');
    const publicTier = priceTiers.find((m) => m.code === 'PUBLIC');
    const templateMethods = collectMethods
      .filter((m) => TEMPLATE_PAYMENT_CODES.includes(m.code))
      .map((m) => m.id);

    patch({
      name: form.name.trim() || 'Transferencia y tarjeta a precio efectivo',
      type: 'PRICE_LIST',
      targetPriceListId: cashTier?.id ?? '',
      paymentMethodIds: templateMethods,
      priceListIds: publicTier ? [publicTier.id] : [],
      autoApply: true,
      isActive: true,
    });
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const invalid = validatePromotionForm(form);
    if (invalid) {
      setFormError(invalid);
      return;
    }
    onSubmit(formToDto(form));
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={editing ? 'Editar promoción' : 'Nueva promoción'}
      size="lg"
    >
      <form onSubmit={handleSubmit} className="space-y-5">
        {!editing && (
          <button
            type="button"
            onClick={applyTemplate}
            className="w-full flex items-center gap-2 px-3 py-2.5 rounded-lg border border-dashed border-brand-300 bg-brand-50 text-sm font-medium text-brand-700 hover:bg-brand-100 transition-colors"
          >
            <Sparkles className="h-4 w-4 flex-shrink-0" />
            Plantilla: Transferencia/Tarjeta a precio efectivo
          </button>
        )}

        {/* a) Datos */}
        <section className="space-y-3">
          <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wide">Datos</h3>
          <Input
            label="Nombre *"
            value={form.name}
            onChange={(e) => patch({ name: e.target.value })}
            placeholder="Ej: Transferencia a precio efectivo"
          />
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Descripción</label>
            <textarea
              rows={2}
              value={form.description}
              onChange={(e) => patch({ description: e.target.value })}
              className="block w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
              placeholder="Para que la cajera sepa cuándo usarla"
            />
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input
                type="checkbox"
                checked={form.isActive}
                onChange={(e) => patch({ isActive: e.target.checked })}
                className="rounded border-gray-300 text-brand-600 focus:ring-brand-500"
              />
              Activa
            </label>
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input
                type="checkbox"
                checked={form.autoApply}
                onChange={(e) => patch({ autoApply: e.target.checked })}
                className="rounded border-gray-300 text-brand-600 focus:ring-brand-500"
              />
              Aplicar automáticamente en caja
            </label>
          </div>
        </section>

        {/* b) Tipo */}
        <section className="space-y-3 border-t border-gray-100 pt-4">
          <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wide">
            Tipo de promoción
          </h3>
          <PromotionTypePicker form={form} priceTiers={priceTiers} onChange={patch} />
        </section>

        {/* c) Condiciones */}
        <section className="space-y-4 border-t border-gray-100 pt-4">
          <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wide">
            Condiciones
          </h3>
          <PromotionConditions
            form={form}
            collectMethods={collectMethods}
            priceTiers={priceTiers}
            onChange={patch}
          />
          <ProductScopePicker form={form} onChange={patch} />
        </section>

        {(formError || error) && <p className="text-sm text-red-600">{formError || error}</p>}

        <div className="flex justify-end gap-2 border-t border-gray-100 pt-4">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" isLoading={isSaving}>
            {editing ? 'Guardar cambios' : 'Crear promoción'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
