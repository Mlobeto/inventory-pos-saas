import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search, X } from 'lucide-react';
import { searchProducts, getProduct } from '@/modules/products/api/productsApi';
import type { PromotionFormState } from './promotionFormState';

interface Props {
  form: PromotionFormState;
  onChange: (patch: Partial<PromotionFormState>) => void;
}

export function ProductScopePicker({ form, onChange }: Props) {
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), 300);
    return () => clearTimeout(timer);
  }, [query]);

  const { data: results = [], isFetching } = useQuery({
    queryKey: ['products-search', debouncedQuery],
    queryFn: () => searchProducts(debouncedQuery),
    enabled: debouncedQuery.length >= 2,
    staleTime: 10_000,
  });

  // Los chips necesitan el nombre: al editar solo llegan los ids
  const { data: selected = [] } = useQuery({
    queryKey: ['promotion-products', form.productIds],
    queryFn: () => Promise.all(form.productIds.map((id) => getProduct(id))),
    enabled: form.productIds.length > 0,
    staleTime: 60_000,
  });

  function addProduct(id: string) {
    if (!form.productIds.includes(id)) {
      onChange({ productIds: [...form.productIds, id] });
    }
    setQuery('');
    setDebouncedQuery('');
  }

  return (
    <div className="space-y-2">
      <label className="block text-sm font-medium text-gray-700">Productos</label>

      <div className="flex gap-4">
        {(['ALL', 'SELECTED'] as const).map((scope) => (
          <label key={scope} className="flex items-center gap-2 text-sm text-gray-700">
            <input
              type="radio"
              checked={form.productScope === scope}
              onChange={() => onChange({ productScope: scope })}
              className="border-gray-300 text-brand-600 focus:ring-brand-500"
            />
            {scope === 'ALL' ? 'Todos los productos' : 'Solo algunos'}
          </label>
        ))}
      </div>

      {form.productScope === 'SELECTED' && (
        <div className="space-y-2">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar producto por nombre o código..."
              className="w-full pl-10 pr-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
            />
            {isFetching && (
              <div className="absolute right-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 border-2 border-brand-400 border-t-transparent rounded-full animate-spin" />
            )}
          </div>

          {debouncedQuery.length >= 2 && (
            <div className="border border-gray-200 rounded-md max-h-40 overflow-y-auto divide-y divide-gray-100">
              {results.length === 0 && !isFetching ? (
                <p className="px-3 py-2 text-xs text-gray-400">
                  Sin resultados para "{debouncedQuery}"
                </p>
              ) : (
                results.map((product) => (
                  <button
                    key={product.id}
                    type="button"
                    onClick={() => addProduct(product.id)}
                    disabled={form.productIds.includes(product.id)}
                    className="w-full text-left px-3 py-2 text-sm hover:bg-brand-50 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <span className="font-medium text-gray-900">{product.name}</span>
                    <span className="text-xs text-gray-400 ml-2">{product.internalCode}</span>
                  </button>
                ))
              )}
            </div>
          )}

          {form.productIds.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {form.productIds.map((id) => {
                const product = selected.find((p) => p.id === id);
                return (
                  <span
                    key={id}
                    className="inline-flex items-center gap-1 bg-brand-50 border border-brand-200 text-brand-800 rounded-full pl-2.5 pr-1 py-0.5 text-xs"
                  >
                    {product?.name ?? 'Producto'}
                    <button
                      type="button"
                      onClick={() =>
                        onChange({ productIds: form.productIds.filter((x) => x !== id) })
                      }
                      className="text-brand-400 hover:text-red-500"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
