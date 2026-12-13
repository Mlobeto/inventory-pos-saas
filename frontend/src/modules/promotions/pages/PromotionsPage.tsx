import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Edit2, Plus, Trash2 } from 'lucide-react';
import { getPaymentMethods, getPriceTierLabel } from '@/modules/payment-methods/api/paymentMethodsApi';
import { Badge } from '@/shared/components/ui/Badge';
import { Button } from '@/shared/components/ui/Button';
import { ConfirmDialog } from '@/shared/components/ui/ConfirmDialog';
import { Table } from '@/shared/components/ui/Table';
import {
  createPromotion,
  deletePromotion,
  getPromotions,
  promotionEffectLabel,
  updatePromotion,
  DAY_LABELS,
  PROMOTION_TYPE_LABELS,
  type Promotion,
  type PromotionDto,
} from '../api/promotionsApi';
import { PromotionFormModal } from '../components/PromotionFormModal';
import { argDateInput } from '../components/promotionFormState';

function fmtDate(iso: string | null): string {
  const date = argDateInput(iso);
  if (!date) return '';
  const [year, month, day] = date.split('-');
  return `${day}/${month}/${year}`;
}

export default function PromotionsPage() {
  const queryClient = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Promotion | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Promotion | null>(null);
  const [saveError, setSaveError] = useState('');

  const { data: promotions = [], isLoading } = useQuery({
    queryKey: ['promotions'],
    queryFn: getPromotions,
  });

  const { data: allMethods = [] } = useQuery({
    queryKey: ['payment-methods'],
    queryFn: getPaymentMethods,
  });

  function invalidate() {
    queryClient.invalidateQueries({ queryKey: ['promotions'] });
    queryClient.invalidateQueries({ queryKey: ['promotions-available'] });
  }

  const saveMut = useMutation({
    mutationFn: (dto: PromotionDto) =>
      editing ? updatePromotion(editing.id, dto) : createPromotion(dto),
    onSuccess: () => {
      invalidate();
      closeModal();
    },
    onError: (err: unknown) => {
      const msg =
        (err as { response?: { data?: { message?: string } } })?.response?.data?.message ??
        'No se pudo guardar la promoción';
      setSaveError(msg);
    },
  });

  const toggleMut = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      updatePromotion(id, { isActive }),
    onSuccess: invalidate,
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => deletePromotion(id),
    onSuccess: () => {
      invalidate();
      setDeleteTarget(null);
    },
  });

  function openCreate() {
    setEditing(null);
    setSaveError('');
    setModalOpen(true);
  }

  function openEdit(promo: Promotion) {
    setEditing(promo);
    setSaveError('');
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditing(null);
    setSaveError('');
  }

  /** Resumen legible de las condiciones de una promo */
  function conditionsSummary(promo: Promotion): string[] {
    const parts: string[] = [];

    if (promo.paymentMethodIds.length > 0) {
      const names = promo.paymentMethodIds
        .map((id) => allMethods.find((m) => m.id === id)?.name)
        .filter(Boolean);
      if (names.length > 0) parts.push(names.join(' o '));
    }

    if (promo.priceListIds.length > 0) {
      const names = promo.priceListIds
        .map((id) => {
          const method = allMethods.find((m) => m.id === id);
          return method ? getPriceTierLabel(method) : null;
        })
        .filter(Boolean);
      if (names.length > 0) parts.push(`Lista: ${names.join(', ')}`);
    }

    if (promo.daysOfWeek.length > 0) {
      parts.push(promo.daysOfWeek.map((d) => DAY_LABELS[d]).join(', '));
    }

    if (promo.startsAt || promo.endsAt) {
      const from = fmtDate(promo.startsAt);
      const to = fmtDate(promo.endsAt);
      parts.push(from && to ? `${from} al ${to}` : from ? `Desde ${from}` : `Hasta ${to}`);
    }

    if (promo.productIds.length > 0) {
      parts.push(`${promo.productIds.length} producto(s)`);
    }

    if (promo.minPurchaseAmount != null) {
      const min = parseFloat(promo.minPurchaseAmount);
      if (min > 0) {
        parts.push(`Mínimo $${min.toLocaleString('es-AR')}`);
      }
    }

    return parts;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Promociones</h1>
          <p className="text-sm text-gray-500 mt-0.5">
            La caja las aplica al cobrar: el pago se registra con su forma real y el precio es el de
            la promo.
          </p>
        </div>
        <Button leftIcon={<Plus className="h-4 w-4" />} onClick={openCreate}>
          Nueva promoción
        </Button>
      </div>

      <Table
        isLoading={isLoading}
        rowKey={(r) => r.id}
        emptyMessage="Todavía no hay promociones"
        data={promotions}
        columns={[
          {
            key: 'name',
            header: 'Promoción',
            render: (r) => (
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-medium text-gray-900">{r.name}</span>
                  {r.autoApply && <Badge variant="blue">Automática</Badge>}
                </div>
                {r.description && (
                  <p className="text-xs text-gray-400 mt-0.5">{r.description}</p>
                )}
              </div>
            ),
          },
          {
            key: 'type',
            header: 'Tipo',
            render: (r) => (
              <div>
                <p className="font-medium text-gray-800">{promotionEffectLabel(r)}</p>
                <p className="text-xs text-gray-400">{PROMOTION_TYPE_LABELS[r.type]}</p>
              </div>
            ),
          },
          {
            key: 'conditions',
            header: 'Condiciones',
            render: (r) => {
              const parts = conditionsSummary(r);
              return parts.length === 0 ? (
                <span className="text-xs text-gray-400">Sin restricciones</span>
              ) : (
                <ul className="text-xs text-gray-600 space-y-0.5">
                  {parts.map((part) => (
                    <li key={part}>{part}</li>
                  ))}
                </ul>
              );
            },
          },
          {
            key: 'isActive',
            header: 'Estado',
            render: (r) => (
              <button
                type="button"
                onClick={() => toggleMut.mutate({ id: r.id, isActive: !r.isActive })}
                disabled={toggleMut.isPending}
                title={r.isActive ? 'Desactivar' : 'Activar'}
                className="disabled:opacity-50"
              >
                <Badge variant={r.isActive ? 'green' : 'gray'}>
                  {r.isActive ? 'Activa' : 'Inactiva'}
                </Badge>
              </button>
            ),
          },
          {
            key: 'actions',
            header: '',
            render: (r) => (
              <div className="flex justify-end gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  leftIcon={<Edit2 className="h-3.5 w-3.5" />}
                  onClick={() => openEdit(r)}
                >
                  Editar
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  leftIcon={<Trash2 className="h-3.5 w-3.5" />}
                  onClick={() => setDeleteTarget(r)}
                >
                  Eliminar
                </Button>
              </div>
            ),
          },
        ]}
      />

      <PromotionFormModal
        isOpen={modalOpen}
        editing={editing}
        isSaving={saveMut.isPending}
        error={saveError}
        onClose={closeModal}
        onSubmit={(dto) => saveMut.mutate(dto)}
      />

      <ConfirmDialog
        isOpen={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => deleteTarget && deleteMut.mutate(deleteTarget.id)}
        title="Eliminar promoción"
        message={`¿Seguro que querés eliminar "${deleteTarget?.name}"? Las ventas que ya la usaron no se modifican.`}
        confirmLabel="Eliminar"
        isLoading={deleteMut.isPending}
      />
    </div>
  );
}
