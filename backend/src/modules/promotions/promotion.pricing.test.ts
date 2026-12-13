/**
 * Pruebas del motor de promociones.
 * Se corre con: npx ts-node --project tsconfig.prisma.json src/modules/promotions/promotion.pricing.test.ts
 */

import assert from 'assert';
import {
  applyPromotion,
  argentinaDayOfWeek,
  argentinaEndOfDay,
  argentinaStartOfDay,
  isPromotionEligible,
  paymentsAllowed,
  round2,
  type PricingItem,
  type PromotionRules,
} from './promotion.pricing';

const CASH_LIST = 'list-cash';
const PUBLIC_LIST = 'list-public';
const TRANSFER = 'pm-transfer';
const CARD = 'pm-card';
const EXCHANGE = 'pm-exchange';

let passed = 0;

function test(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`  FALLÓ  ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

function promo(overrides: Partial<PromotionRules>): PromotionRules {
  return {
    type: 'PRICE_LIST',
    isActive: true,
    paymentMethodIds: [],
    priceListIds: [],
    productIds: [],
    daysOfWeek: [],
    ...overrides,
  };
}

/** Producto a $1200 en Público Otros y $1000 en Efectivo */
function item(overrides: Partial<PricingItem> = {}): PricingItem {
  return {
    productId: 'prod-1',
    quantity: 1,
    unitPrice: 1200,
    pricesByPriceList: { [PUBLIC_LIST]: 1200, [CASH_LIST]: 1000 },
    appliedPriceListCode: 'PUBLIC',
    ...overrides,
  };
}

console.log('\nPRICE_LIST');

test('cobra el precio de la lista destino', () => {
  const result = applyPromotion(
    promo({ type: 'PRICE_LIST', targetPriceListId: CASH_LIST, targetPriceListCode: 'CASH' }),
    [item({ quantity: 2 })],
    PUBLIC_LIST,
  );

  assert.strictEqual(result.lines[0].unitPrice, 1000);
  assert.strictEqual(result.lines[0].listUnitPrice, 1200);
  assert.strictEqual(result.lines[0].appliedPriceListCode, 'CASH');
  assert.strictEqual(result.lines[0].applied, true);
  assert.strictEqual(result.savings, 400);
});

test('nunca sube el precio si la lista destino es más cara', () => {
  const result = applyPromotion(
    promo({ type: 'PRICE_LIST', targetPriceListId: PUBLIC_LIST, targetPriceListCode: 'PUBLIC' }),
    [item({ unitPrice: 1000, appliedPriceListCode: 'CASH' })],
    CASH_LIST,
  );

  assert.strictEqual(result.lines[0].unitPrice, 1000);
  assert.strictEqual(result.lines[0].applied, false);
  assert.strictEqual(result.lines[0].listUnitPrice, null);
  assert.strictEqual(result.savings, 0);
});

test('sin precio cargado en la lista destino deja el precio base', () => {
  const result = applyPromotion(
    promo({ type: 'PRICE_LIST', targetPriceListId: 'list-wholesale' }),
    [item()],
    PUBLIC_LIST,
  );

  assert.strictEqual(result.lines[0].unitPrice, 1200);
  assert.strictEqual(result.lines[0].applied, false);
});

test('precio 0 en la lista destino no regala el producto', () => {
  const result = applyPromotion(
    promo({ type: 'PRICE_LIST', targetPriceListId: CASH_LIST }),
    [item({ pricesByPriceList: { [PUBLIC_LIST]: 1200, [CASH_LIST]: 0 } })],
    PUBLIC_LIST,
  );

  assert.strictEqual(result.lines[0].unitPrice, 1200);
  assert.strictEqual(result.lines[0].applied, false);
});

test('los ítems ocasionales quedan afuera', () => {
  const result = applyPromotion(
    promo({ type: 'PRICE_LIST', targetPriceListId: CASH_LIST }),
    [
      item({ customName: 'Arreglo de cierre', pricesByPriceList: {} }),
      item({ appliedPriceListCode: 'MISC', pricesByPriceList: {} }),
    ],
    PUBLIC_LIST,
  );

  assert.deepStrictEqual(
    result.lines.map((l) => l.applied),
    [false, false],
  );
});

test('un ítem sin precio de catálogo queda afuera', () => {
  const result = applyPromotion(
    promo({ type: 'PERCENT_OFF', percent: 20 }),
    [item({ promotable: false })],
    PUBLIC_LIST,
  );

  assert.strictEqual(result.lines[0].unitPrice, 1200);
  assert.strictEqual(result.lines[0].applied, false);
  assert.strictEqual(result.savings, 0);
});

test('productIds limita la promo a esos productos', () => {
  const result = applyPromotion(
    promo({ type: 'PRICE_LIST', targetPriceListId: CASH_LIST, productIds: ['prod-1'] }),
    [item(), item({ productId: 'prod-2' })],
    PUBLIC_LIST,
  );

  assert.strictEqual(result.lines[0].applied, true);
  assert.strictEqual(result.lines[1].applied, false);
  assert.strictEqual(result.savings, 200);
});

console.log('\nPERCENT_OFF');

test('descuenta el porcentaje y redondea a 2 decimales', () => {
  const result = applyPromotion(
    promo({ type: 'PERCENT_OFF', percent: 15 }),
    [item({ unitPrice: 999.99, quantity: 3 })],
    PUBLIC_LIST,
  );

  // 999.99 * 0.85 = 849.9915 → 849.99
  assert.strictEqual(result.lines[0].unitPrice, 849.99);
  assert.strictEqual(result.lines[0].listUnitPrice, 999.99);
  assert.strictEqual(result.savings, 450);
});

test('redondeo de medio centavo hacia arriba', () => {
  const result = applyPromotion(
    promo({ type: 'PERCENT_OFF', percent: 10 }),
    [item({ unitPrice: 100.05 })],
    PUBLIC_LIST,
  );

  // 100.05 * 0.9 = 90.045 → 90.05
  assert.strictEqual(result.lines[0].unitPrice, 90.05);
});

console.log('\nBUY_X_PAY_Y');

test('3x2 regala una unidad por cada 3', () => {
  const result = applyPromotion(
    promo({ type: 'BUY_X_PAY_Y', buyQuantity: 3, payQuantity: 2 }),
    [item({ unitPrice: 500, quantity: 7 })],
    PUBLIC_LIST,
  );

  // floor(7/3) = 2 unidades gratis
  assert.strictEqual(result.lines[0].unitPrice, 500);
  assert.strictEqual(result.lines[0].lineDiscount, 1000);
  assert.strictEqual(result.savings, 1000);
});

test('sin la cantidad mínima no descuenta nada', () => {
  const result = applyPromotion(
    promo({ type: 'BUY_X_PAY_Y', buyQuantity: 3, payQuantity: 2 }),
    [item({ unitPrice: 500, quantity: 2 })],
    PUBLIC_LIST,
  );

  assert.strictEqual(result.lines[0].applied, false);
  assert.strictEqual(result.savings, 0);
});

console.log('\nAMOUNT_OFF');

test('descuenta un monto fijo sin tocar las líneas', () => {
  const result = applyPromotion(
    promo({ type: 'AMOUNT_OFF', amount: 5000 }),
    [item({ unitPrice: 10000 })],
    PUBLIC_LIST,
  );

  assert.strictEqual(result.lines[0].unitPrice, 10000);
  assert.strictEqual(result.lines[0].listUnitPrice, null);
  assert.strictEqual(result.orderDiscount, 5000);
  assert.strictEqual(result.savings, 5000);
});

test('el descuento no puede superar el subtotal alcanzado', () => {
  const result = applyPromotion(
    promo({ type: 'AMOUNT_OFF', amount: 5000 }),
    [item({ unitPrice: 1200 })],
    PUBLIC_LIST,
  );

  assert.strictEqual(result.orderDiscount, 1200);
});

console.log('\nMedios de pago');

test('rechaza un medio de pago no habilitado', () => {
  const rules = promo({ paymentMethodIds: [TRANSFER, CARD] });

  assert.strictEqual(paymentsAllowed(rules, [{ id: TRANSFER, code: 'TRANSFER' }]).ok, true);
  assert.strictEqual(paymentsAllowed(rules, [{ id: 'pm-cash', code: 'CASH' }]).ok, false);
});

test('mezcla con un medio no habilitado también se rechaza', () => {
  const rules = promo({ paymentMethodIds: [TRANSFER] });
  const result = paymentsAllowed(rules, [
    { id: TRANSFER, code: 'TRANSFER' },
    { id: 'pm-cash', code: 'CASH' },
  ]);

  assert.strictEqual(result.ok, false);
});

test('el crédito por devolución no bloquea la promo', () => {
  const rules = promo({ paymentMethodIds: [TRANSFER] });
  const result = paymentsAllowed(rules, [
    { id: TRANSFER, code: 'TRANSFER' },
    { id: EXCHANGE, code: 'EXCHANGE_CREDIT' },
  ]);

  assert.strictEqual(result.ok, true);
});

test('sin restricción acepta cualquier medio', () => {
  assert.strictEqual(paymentsAllowed(promo({}), [{ id: 'pm-cash', code: 'CASH' }]).ok, true);
});

console.log('\nElegibilidad');

const ctx = { now: new Date('2026-12-12T15:00:00.000Z'), basePriceListId: PUBLIC_LIST, baseSubtotal: 10000 };

test('una promo desactivada no aplica', () => {
  assert.strictEqual(isPromotionEligible(promo({ isActive: false }), ctx).ok, false);
});

test('respeta el rango de fechas', () => {
  const vigente = promo({
    startsAt: argentinaStartOfDay('2026-12-01'),
    endsAt: argentinaEndOfDay('2026-12-31'),
  });
  assert.strictEqual(isPromotionEligible(vigente, ctx).ok, true);

  const vencida = promo({ endsAt: argentinaEndOfDay('2026-12-11') });
  assert.strictEqual(isPromotionEligible(vencida, ctx).ok, false);

  const futura = promo({ startsAt: argentinaStartOfDay('2026-12-13') });
  assert.strictEqual(isPromotionEligible(futura, ctx).ok, false);
});

test('el último día de vigencia vale hasta la noche en hora argentina', () => {
  const promoHoy = promo({ endsAt: argentinaEndOfDay('2026-12-12') });
  // 2026-12-12 23:30 de Argentina = 2026-12-13 02:30 UTC
  const lateNight = new Date('2026-12-13T02:30:00.000Z');

  assert.strictEqual(isPromotionEligible(promoHoy, { ...ctx, now: lateNight }).ok, true);
});

test('el día de la semana se evalúa en hora argentina', () => {
  // 2026-12-13T02:00:00Z es sábado 23:00 en Argentina
  const saturdayNight = new Date('2026-12-13T02:00:00.000Z');
  assert.strictEqual(argentinaDayOfWeek(saturdayNight), 6);

  const soloSabados = promo({ daysOfWeek: [6] });
  assert.strictEqual(isPromotionEligible(soloSabados, { ...ctx, now: saturdayNight }).ok, true);

  const soloDomingos = promo({ daysOfWeek: [0] });
  assert.strictEqual(isPromotionEligible(soloDomingos, { ...ctx, now: saturdayNight }).ok, false);
});

test('respeta la lista de precios base', () => {
  const soloPublico = promo({ priceListIds: [PUBLIC_LIST] });
  assert.strictEqual(isPromotionEligible(soloPublico, ctx).ok, true);
  assert.strictEqual(
    isPromotionEligible(soloPublico, { ...ctx, basePriceListId: CASH_LIST }).ok,
    false,
  );
});

test('respeta la compra mínima', () => {
  const conMinimo = promo({ minPurchaseAmount: 10000 });
  assert.strictEqual(isPromotionEligible(conMinimo, ctx).ok, true);
  assert.strictEqual(isPromotionEligible(conMinimo, { ...ctx, baseSubtotal: 9999 }).ok, false);
});

console.log('\nRedondeo');

test('round2 corta en el centavo', () => {
  assert.strictEqual(round2(1.005), 1.01);
  assert.strictEqual(round2(1.004), 1.0);
  assert.strictEqual(round2(0.615), 0.62);
  assert.strictEqual(round2(1234.5649), 1234.56);
});

console.log(`\n${passed} pruebas OK${process.exitCode ? ' (con fallas)' : ''}\n`);
