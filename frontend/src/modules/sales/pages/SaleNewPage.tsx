import { useState, useEffect, useRef } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate, Link, useLocation } from 'react-router-dom';
import {
  Search, Plus, Minus, Trash2, CheckCircle, AlertCircle,
  ShoppingCart, Clock, ChevronDown, Printer, UserRound, X, UserPlus, ArrowLeftRight, Tag,
  BadgePercent,
} from 'lucide-react';
import { createSale, type Sale } from '../api/salesApi';
import { searchProducts, getMiscItemProduct, type Product } from '@/modules/products/api/productsApi';
import { searchCustomers, createCustomer, CUSTOMER_TYPE_LABELS, type Customer as CustomerRecord, type CustomerType, type CreateCustomerDto } from '@/modules/customers/api/customersApi';
import { IVA_CONDITIONS_FACTURA_C, isCuit } from '@/modules/customers/utils/ivaConditions';
import {
  getPaymentMethods,
  getPriceTierMethods,
  getPriceTierLabel,
} from '@/modules/payment-methods/api/paymentMethodsApi';
import { getCurrentShift } from '@/modules/cash-shifts/api/cashShiftsApi';
import { getSaleReturn } from '@/modules/sale-returns/api/saleReturnsApi';
import {
  getAvailablePromotions,
  promotionEffectLabel,
  toPromotionRules,
  type Promotion,
} from '@/modules/promotions/api/promotionsApi';
import {
  applyPromotion,
  isPromotionEligible,
  paymentsAllowed,
  type PricingItem,
} from '@/modules/promotions/utils/promotionPricing';
import { useAuthStore } from '@/core/auth/authStore';
import { printThermalReceipt } from '../utils/thermalReceipt';
import { Button } from '@/shared/components/ui/Button';
import { ROUTES } from '@/router/routes';

// ─── Tipos internos ───────────────────────────────────────────────────────────
interface CartItem {
  cartKey: string;
  productId: string;
  internalCode: string;
  name: string;
  unit: string;
  currentStock: number;
  quantity: number;
  productPrices: Array<{ paymentMethodId: string; price: string }>;
  lineDiscount: number;
  isMisc?: boolean;
  customName?: string;
  customUnitPrice?: number;
}

interface PaymentRow {
  rowId: string;
  methodId: string;
  amount: string;
  ref: string;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function fmt(n: number): string {
  return `$${n.toLocaleString('es-AR', { minimumFractionDigits: 2 })}`;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function getPrice(item: CartItem, priceListId: string): number {
  if (item.isMisc && item.customUnitPrice != null) return item.customUnitPrice;
  const pp = item.productPrices.find((p) => p.paymentMethodId === priceListId);
  return pp ? parseFloat(pp.price) : 0;
}

function itemDisplayName(item: CartItem): string {
  return item.customName ?? item.name;
}

let rowSeq = 0;
const newRowId = () => `pr-${++rowSeq}`;

// ─── Pantalla sin turno ───────────────────────────────────────────────────────
function NoShiftScreen() {
  return (
    <div className="max-w-sm mx-auto mt-20 text-center">
      <div className="w-14 h-14 rounded-full bg-yellow-50 flex items-center justify-center mx-auto mb-4">
        <Clock className="h-7 w-7 text-yellow-500" />
      </div>
      <h2 className="text-xl font-semibold text-gray-900 mb-2">Sin turno de caja abierto</h2>
      <p className="text-sm text-gray-500 mb-6">
        Debés abrir un turno de caja antes de registrar ventas.
      </p>
      <Link to={ROUTES.CASH_SHIFTS}>
        <Button size="lg">Ir a Caja</Button>
      </Link>
    </div>
  );
}

// ─── Pantalla de éxito ────────────────────────────────────────────────────────
function SuccessScreen({
  sale,
  onNew,
  cashierName,
  discountAmount,
}: {
  sale: Sale;
  onNew: () => void;
  cashierName: string;
  discountAmount: number;
}) {
  const navigate = useNavigate();
  return (
    <div className="max-w-sm mx-auto mt-20 text-center">
      <div className="w-16 h-16 rounded-full bg-green-50 flex items-center justify-center mx-auto mb-4">
        <CheckCircle className="h-9 w-9 text-green-500" />
      </div>
      <h2 className="text-2xl font-bold text-gray-900 mb-1">¡Venta registrada!</h2>
      <p className="text-5xl font-black text-brand-600 my-4">#{sale.saleNumber}</p>
      <p className="text-lg text-gray-700 mb-1">
        Total:{' '}
        <strong>
          ${parseFloat(sale.totalAmount).toLocaleString('es-AR', { minimumFractionDigits: 2 })}
        </strong>
      </p>
      {sale.promotionName && parseFloat(sale.promotionDiscount ?? '0') > 0 && (
        <p className="text-sm text-green-600">
          Promo {sale.promotionName}: ahorró{' '}
          {fmt(parseFloat(sale.promotionDiscount ?? '0'))}
        </p>
      )}
      <div className="flex flex-col gap-3 items-center mt-8">
        <Button
          size="lg"
          leftIcon={<Printer className="h-4 w-4" />}
          onClick={() => printThermalReceipt({ sale, cashierName, discountAmount })}
          className="w-full"
        >
          Imprimir recibo
        </Button>
        <div className="flex gap-3 w-full">
          <Button size="lg" onClick={onNew} className="flex-1">
            Nueva venta
          </Button>
          <Button size="lg" variant="secondary" onClick={() => navigate(ROUTES.SALES)} className="flex-1">
            Ver lista
          </Button>
        </div>
      </div>
    </div>
  );
}

// ─── Página principal POS ─────────────────────────────────────────────────────
export default function SaleNewPage() {
  const queryClient = useQueryClient();
  const location = useLocation();
  const exchangeReturnId = (location.state as { exchangeReturnId?: string } | null)?.exchangeReturnId;
  const authUser = useAuthStore((s) => s.user);
  const cashierName = authUser ? `${authUser.firstName} ${authUser.lastName}` : 'Cajero';

  // Estado del formulario
  const [priceListId, setPriceListId] = useState('');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [payments, setPayments] = useState<PaymentRow[]>([
    { rowId: newRowId(), methodId: '', amount: '', ref: '' },
  ]);
  const [globalDiscount, setGlobalDiscount] = useState('');
  const [notes, setNotes] = useState('');
  const [completedSale, setCompletedSale] = useState<Sale | null>(null);
  const [formError, setFormError] = useState('');
  const [exchangeCredit, setExchangeCredit] = useState('');

  // Promociones
  const [promotionId, setPromotionId] = useState('');
  const [promoAutoApplied, setPromoAutoApplied] = useState(false);
  // Si la cajera la quita, no se vuelve a aplicar sola en esta venta
  const [promoDismissed, setPromoDismissed] = useState(false);
  // Aviso de que la promo automática se quitó sola
  const [promoNotice, setPromoNotice] = useState('');

  // Cliente
  const [customerId, setCustomerId] = useState('');
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerRecord | null>(null);
  const [customerSearch, setCustomerSearch] = useState('');
  const [customerDropdownOpen, setCustomerDropdownOpen] = useState(false);
  const [debouncedCustomerSearch, setDebouncedCustomerSearch] = useState('');
  // Creación rápida de cliente
  const [quickCreateOpen, setQuickCreateOpen] = useState(false);
  const [quickCreateName, setQuickCreateName] = useState('');
  const [quickCreateType, setQuickCreateType] = useState<CustomerType>('CONSUMIDOR_FINAL');
  const [quickCreateTaxId, setQuickCreateTaxId] = useState('');
  const [quickCreateIvaCondition, setQuickCreateIvaCondition] = useState('');
  const [quickCreatePhone, setQuickCreatePhone] = useState('');
  const [quickCreateEmail, setQuickCreateEmail] = useState('');
  const [quickCreateAddress, setQuickCreateAddress] = useState('');
  const [quickCreateNotes, setQuickCreateNotes] = useState('');
  const [quickCreateCreditLimit, setQuickCreateCreditLimit] = useState('');
  const [quickCreateLoading, setQuickCreateLoading] = useState(false);
  const [quickCreateError, setQuickCreateError] = useState('');

  // Búsqueda de clientes (debounce)
  useEffect(() => {
    const t = setTimeout(() => setDebouncedCustomerSearch(customerSearch), 300);
    return () => clearTimeout(t);
  }, [customerSearch]);

  // Búsqueda de productos
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [miscModalOpen, setMiscModalOpen] = useState(false);
  const [miscName, setMiscName] = useState('');
  const [miscPrice, setMiscPrice] = useState('');
  const [miscQty, setMiscQty] = useState('1');
  const [miscError, setMiscError] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const methodsInitialized = useRef(false);
  const skipPaymentReset = useRef(false);
  // Lector de código de barras: cuando Enter se dispara antes que el debounce
  const pendingAddRef = useRef(false);
  const addToCartRef = useRef<((p: Product) => void) | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(searchQuery), 320);
    return () => clearTimeout(t);
  }, [searchQuery]);

  // ─── Queries ────────────────────────────────────────────────────────────────
  const { data: currentShift, isLoading: shiftLoading } = useQuery({
    queryKey: ['cash-shift-current'],
    queryFn: getCurrentShift,
  });

  const { data: linkedReturn } = useQuery({
    queryKey: ['exchange-return', exchangeReturnId],
    queryFn: () => getSaleReturn(exchangeReturnId!),
    enabled: !!exchangeReturnId,
  });

  useEffect(() => {
    if (!linkedReturn || linkedReturn.replacementSaleId) return;
    setExchangeCredit(String(Number(linkedReturn.totalAmount)));
  }, [linkedReturn]);

  const { data: allMethods = [] } = useQuery({
    queryKey: ['payment-methods'],
    queryFn: getPaymentMethods,
    enabled: !!currentShift,
  });

  const { data: priceTierMethods = [] } = useQuery({
    queryKey: ['price-tier-methods'],
    queryFn: getPriceTierMethods,
    enabled: !!currentShift,
  });

  const { data: customerResults = [] } = useQuery({
    queryKey: ['customers-search', debouncedCustomerSearch],
    queryFn: () => searchCustomers(debouncedCustomerSearch),
    enabled: debouncedCustomerSearch.length >= 2 && !selectedCustomer,
    staleTime: 15_000,
  });

  const { data: searchResults = [], isFetching: searching } = useQuery({
    queryKey: ['products-search', debouncedQuery],
    queryFn: () => searchProducts(debouncedQuery),
    enabled: debouncedQuery.length >= 2,
    staleTime: 10_000,
  });

  const { data: miscProduct } = useQuery({
    queryKey: ['misc-product'],
    queryFn: getMiscItemProduct,
    enabled: !!currentShift,
    staleTime: 60_000,
  });

  const { data: availablePromos = [] } = useQuery({
    queryKey: ['promotions-available'],
    queryFn: getAvailablePromotions,
    enabled: !!currentShift,
    staleTime: 60_000,
  });

  // Métodos de pago disponibles para cobrar (no son listas de precio, salvo CASH; excluir EXCHANGE_CREDIT del selector normal)
  const paymentMethods = allMethods.filter((m) => (!m.isPriceTier || m.code === 'CASH') && m.code !== 'EXCHANGE_CREDIT');
  const exchangeCreditMethod = allMethods.find((m) => m.code === 'EXCHANGE_CREDIT');

  // Auto-seleccionar PUBLIC como lista de precios por defecto
  useEffect(() => {
    if (priceTierMethods.length > 0 && !priceListId) {
      const publicMethod = priceTierMethods.find((m) => m.code === 'PUBLIC') ?? priceTierMethods.find((m) => m.code === 'CASH') ?? priceTierMethods[0];
      setPriceListId(publicMethod.id);
    }
  }, [priceTierMethods, priceListId]);

  useEffect(() => {
    if (paymentMethods.length > 0 && !methodsInitialized.current) {
      methodsInitialized.current = true;
      const cashMethod =
        paymentMethods.find((m) => m.code === 'CASH') ?? paymentMethods[0];
      setPayments([{ rowId: newRowId(), methodId: cashMethod.id, amount: '', ref: '' }]);
    }
  }, [paymentMethods]);

  // Auto-agregar cuando el lector termina su búsqueda (1 resultado)
  useEffect(() => {
    if (!pendingAddRef.current) return;
    if (searching) return; // esperar a que termine la query
    pendingAddRef.current = false;
    if (searchResults.length === 1) {
      addToCartRef.current?.(searchResults[0]);
    }
  }, [searchResults, searching]);

  // Cuando cambia la lista de precios (por selección manual), ajustar el método de cobro por defecto
  useEffect(() => {
    if (!priceListId || paymentMethods.length === 0) return;
    // Si el cambio fue disparado por el selector de método de pago, no resetear
    if (skipPaymentReset.current) {
      skipPaymentReset.current = false;
      return;
    }
    const selectedTier = priceTierMethods.find((m) => m.id === priceListId);
    if (!selectedTier) return;

    let defaultCode: string;
    if (selectedTier.code === 'VENDEDOR') {
      defaultCode = 'CREDIT_ACCOUNT';
    } else {
      defaultCode = 'CASH';
    }
    const defaultMethod =
      paymentMethods.find((m) => m.code === defaultCode) ?? paymentMethods[0];

    setPayments([{ rowId: newRowId(), methodId: defaultMethod.id, amount: '', ref: '' }]);
  }, [priceListId]); // eslint-disable-line react-hooks/exhaustive-deps

  // La lista de precios sigue al medio de cobro de la primera fila. Es el único lugar
  // donde se sincronizan, así que también corre en la carga inicial y en una venta nueva.
  const firstPaymentMethodId = payments[0]?.methodId ?? '';
  useEffect(() => {
    if (priceTierMethods.length === 0) return;

    const currentCode = priceTierMethods.find((m) => m.id === priceListId)?.code;
    // Mayorista y Vendedor las define el cliente, no el medio de pago
    if (!currentCode || currentCode === 'WHOLESALE' || currentCode === 'VENDEDOR') return;

    const firstCode = allMethods.find((m) => m.id === firstPaymentMethodId)?.code;
    if (!firstCode) return;

    const targetCode =
      firstCode === 'CREDIT_ACCOUNT' && selectedCustomer?.type === 'VENDEDOR'
        ? 'VENDEDOR'
        : firstCode === 'CASH'
        ? 'CASH'
        : 'PUBLIC';
    if (targetCode === currentCode) return;

    const tier = priceTierMethods.find((m) => m.code === targetCode);
    if (!tier || tier.id === priceListId) return;

    // Lo disparó el cobro, no la cajera: los montos ya cargados no se resetean
    skipPaymentReset.current = true;
    setPriceListId(tier.id);
  }, [firstPaymentMethodId, priceListId, priceTierMethods, allMethods, selectedCustomer?.type]);

  // ─── Cliente ────────────────────────────────────────────────────────────────
  function handleCustomerSelect(c: CustomerRecord | null) {
    setSelectedCustomer(c);
    setCustomerId(c?.id ?? '');
    setCustomerSearch(c ? c.name : '');
    setCustomerDropdownOpen(false);
    if (!c || priceTierMethods.length === 0) return;

    // Auto-set precio
    const tierCode =
      c.type === 'VENDEDOR' ? 'VENDEDOR'
      : c.type === 'MAYORISTA' ? 'WHOLESALE'
      : 'PUBLIC';
    const tier =
      priceTierMethods.find((m) => m.code === tierCode) ??
      priceTierMethods.find((m) => m.code === 'PUBLIC') ??
      priceTierMethods[0];
    if (tier) setPriceListId(tier.id);

    // Auto-set método de pago
    const payCode = c.type === 'VENDEDOR' ? 'CREDIT_ACCOUNT' : 'CASH';
    const pm = paymentMethods.find((m) => m.code === payCode) ?? paymentMethods[0];
    if (pm) setPayments([{ rowId: newRowId(), methodId: pm.id, amount: '', ref: '' }]);
  }

  // ─── Creación rápida de cliente ──────────────────────────────────────────────
  function openQuickCreate() {
    setQuickCreateName(customerSearch.trim());
    setQuickCreateType('CONSUMIDOR_FINAL');
    setQuickCreateTaxId('');
    setQuickCreateIvaCondition('');
    setQuickCreatePhone('');
    setQuickCreateEmail('');
    setQuickCreateAddress('');
    setQuickCreateNotes('');
    setQuickCreateCreditLimit('');
    setQuickCreateError('');
    setCustomerDropdownOpen(false);
    setQuickCreateOpen(true);
  }

  async function handleQuickCreate() {
    if (!quickCreateName.trim()) return;
    if (isCuit(quickCreateTaxId) && !quickCreateIvaCondition) {
      setQuickCreateError('La condición frente al IVA es obligatoria cuando el cliente tiene CUIT');
      return;
    }
    setQuickCreateLoading(true);
    setQuickCreateError('');
    try {
      const dto: CreateCustomerDto = {
        name: quickCreateName.trim(),
        type: quickCreateType,
        taxId: quickCreateTaxId.trim() || undefined,
        ivaCondition: quickCreateIvaCondition ? Number(quickCreateIvaCondition) : null,
        phone: quickCreatePhone.trim() || undefined,
        email: quickCreateEmail.trim() || undefined,
        address: quickCreateAddress.trim() || undefined,
        notes: quickCreateNotes.trim() || undefined,
        creditLimit: quickCreateCreditLimit ? Number(quickCreateCreditLimit) : undefined,
      };
      const newCustomer = await createCustomer(dto);
      queryClient.invalidateQueries({ queryKey: ['customers'] });
      handleCustomerSelect(newCustomer);
      setQuickCreateOpen(false);
    } catch (e: unknown) {
      const msg = (e as { response?: { data?: { message?: string } } })?.response?.data?.message ?? 'Error al crear el cliente';
      setQuickCreateError(msg);
    } finally {
      setQuickCreateLoading(false);
    }
  }

  // ─── Cálculos ────────────────────────────────────────────────────────────────
  const selectedPriceTier = priceTierMethods.find((m) => m.id === priceListId);
  const priceListCode = selectedPriceTier?.code ?? '';

  // El precio base de cada línea sale de la lista elegida. Si el producto no tiene
  // precio en esa lista, la línea queda fuera de la promo, igual que en el backend.
  const pricingItems: PricingItem[] = cart.map((item) => {
    const pricesByPriceList: Record<string, number> = {};
    for (const pp of item.productPrices) {
      pricesByPriceList[pp.paymentMethodId] = parseFloat(pp.price);
    }
    const catalogBase = pricesByPriceList[priceListId];
    return {
      productId: item.productId,
      quantity: item.quantity,
      unitPrice: round2(getPrice(item, priceListId)),
      pricesByPriceList,
      appliedPriceListCode: item.isMisc ? 'MISC' : priceListCode,
      customName: item.customName,
      discountAmount: item.lineDiscount,
      promotable: !item.isMisc && catalogBase != null && catalogBase > 0,
    };
  });

  // Subtotal a precio de lista, antes de cualquier promo
  const baseSubtotal = round2(
    pricingItems.reduce((acc, i) => acc + i.quantity * i.unitPrice - (i.discountAmount ?? 0), 0),
  );

  // La promo se evalúa con el método elegido en cada fila, aunque el monto esté vacío
  // o en 0: la cajera elige primero el medio y después carga el importe.
  const selectedPaymentMethods = payments
    .filter((p) => p.methodId)
    .map((p) => ({
      id: p.methodId,
      code: allMethods.find((m) => m.id === p.methodId)?.code ?? null,
    }));

  const promoOptions = availablePromos.map((promo) => {
    const rules = toPromotionRules(promo);
    const eligibility = isPromotionEligible(rules, {
      now: new Date(),
      basePriceListId: priceListId,
      baseSubtotal,
    });
    const paymentCheck = paymentsAllowed(rules, selectedPaymentMethods);
    const outcome = eligibility.ok ? applyPromotion(rules, pricingItems, priceListId) : null;
    const changesPrices = (outcome?.savings ?? 0) > 0;
    return { promo, eligibility, paymentCheck, outcome, changesPrices };
  });

  function promoPaymentNames(promo: Promotion): string {
    const names = promo.paymentMethodIds
      .map((id) => allMethods.find((m) => m.id === id)?.name)
      .filter(Boolean);
    return names.join(' o ');
  }

  const selectedPromo = promoOptions.find((o) => o.promo.id === promotionId) ?? null;

  // Error que bloquea la venta: hay que quitar la promo o corregir el cobro
  const promoError = !selectedPromo
    ? ''
    : !selectedPromo.eligibility.ok
    ? selectedPromo.eligibility.reason ?? 'La promoción no se puede aplicar'
    : !selectedPromo.paymentCheck.ok
    ? `Esta promo vale solo con ${promoPaymentNames(selectedPromo.promo)}`
    : '';

  const promoWarning =
    selectedPromo && !promoError && !selectedPromo.changesPrices
      ? 'La promo no cambia los precios de este carrito'
      : '';

  const promoPricing =
    selectedPromo && !promoError && selectedPromo.changesPrices ? selectedPromo.outcome : null;

  const effectiveLines = cart.map((item, index) => {
    const fallbackCode = item.isMisc ? 'MISC' : priceListCode;
    const base = pricingItems[index].unitPrice;
    const line = promoPricing?.lines[index];
    const applied = !!line?.applied;
    const unitPrice = applied ? line!.unitPrice : base;
    const lineDiscount = applied ? line!.lineDiscount : item.lineDiscount;
    return {
      unitPrice,
      lineDiscount,
      listUnitPrice: applied ? line!.listUnitPrice : null,
      appliedPriceListCode: applied ? line!.appliedPriceListCode ?? fallbackCode : fallbackCode,
      lineTotal: round2(unitPrice * item.quantity - lineDiscount),
    };
  });

  const cartSubtotal = round2(effectiveLines.reduce((acc, line) => acc + line.lineTotal, 0));
  const promoOrderDiscount = promoPricing?.orderDiscount ?? 0;
  const promoSavings = promoPricing?.savings ?? 0;

  const discount = parseFloat(globalDiscount) || 0;
  const totalAmount = Math.max(0, round2(cartSubtotal - discount - promoOrderDiscount));
  const linkedCreditAmount =
    exchangeReturnId && linkedReturn && !linkedReturn.replacementSaleId
      ? Math.min(Number(linkedReturn.totalAmount), totalAmount)
      : 0;
  const exchangeCreditAmount = linkedCreditAmount > 0
    ? linkedCreditAmount
    : parseFloat(exchangeCredit) || 0;
  const totalPaid = payments.reduce((acc, p) => acc + (parseFloat(p.amount) || 0), 0) + exchangeCreditAmount;
  const remaining = totalAmount - totalPaid;
  const isSingleCreditAccountPayment =
    payments.length === 1 &&
    paymentMethods.find((m) => m.id === payments[0]?.methodId)?.code === 'CREDIT_ACCOUNT';

  // Cuenta corriente al 100%: el monto debe seguir al total (sin cambio ni sobrepago)
  useEffect(() => {
    if (!isSingleCreditAccountPayment || cart.length === 0) return;

    const targetStr = Math.max(0, totalAmount - exchangeCreditAmount).toFixed(2);
    setPayments((prev) => {
      if (prev.length !== 1 || prev[0].amount === targetStr) return prev;
      return [{ ...prev[0], amount: targetStr }];
    });
  }, [totalAmount, exchangeCreditAmount, isSingleCreditAccountPayment, cart.length]);

  // Promo automática. Se recalcula en cada render, así que sigue a los cambios de
  // medio de pago, lista de precios, carrito y cliente. Las que dependen de la forma
  // de pago esperan a que haya un método elegido.
  const autoPromoCandidateId =
    promoOptions.find(
      (o) =>
        o.promo.autoApply &&
        o.eligibility.ok &&
        o.paymentCheck.ok &&
        o.changesPrices &&
        (o.promo.paymentMethodIds.length === 0 || selectedPaymentMethods.length > 0),
    )?.promo.id ?? '';

  useEffect(() => {
    if (!autoPromoCandidateId || promotionId || promoDismissed) return;
    setPromotionId(autoPromoCandidateId);
    setPromoAutoApplied(true);
    setPromoNotice('');
  }, [autoPromoCandidateId, promotionId, promoDismissed]);

  // Si la promo automática deja de ser válida se quita sola y se avisa, sin bloquear la
  // venta. La elegida a mano se mantiene y muestra el error, para que la cajera decida.
  const autoPromoRemovalNotice =
    promoAutoApplied && selectedPromo && promoError
      ? !selectedPromo.paymentCheck.ok
        ? `Se quitó la promo ${selectedPromo.promo.name} porque el medio de pago no está habilitado`
        : `Se quitó la promo ${selectedPromo.promo.name}: ${promoError.toLowerCase()}`
      : '';

  useEffect(() => {
    if (!autoPromoRemovalNotice) return;
    setPromotionId('');
    setPromoAutoApplied(false);
    setPromoNotice(autoPromoRemovalNotice);
  }, [autoPromoRemovalNotice]);

  function selectPromotion(id: string) {
    setPromotionId(id);
    setPromoAutoApplied(false);
    setPromoDismissed(!id);
    setPromoNotice('');
    setFormError('');
  }

  // ─── Acciones del carrito ─────────────────────────────────────────────────────
  // Mantener ref actualizada para evitar stale closure en effects
  addToCartRef.current = addToCart;

  function addToCart(product: Product) {
    setCart((prev) => {
      const idx = prev.findIndex((i) => !i.isMisc && i.productId === product.id);
      if (idx >= 0) {
        return prev.map((item, i) =>
          i === idx ? { ...item, quantity: item.quantity + 1 } : item,
        );
      }
      return [
        ...prev,
        {
          cartKey: product.id,
          productId: product.id,
          internalCode: product.internalCode,
          name: product.name,
          unit: product.unit,
          currentStock: product.currentStock,
          quantity: 1,
          productPrices: product.productPrices.map((pp) => ({
            paymentMethodId: pp.paymentMethod.id,
            price: pp.price,
          })),
          lineDiscount: 0,
        },
      ];
    });
    setSearchQuery('');
    setFormError('');
    searchRef.current?.focus();
  }

  function addMiscToCart() {
    setMiscError('');
    const name = miscName.trim();
    const price = parseFloat(miscPrice);
    const qty = parseInt(miscQty, 10) || 1;

    if (!name) {
      setMiscError('Ingresá un nombre');
      return;
    }
    if (!price || price <= 0) {
      setMiscError('Ingresá un precio mayor a 0');
      return;
    }
    if (!miscProduct) {
      setMiscError('No se pudo cargar el ítem ocasional');
      return;
    }

    setCart((prev) => [
      ...prev,
      {
        cartKey: `misc-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        productId: miscProduct.id,
        internalCode: 'OCASIONAL',
        name: miscProduct.name,
        customName: name,
        unit: miscProduct.unit,
        currentStock: 999,
        quantity: qty,
        productPrices: [],
        lineDiscount: 0,
        isMisc: true,
        customUnitPrice: price,
      },
    ]);

    setMiscModalOpen(false);
    setMiscName('');
    setMiscPrice('');
    setMiscQty('1');
    setFormError('');
  }

  function updateQty(cartKey: string, qty: number) {
    if (qty <= 0) { removeFromCart(cartKey); return; }
    setCart((prev) =>
      prev.map((i) => (i.cartKey === cartKey ? { ...i, quantity: qty } : i)),
    );
  }

  function removeFromCart(cartKey: string) {
    setCart((prev) => prev.filter((i) => i.cartKey !== cartKey));
  }

  // ─── Acciones de pago ─────────────────────────────────────────────────────────
  function addPaymentRow() {
    setPayments((prev) => [
      ...prev,
      { rowId: newRowId(), methodId: paymentMethods[0]?.id ?? '', amount: '', ref: '' },
    ]);
  }

  function updatePayment(rowId: string, field: keyof PaymentRow, value: string) {
    setPayments((prev) =>
      prev.map((p) => (p.rowId === rowId ? { ...p, [field]: value } : p)),
    );
  }

  function removePaymentRow(rowId: string) {
    setPayments((prev) => prev.filter((p) => p.rowId !== rowId));
  }

  function fillRemaining(rowId: string) {
    const othersPaid = payments
      .filter((p) => p.rowId !== rowId)
      .reduce((a, p) => a + (parseFloat(p.amount) || 0), 0);
    const fill = Math.max(0, totalAmount - exchangeCreditAmount - othersPaid);
    if (fill > 0) {
      setPayments((prev) =>
        prev.map((p) => (p.rowId === rowId ? { ...p, amount: fill.toFixed(2) } : p)),
      );
    }
  }

  // ─── Mutation ─────────────────────────────────────────────────────────────────
  const createMut = useMutation({
    mutationFn: createSale,
    onSuccess: (sale) => {
      setCompletedSale(sale);
      queryClient.invalidateQueries({ queryKey: ['cash-shift-current'] });
      queryClient.invalidateQueries({ queryKey: ['sales'] });
    },
    onError: (err: unknown) => {
      const msg =
        (err as { response?: { data?: { message?: string } } })?.response?.data?.message ??
        'Error al registrar la venta';
      setFormError(msg);
      // Si el servidor recalculó distinto, las promos vigentes cambiaron: se refrescan
      // sin tocar el carrito para que la cajera vuelva a confirmar.
      if (msg.toLowerCase().includes('promoci')) {
        queryClient.invalidateQueries({ queryKey: ['promotions-available'] });
      }
    },
  });

  function handleSubmit() {
    setFormError('');
    if (!priceListId) { setFormError('Seleccioná una lista de precios'); return; }
    if (cart.length === 0) { setFormError('Agregá al menos un producto al carrito'); return; }
    if (promoError) { setFormError(promoError); return; }

    const hasNoPrice = cart.some((item) => !item.isMisc && getPrice(item, priceListId) === 0);
    if (hasNoPrice) {
      setFormError('Algunos productos no tienen precio para la lista seleccionada');
      return;
    }

    // CREDIT_ACCOUNT sin monto se completa automáticamente con el total pendiente
    const paymentsToValidate = payments.map((p) => {
      const pm = paymentMethods.find((m) => m.id === p.methodId);
      if (pm?.code === 'CREDIT_ACCOUNT' && payments.length === 1) {
        return { ...p, amount: String(Math.max(0, totalAmount - exchangeCreditAmount)) };
      }
      if (pm?.code === 'CREDIT_ACCOUNT' && (!p.amount || parseFloat(p.amount) === 0)) {
        const othersPaid = payments
          .filter((x) => x.rowId !== p.rowId)
          .reduce((a, x) => a + (parseFloat(x.amount) || 0), 0);
        return { ...p, amount: String(Math.max(0, totalAmount - exchangeCreditAmount - othersPaid)) };
      }
      return p;
    });

    // Inyectar crédito por devolución manual (sin devolución vinculada)
    if (!exchangeReturnId && exchangeCreditAmount > 0 && exchangeCreditMethod) {
      paymentsToValidate.push({
        rowId: 'exchange-credit',
        methodId: exchangeCreditMethod.id,
        amount: String(exchangeCreditAmount),
        ref: '',
      });
    }

    if (linkedReturn?.replacementSaleId) {
      setFormError('Esta devolución ya fue utilizada en otro cambio');
      return;
    }

    const validPayments = paymentsToValidate.filter(
      (p) => p.methodId && parseFloat(p.amount) > 0,
    );
    if (validPayments.length === 0 && !(exchangeReturnId && exchangeCreditAmount >= totalAmount - 0.01)) {
      setFormError('Registrá al menos un pago');
      return;
    }

    const paymentsSum = validPayments.reduce((acc, p) => acc + parseFloat(p.amount), 0);
    const newTotalPaid = exchangeReturnId ? paymentsSum + exchangeCreditAmount : paymentsSum;
    if (newTotalPaid < totalAmount - 0.01) { setFormError(`Falta cobrar ${fmt(totalAmount - newTotalPaid)}`); return; }

    // Advertencia: CREDIT_ACCOUNT requiere cliente
    const hasCreditAccount = validPayments.some((p) => {
      const pm = paymentMethods.find((m) => m.id === p.methodId);
      return pm?.code === 'CREDIT_ACCOUNT';
    });
    if (hasCreditAccount && !customerId) {
      setFormError('Cuenta corriente requiere seleccionar un cliente');
      return;
    }

    // Se registra lo aplicado a la venta: si el cliente entrega de más, la diferencia
    // es vuelto y no debe quedar como cobro.
    const amountToCover = exchangeReturnId
      ? Math.max(0, totalAmount - exchangeCreditAmount)
      : totalAmount;
    let pendingToCover = amountToCover;
    const appliedPayments: Array<{ methodId: string; amount: number; ref: string }> = [];
    for (const p of validPayments) {
      if (pendingToCover <= 0.005) break;
      const applied = Math.min(parseFloat(p.amount), pendingToCover);
      appliedPayments.push({ methodId: p.methodId, amount: round2(applied), ref: p.ref });
      pendingToCover = round2(pendingToCover - applied);
    }

    createMut.mutate({
      // Precios ya con la promo aplicada; el servidor los recalcula y los verifica
      items: cart.map((item, index) => {
        const line = effectiveLines[index];
        return {
          productId: item.productId,
          quantity: item.quantity,
          unitPrice: line.unitPrice,
          unitCost: 0,
          discountAmount: line.lineDiscount || undefined,
          appliedPriceListCode: line.appliedPriceListCode,
          ...(item.isMisc && item.customName && { customName: item.customName }),
        };
      }),
      payments: appliedPayments.map((p) => ({
        paymentMethodId: p.methodId,
        amount: p.amount,
        reference: p.ref || undefined,
      })),
      notes: notes || undefined,
      // Solo el descuento manual: el de la promo lo calcula el backend
      discountAmount: discount || undefined,
      customerId: customerId || undefined,
      exchangeReturnId: exchangeReturnId || undefined,
      promotionId: promoPricing ? promotionId : undefined,
      basePriceListId: priceListId,
    });
  }

  function resetForm() {
    setCart([]);
    setGlobalDiscount('');
    setNotes('');
    setCompletedSale(null);
    setFormError('');
    setSearchQuery('');
    methodsInitialized.current = false;
    setExchangeCredit('');
    setCustomerId('');
    setSelectedCustomer(null);
    setCustomerSearch('');
    setQuickCreateOpen(false);
    setPromotionId('');
    setPromoAutoApplied(false);
    setPromoDismissed(false);
    setPromoNotice('');
    setPayments([
      {
        rowId: newRowId(),
        methodId: paymentMethods.find((m) => m.code === 'CASH')?.id ?? paymentMethods[0]?.id ?? '',
        amount: '',
        ref: '',
      },
    ]);
    setTimeout(() => searchRef.current?.focus(), 50);
  }

  // ─── Render ───────────────────────────────────────────────────────────────────
  if (shiftLoading) {
    return (
      <div className="flex items-center justify-center h-48">
        <div className="text-sm text-gray-400">Cargando...</div>
      </div>
    );
  }

  if (!currentShift) return <NoShiftScreen />;
  if (completedSale)
    return (
      <SuccessScreen
        sale={completedSale}
        onNew={resetForm}
        cashierName={cashierName}
        discountAmount={parseFloat(completedSale.discountAmount) || 0}
      />
    );

  return (
    <div>
      {/* ── Header ── */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <h1 className="text-xl font-bold text-gray-900">Nueva venta</h1>

        <div className="flex flex-wrap items-center gap-3">
          {/* Selector de cliente */}
          <div className="relative">
            <div className={`flex items-center border rounded-lg overflow-hidden bg-white shadow-sm ${selectedCustomer ? 'border-brand-400' : 'border-gray-300'}`}>
              <UserRound className={`h-4 w-4 ml-3 flex-shrink-0 ${selectedCustomer ? 'text-brand-500' : 'text-gray-400'}`} />
              <input
                type="text"
                placeholder="Consumidor Final (por defecto)..."
                value={customerSearch}
                onChange={(e) => {
                  setCustomerSearch(e.target.value);
                  if (selectedCustomer) {
                    setSelectedCustomer(null);
                    setCustomerId('');
                  }
                  setCustomerDropdownOpen(true);
                  setQuickCreateOpen(false);
                }}
                onFocus={() => { if (!selectedCustomer) setCustomerDropdownOpen(true); }}
                onBlur={() => setTimeout(() => { setCustomerDropdownOpen(false); }, 150)}
                className="px-2 py-1.5 text-sm focus:outline-none w-52"
              />
              {selectedCustomer && (
                <button
                  type="button"
                  onClick={() => handleCustomerSelect(null)}
                  className="px-2 text-gray-400 hover:text-red-500"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {/* Dropdown: resultados + opción crear */}
            {customerDropdownOpen && !selectedCustomer && debouncedCustomerSearch.length >= 2 && (
              <div className="absolute top-full left-0 mt-1 w-64 bg-white border border-gray-200 rounded-lg shadow-lg z-50 overflow-hidden">
                {customerResults.length > 0 && (
                  <div className="max-h-44 overflow-y-auto divide-y divide-gray-100">
                    {customerResults.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onMouseDown={() => handleCustomerSelect(c)}
                        className="w-full text-left px-3 py-2.5 text-sm hover:bg-brand-50 transition-colors"
                      >
                        <p className="font-medium text-gray-900">{c.name}</p>
                        <p className="text-xs text-gray-400">{CUSTOMER_TYPE_LABELS[c.type]}{c.taxId ? ` · ${c.taxId}` : ''}</p>
                      </button>
                    ))}
                  </div>
                )}
                {customerResults.length === 0 && (
                  <div className="px-3 py-2 text-xs text-gray-400">
                    Sin resultados para "{debouncedCustomerSearch}"
                  </div>
                )}
                <button
                  type="button"
                  onMouseDown={openQuickCreate}
                  className="w-full flex items-center gap-2 px-3 py-2.5 text-sm text-brand-600 hover:bg-brand-50 border-t border-gray-100 font-medium transition-colors"
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  Crear "{customerSearch.trim()}"
                </button>
              </div>
            )}

            {/* Formulario rápido de creación */}
            {quickCreateOpen && (
              <div className="absolute top-full left-0 mt-1 w-80 bg-white border border-gray-200 rounded-lg shadow-xl z-50 p-4 space-y-3">
                <p className="text-sm font-semibold text-gray-800">Nuevo cliente</p>

                <div>
                  <label className="block text-xs text-gray-500 mb-1">Tipo *</label>
                  <select
                    value={quickCreateType}
                    onChange={(e) => setQuickCreateType(e.target.value as CustomerType)}
                    className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                  >
                    {(Object.keys(CUSTOMER_TYPE_LABELS) as CustomerType[]).map((k) => (
                      <option key={k} value={k}>{CUSTOMER_TYPE_LABELS[k]}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs text-gray-500 mb-1">Nombre *</label>
                  <input
                    autoFocus
                    type="text"
                    value={quickCreateName}
                    onChange={(e) => setQuickCreateName(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Escape') setQuickCreateOpen(false); }}
                    className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                  />
                </div>

                <div>
                  <label className="block text-xs text-gray-500 mb-1">CUIT / DNI</label>
                  <input
                    type="text"
                    value={quickCreateTaxId}
                    onChange={(e) => setQuickCreateTaxId(e.target.value)}
                    className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                  />
                </div>

                <div>
                  <label className="block text-xs text-gray-500 mb-1">
                    Condición frente al IVA{isCuit(quickCreateTaxId) ? ' *' : ''}
                  </label>
                  <select
                    value={quickCreateIvaCondition}
                    onChange={(e) => setQuickCreateIvaCondition(e.target.value)}
                    className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                  >
                    <option value="">Sin especificar</option>
                    {IVA_CONDITIONS_FACTURA_C.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs text-gray-500 mb-1">Teléfono</label>
                    <input
                      type="text"
                      value={quickCreatePhone}
                      onChange={(e) => setQuickCreatePhone(e.target.value)}
                      className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-gray-500 mb-1">Email</label>
                    <input
                      type="email"
                      value={quickCreateEmail}
                      onChange={(e) => setQuickCreateEmail(e.target.value)}
                      className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs text-gray-500 mb-1">Dirección</label>
                  <input
                    type="text"
                    value={quickCreateAddress}
                    onChange={(e) => setQuickCreateAddress(e.target.value)}
                    className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                  />
                </div>

                {(quickCreateType === 'VENDEDOR' || quickCreateType === 'MAYORISTA' || quickCreateType === 'FACTURABLE') && (
                  <div>
                    <label className="block text-xs text-gray-500 mb-1">Límite de crédito ($)</label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={quickCreateCreditLimit}
                      onChange={(e) => setQuickCreateCreditLimit(e.target.value)}
                      className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                    />
                  </div>
                )}

                <div>
                  <label className="block text-xs text-gray-500 mb-1">Notas</label>
                  <textarea
                    rows={2}
                    value={quickCreateNotes}
                    onChange={(e) => setQuickCreateNotes(e.target.value)}
                    className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                  />
                </div>

                {quickCreateError && (
                  <p className="text-red-600 text-xs">{quickCreateError}</p>
                )}

                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setQuickCreateOpen(false)}
                    className="flex-1 py-1.5 text-sm border border-gray-300 rounded-md text-gray-600 hover:bg-gray-50"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={!quickCreateName.trim() || quickCreateLoading}
                    onClick={handleQuickCreate}
                    className="flex-1 py-1.5 text-sm bg-brand-600 text-white rounded-md hover:bg-brand-700 disabled:opacity-50 font-medium"
                  >
                    {quickCreateLoading ? 'Creando...' : 'Crear cliente'}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Selector de lista de precios */}
          <div className="flex items-center gap-2">
            <span className="text-sm text-gray-500 hidden sm:block">Lista de precios:</span>
            <div className="relative">
              <select
                value={priceListId}
                onChange={(e) => setPriceListId(e.target.value)}
                className="appearance-none bg-brand-50 border border-brand-200 text-brand-800 text-sm font-semibold rounded-lg px-3 py-1.5 pr-8 focus:outline-none focus:ring-2 focus:ring-brand-500 cursor-pointer"
              >
                <option value="">Seleccionar...</option>
                {priceTierMethods.map((m) => (
                  <option key={m.id} value={m.id}>
                    {getPriceTierLabel(m)}
                  </option>
                ))}
              </select>
              <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-brand-600 pointer-events-none" />
            </div>
          </div>
        </div>
      </div>

      {exchangeReturnId && linkedReturn && !linkedReturn.replacementSaleId && (
        <div className="mb-4 flex gap-2 bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 text-sm text-amber-900">
          <ArrowLeftRight className="h-4 w-4 text-amber-600 flex-shrink-0 mt-0.5" />
          <p>
            <strong>Venta de cambio</strong> vinculada a la devolución de{' '}
            <span className="font-mono">{linkedReturn.sale.saleNumber}</span>.
            Crédito disponible: <strong>{fmt(Number(linkedReturn.totalAmount))}</strong>.
            {' '}Solo se sumará a caja la diferencia que cobres en efectivo u otro medio real.
          </p>
        </div>
      )}

      {exchangeReturnId && linkedReturn?.replacementSaleId && (
        <div className="mb-4 flex gap-2 bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-sm text-red-800">
          <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" />
          Esta devolución ya fue utilizada en otro cambio.
        </div>
      )}

      {/* ── Layout dos columnas ── */}
      <div className="flex flex-col lg:flex-row gap-4 lg:gap-5 lg:items-start">
        {/* ─── Columna izquierda: búsqueda ─── */}
        <div className="flex-1 min-w-0 space-y-3">
          {/* Campo de búsqueda */}
          <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 pointer-events-none" />
            <input
              ref={searchRef}
              type="text"
              autoFocus
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                if (searchResults.length === 1) {
                  addToCart(searchResults[0]);
                } else if (searchQuery.length >= 2) {
                  // Lector de barras: forzar búsqueda inmediata y auto-agregar si 1 resultado
                  setDebouncedQuery(searchQuery);
                  pendingAddRef.current = true;
                }
              }}
              placeholder="Buscar por nombre, código o código de barras... (Enter para agregar si hay 1 resultado)"
              className="w-full pl-10 pr-10 py-3 border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 bg-white shadow-sm"
            />
            {searching && (
              <div className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 border-2 border-brand-400 border-t-transparent rounded-full animate-spin" />
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              setMiscModalOpen(true);
              setMiscError('');
            }}
            className="flex items-center gap-1.5 px-3 py-3 border border-dashed border-brand-300 rounded-xl text-sm font-medium text-brand-700 bg-brand-50 hover:bg-brand-100 transition-colors whitespace-nowrap"
            title="Vender algo puntual sin stock"
          >
            <Tag className="h-4 w-4" />
            <span className="hidden sm:inline">Ítem ocasional</span>
          </button>
          </div>

          {/* Modal ítem ocasional */}
          {miscModalOpen && (
            <div className="bg-white rounded-xl border border-brand-200 shadow-sm p-4 space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-sm font-semibold text-gray-800">Ítem ocasional</p>
                <button
                  type="button"
                  onClick={() => setMiscModalOpen(false)}
                  className="text-gray-400 hover:text-gray-600"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <p className="text-xs text-gray-500">
                Para ventas puntuales: no descuenta stock ni queda en el catálogo.
              </p>
              <div>
                <label className="block text-xs text-gray-500 mb-1">Nombre / descripción *</label>
                <input
                  autoFocus
                  type="text"
                  value={miscName}
                  onChange={(e) => setMiscName(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') addMiscToCart(); }}
                  placeholder="Ej: Arreglo de camiseta, envío, etc."
                  className="w-full border border-gray-300 rounded-md px-2.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-gray-500 mb-1">Precio *</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={miscPrice}
                    onChange={(e) => setMiscPrice(e.target.value)}
                    placeholder="0.00"
                    className="w-full border border-gray-300 rounded-md px-2.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                  />
                </div>
                <div>
                  <label className="block text-xs text-gray-500 mb-1">Cantidad</label>
                  <input
                    type="number"
                    min="1"
                    value={miscQty}
                    onChange={(e) => setMiscQty(e.target.value)}
                    className="w-full border border-gray-300 rounded-md px-2.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                  />
                </div>
              </div>
              {miscError && <p className="text-xs text-red-600">{miscError}</p>}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setMiscModalOpen(false)}
                  className="px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-50 rounded-md"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={addMiscToCart}
                  className="px-3 py-1.5 text-sm font-medium text-white bg-brand-600 hover:bg-brand-700 rounded-md"
                >
                  Agregar al carrito
                </button>
              </div>
            </div>
          )}

          {/* Resultados de búsqueda */}
          {debouncedQuery.length >= 2 && (
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
              {searchResults.length === 0 && !searching ? (
                <div className="py-10 text-center text-sm text-gray-400">
                  Sin resultados para "{debouncedQuery}"
                  <p className="text-xs mt-2 text-gray-400">
                    Probá agregar la talla al final (ej: camiseta entrenamiento niño t 14)
                  </p>
                </div>
              ) : (
                <>
                  {searchResults.length > 1 && (
                    <div className="px-4 py-2 bg-gray-50 border-b border-gray-100 text-xs text-gray-500">
                      {searchResults.length} resultados
                      {searchResults.length >= 50 && ' (mostrando los primeros 50)'}
                      {' — '}escribí la talla al final para filtrar
                    </div>
                  )}
                <div className="divide-y divide-gray-100 max-h-[28rem] overflow-y-auto">
                  {searchResults.map((product) => {
                    const priceEntry = product.productPrices.find(
                      (pp) => pp.paymentMethod.id === priceListId,
                    );
                    const hasPrice = !!priceEntry && parseFloat(priceEntry.price) > 0;
                    const priceDisplay = hasPrice
                      ? `$${parseFloat(priceEntry!.price).toLocaleString('es-AR', { minimumFractionDigits: 2 })}`
                      : 'Sin precio';
                    const outOfStock = product.currentStock <= 0;

                    return (
                      <button
                        key={product.id}
                        type="button"
                        disabled={!hasPrice || outOfStock}
                        onClick={() => addToCart(product)}
                        className="w-full flex items-center justify-between px-4 py-3.5 hover:bg-brand-50 transition-colors text-left disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <div>
                          <p className="text-sm font-medium text-gray-900">{product.name}</p>
                          <p className="text-xs text-gray-400 mt-0.5">{product.internalCode}</p>
                        </div>
                        <div className="text-right ml-4 flex-shrink-0">
                          <p
                            className={`text-sm font-bold ${
                              hasPrice ? 'text-gray-900' : 'text-gray-400'
                            }`}
                          >
                            {priceDisplay}
                          </p>
                          <p
                            className={`text-xs mt-0.5 ${
                              outOfStock
                                ? 'text-red-500 font-medium'
                                : product.currentStock <= product.minStock
                                ? 'text-yellow-600'
                                : 'text-gray-400'
                            }`}
                          >
                            {outOfStock ? 'Sin stock' : `Stock: ${product.currentStock} ${product.unit}`}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
                </>
              )}
            </div>
          )}

          {/* Estado vacío */}
          {debouncedQuery.length < 2 && cart.length === 0 && (
            <div className="bg-white rounded-xl border border-dashed border-gray-200 py-20 text-center">
              <ShoppingCart className="h-12 w-12 text-gray-200 mx-auto mb-3" />
              <p className="text-sm text-gray-400">Buscá un producto para comenzar</p>
              {!priceListId && (
                <p className="text-xs text-yellow-600 mt-2">
                  ↑ Seleccioná una lista de precios primero
                </p>
              )}
            </div>
          )}
        </div>

        {/* ─── Columna derecha: carrito + pagos ─── */}
        <div className="w-full lg:w-80 xl:w-96 lg:flex-shrink-0 space-y-3">
          {/* Carrito */}
          {cart.length > 0 && (
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
              <div className="px-4 py-3 border-b border-gray-100 flex items-center justify-between">
                <span className="text-sm font-semibold text-gray-700">Carrito</span>
                <span className="text-xs text-gray-400">
                  {cart.length} {cart.length === 1 ? 'producto' : 'productos'}
                </span>
              </div>

              <div className="divide-y divide-gray-100 max-h-72 overflow-y-auto">
                {cart.map((item, index) => {
                  const line = effectiveLines[index];
                  const unitPrice = line.unitPrice;
                  const lineTotal = line.lineTotal;
                  const listUnitPrice = line.listUnitPrice;
                  const noPrice = !item.isMisc && getPrice(item, priceListId) === 0 && priceListId;

                  return (
                    <div key={item.cartKey} className="px-4 py-3">
                      <div className="flex justify-between items-start mb-2">
                        <div className="flex-1 pr-2 min-w-0">
                          <p
                            className={`text-sm font-medium leading-tight truncate ${
                              noPrice ? 'text-red-500' : 'text-gray-900'
                            }`}
                          >
                            {itemDisplayName(item)}
                          </p>
                          <p className="text-xs text-gray-400">
                            {item.isMisc ? 'Ítem ocasional' : item.internalCode}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => removeFromCart(item.cartKey)}
                          className="text-gray-300 hover:text-red-500 transition-colors flex-shrink-0"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <div className="flex items-center justify-between">
                        {/* Qty stepper */}
                        <div className="flex items-center border border-gray-200 rounded-lg overflow-hidden">
                          <button
                            type="button"
                            onClick={() => updateQty(item.cartKey, item.quantity - 1)}
                            className="px-2 py-1.5 hover:bg-gray-50 text-gray-500"
                          >
                            <Minus className="h-3 w-3" />
                          </button>
                          <input
                            type="number"
                            min="1"
                            value={item.quantity}
                            onChange={(e) =>
                              updateQty(item.cartKey, parseInt(e.target.value) || 1)
                            }
                            className="w-10 text-center text-sm border-x border-gray-200 py-1.5 focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => updateQty(item.cartKey, item.quantity + 1)}
                            className="px-2 py-1.5 hover:bg-gray-50 text-gray-500"
                          >
                            <Plus className="h-3 w-3" />
                          </button>
                        </div>

                        {/* Precio */}
                        <div className="text-right">
                          {noPrice ? (
                            <span className="text-xs text-red-500 font-medium">Sin precio</span>
                          ) : (
                            <>
                              <p className="text-sm font-bold text-gray-900">{fmt(lineTotal)}</p>
                              {listUnitPrice != null && listUnitPrice > unitPrice ? (
                                <p className="text-xs text-gray-400">
                                  <span className="line-through">{fmt(listUnitPrice)}</span>{' '}
                                  <span className="text-green-600 font-medium">
                                    {fmt(unitPrice)}
                                  </span>{' '}
                                  × {item.quantity}
                                </p>
                              ) : (
                                <p className="text-xs text-gray-400">
                                  {listUnitPrice != null && line.lineDiscount > 0 && (
                                    <span className="text-green-600 font-medium mr-1">Promo</span>
                                  )}
                                  {fmt(unitPrice)} × {item.quantity}
                                </p>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Totales */}
          {cart.length > 0 && (
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-4 space-y-3">
              {/* Promoción */}
              {availablePromos.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <label className="text-sm text-gray-500 flex-shrink-0 w-24">Promoción:</label>
                    <select
                      value={promotionId}
                      onChange={(e) => selectPromotion(e.target.value)}
                      className="flex-1 min-w-0 border border-gray-300 rounded-md px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                    >
                      <option value="">Sin promoción</option>
                      {promoOptions.map((option) => (
                        <option
                          key={option.promo.id}
                          value={option.promo.id}
                          disabled={!option.eligibility.ok}
                        >
                          {option.promo.name} · {promotionEffectLabel(option.promo)}
                          {option.eligibility.ok ? '' : ` — ${option.eligibility.reason}`}
                        </option>
                      ))}
                    </select>
                  </div>

                  {promoPricing && promoAutoApplied && (
                    <div className="flex items-start gap-2 bg-green-50 border border-green-200 rounded-lg px-3 py-2 text-xs text-green-800">
                      <BadgePercent className="h-3.5 w-3.5 flex-shrink-0 mt-0.5" />
                      <span className="flex-1">
                        Promo aplicada: <strong>{selectedPromo?.promo.name}</strong>
                      </span>
                      <button
                        type="button"
                        onClick={() => selectPromotion('')}
                        className="text-green-700 hover:text-red-500 font-medium"
                      >
                        Quitar
                      </button>
                    </div>
                  )}

                  {promoError && (
                    <div className="flex items-start gap-2 bg-red-50 border border-red-200 rounded-lg px-3 py-2 text-xs text-red-700">
                      <AlertCircle className="h-3.5 w-3.5 flex-shrink-0 mt-0.5" />
                      <span className="flex-1">{promoError}</span>
                      <button
                        type="button"
                        onClick={() => selectPromotion('')}
                        className="text-red-600 hover:text-red-800 font-medium"
                      >
                        Quitar
                      </button>
                    </div>
                  )}

                  {promoNotice && (
                    <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-800">
                      <AlertCircle className="h-3.5 w-3.5 flex-shrink-0 mt-0.5" />
                      <span className="flex-1">{promoNotice}</span>
                      <button
                        type="button"
                        onClick={() => setPromoNotice('')}
                        className="text-amber-700 hover:text-amber-900 font-medium"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}

                  {promoWarning && (
                    <p className="text-xs text-amber-600">{promoWarning}</p>
                  )}
                </div>
              )}

              {/* Descuento global */}
              <div className="flex items-center gap-2">
                <label className="text-sm text-gray-500 flex-shrink-0 w-24">Descuento:</label>
                <div className="relative flex-1">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm pointer-events-none">
                    $
                  </span>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={globalDiscount}
                    onChange={(e) => setGlobalDiscount(e.target.value)}
                    placeholder="0"
                    className="w-full pl-7 pr-3 py-1.5 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                  />
                </div>
              </div>

              <div className="flex justify-between text-sm text-gray-500">
                <span>Subtotal</span>
                <span>{fmt(baseSubtotal)}</span>
              </div>
              {promoSavings > 0 && selectedPromo && (
                <div className="flex justify-between text-sm text-green-600">
                  <span className="truncate pr-2">Promo {selectedPromo.promo.name}</span>
                  <span className="flex-shrink-0">-{fmt(promoSavings)}</span>
                </div>
              )}
              {discount > 0 && (
                <div className="flex justify-between text-sm text-red-500">
                  <span>Descuento</span>
                  <span>-{fmt(discount)}</span>
                </div>
              )}
              <div className="flex justify-between border-t border-gray-200 pt-2">
                <span className="font-bold text-gray-900 text-base">Total</span>
                <span className="text-2xl font-black text-brand-700">{fmt(totalAmount)}</span>
              </div>
            </div>
          )}

          {/* Cobros */}
          {cart.length > 0 && (
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
              <div className="px-4 py-3 border-b border-gray-100">
                <span className="text-sm font-semibold text-gray-700">Cobros</span>
              </div>
              <div className="p-4 space-y-2">
                {payments.map((row) => (
                  <div key={row.rowId} className="flex gap-2 items-center">
                    <select
                      value={row.methodId}
                      onChange={(e) => updatePayment(row.rowId, 'methodId', e.target.value)}
                      className="flex-1 border border-gray-300 rounded-md text-sm px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-brand-500 min-w-0"
                    >
                      <option value="">Método...</option>
                      {paymentMethods.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                        </option>
                      ))}
                    </select>

                    <div className="relative w-24">
                      <span className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400 text-sm pointer-events-none">
                        $
                      </span>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={row.amount}
                        onChange={(e) => updatePayment(row.rowId, 'amount', e.target.value)}
                        onFocus={() => {
                          const pm = paymentMethods.find((m) => m.id === row.methodId);
                          if (pm?.code === 'CREDIT_ACCOUNT' && payments.length === 1) return;
                          if (!row.amount && remaining > 0.005) fillRemaining(row.rowId);
                        }}
                        readOnly={isSingleCreditAccountPayment}
                        placeholder="0"
                        className={`w-full pl-5 pr-2 py-1.5 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 ${isSingleCreditAccountPayment ? 'bg-gray-50 text-gray-700' : ''}`}
                      />
                    </div>

                    {payments.length > 1 && (
                      <button
                        type="button"
                        onClick={() => removePaymentRow(row.rowId)}
                        className="text-gray-300 hover:text-red-500 transition-colors"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))}

                <button
                  type="button"
                  onClick={addPaymentRow}
                  className="text-xs text-brand-600 hover:text-brand-700 font-medium flex items-center gap-1 mt-1"
                >
                  <Plus className="h-3 w-3" /> Agregar método de pago
                </button>

                {/* Crédito por devolución (cambio de producto) */}
                {exchangeCreditMethod && !exchangeReturnId && (
                  <div className="flex gap-2 items-center bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-1">
                    <ArrowLeftRight className="h-3.5 w-3.5 text-amber-600 flex-shrink-0" />
                    <span className="text-xs text-amber-700 font-medium flex-1 whitespace-nowrap">Crédito cambio</span>
                    <div className="relative w-24">
                      <span className="absolute left-2 top-1/2 -translate-y-1/2 text-amber-500 text-sm pointer-events-none">$</span>
                      <input
                        type="number"
                        min="0"
                        max={totalAmount}
                        step="0.01"
                        value={exchangeCredit}
                        onChange={(e) => setExchangeCredit(e.target.value)}
                        placeholder="0"
                        className="w-full pl-5 pr-2 py-1.5 border border-amber-300 rounded-md text-sm bg-white focus:outline-none focus:ring-2 focus:ring-amber-400"
                      />
                    </div>
                  </div>
                )}

                {exchangeReturnId && linkedReturn && !linkedReturn.replacementSaleId && exchangeCreditAmount > 0 && (
                  <div className="flex justify-between text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-1">
                    <span>Crédito por cambio (no ingresa a caja)</span>
                    <span className="font-semibold tabular-nums">{fmt(exchangeCreditAmount)}</span>
                  </div>
                )}

                {/* Balance restante / cambio */}
                {totalAmount > 0 && (
                  <div
                    className={`flex justify-between text-sm font-semibold pt-2 border-t border-gray-100 ${
                      Math.abs(remaining) < 0.01
                        ? 'text-green-600'
                        : remaining > 0
                        ? 'text-red-600'
                        : 'text-yellow-600'
                    }`}
                  >
                    <span>
                      {Math.abs(remaining) < 0.01
                        ? '✓ Listo'
                        : remaining > 0
                        ? 'Pendiente'
                        : isSingleCreditAccountPayment
                        ? 'Revisá el monto'
                        : 'Cambio'}
                    </span>
                    {Math.abs(remaining) > 0.01 && <span>{fmt(Math.abs(remaining))}</span>}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Error */}
          {formError && (
            <div className="flex items-start gap-2 p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
              <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" />
              <span>{formError}</span>
            </div>
          )}

          {/* Notas */}
          {cart.length > 0 && (
            <textarea
              rows={2}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 resize-none bg-white"
              placeholder="Notas opcionales..."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          )}

          {/* Botón confirmar – sticky en mobile, normal en desktop */}
          <div className="sticky bottom-0 pb-2 pt-1 bg-transparent lg:static lg:pb-0 lg:pt-0">
            <Button
              className="w-full"
              size="lg"
              disabled={cart.length === 0 || !priceListId || !!promoError}
              isLoading={createMut.isPending}
              onClick={handleSubmit}
            >
              Confirmar venta · {fmt(totalAmount)}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
