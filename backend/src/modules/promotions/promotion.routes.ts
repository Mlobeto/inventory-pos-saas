import { Router } from 'express';
import { z } from 'zod';
import { authMiddleware, requirePermission } from '../../core/middleware/auth.middleware';
import { tenancyMiddleware } from '../../core/tenancy/tenancy.middleware';
import { asyncHandler } from '../../core/middleware/asyncHandler';
import { validate } from '../../core/middleware/validate.middleware';
import { prisma } from '../../config/database';
import { successResponse } from '../../core/utils/response';
import { AppError } from '../../core/errors/AppError';
import { Prisma, PromotionType } from '@prisma/client';
import {
  argentinaDayOfWeek,
  argentinaEndOfDay,
  argentinaStartOfDay,
} from './promotion.pricing';

export const promotionRouter = Router();

promotionRouter.use(authMiddleware, tenancyMiddleware);

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

const dateOnly = z.string().regex(DATE_ONLY, 'Usá el formato YYYY-MM-DD');

const promotionSchema = z.object({
  name: z.string().trim().min(1, 'El nombre es requerido').max(120),
  description: z.string().trim().max(500).nullish(),
  type: z.nativeEnum(PromotionType),
  isActive: z.boolean().optional(),
  autoApply: z.boolean().optional(),

  targetPriceListId: z.string().min(1).nullish(),
  percent: z.number().nullish(),
  amount: z.number().nullish(),
  buyQuantity: z.number().int().nullish(),
  payQuantity: z.number().int().nullish(),

  paymentMethodIds: z.array(z.string().min(1)).optional(),
  priceListIds: z.array(z.string().min(1)).optional(),
  productIds: z.array(z.string().min(1)).optional(),
  daysOfWeek: z.array(z.number().int().min(0).max(6)).optional(),
  startsAt: dateOnly.nullish(),
  endsAt: dateOnly.nullish(),
  minPurchaseAmount: z.number().nonnegative().nullish(),
});

const promotionPatchSchema = promotionSchema.partial();

type PromotionInput = z.infer<typeof promotionSchema>;

/** Reglas obligatorias de cada tipo de promoción. */
function assertTypeRules(type: PromotionType, data: Partial<PromotionInput>): void {
  switch (type) {
    case PromotionType.PRICE_LIST:
      if (!data.targetPriceListId) {
        throw AppError.validation('Elegí la lista de precios que se va a cobrar');
      }
      break;

    case PromotionType.PERCENT_OFF:
      if (data.percent == null || data.percent <= 0 || data.percent > 100) {
        throw AppError.validation('El porcentaje debe estar entre 0 y 100');
      }
      break;

    case PromotionType.AMOUNT_OFF:
      if (data.amount == null || data.amount <= 0) {
        throw AppError.validation('El monto de descuento debe ser mayor a 0');
      }
      break;

    case PromotionType.BUY_X_PAY_Y:
      if (data.payQuantity == null || data.payQuantity < 1) {
        throw AppError.validation('La cantidad que se paga debe ser 1 o más');
      }
      if (data.buyQuantity == null || data.buyQuantity <= data.payQuantity) {
        throw AppError.validation('La cantidad que se lleva debe ser mayor a la que se paga');
      }
      break;
  }
}

/** Ningún id puede apuntar a datos de otro tenant. */
async function assertTenantReferences(
  tenantId: string,
  data: Partial<PromotionInput>,
): Promise<void> {
  if (data.targetPriceListId) {
    const target = await prisma.paymentMethod.findFirst({
      where: { id: data.targetPriceListId, tenantId, isPriceTier: true },
      select: { id: true },
    });
    if (!target) throw AppError.validation('La lista de precios a cobrar no existe');
  }

  if (data.priceListIds && data.priceListIds.length > 0) {
    const found = await prisma.paymentMethod.count({
      where: { id: { in: data.priceListIds }, tenantId, isPriceTier: true },
    });
    if (found !== new Set(data.priceListIds).size) {
      throw AppError.validation('Alguna de las listas de precios indicadas no existe');
    }
  }

  if (data.paymentMethodIds && data.paymentMethodIds.length > 0) {
    const found = await prisma.paymentMethod.count({
      where: { id: { in: data.paymentMethodIds }, tenantId },
    });
    if (found !== new Set(data.paymentMethodIds).size) {
      throw AppError.validation('Alguna de las formas de pago indicadas no existe');
    }
  }

  if (data.productIds && data.productIds.length > 0) {
    const found = await prisma.product.count({
      where: { id: { in: data.productIds }, tenantId, deletedAt: null },
    });
    if (found !== new Set(data.productIds).size) {
      throw AppError.validation('Alguno de los productos indicados no existe');
    }
  }
}

function assertDateRange(startsAt?: string | null, endsAt?: string | null): void {
  if (startsAt && endsAt && argentinaStartOfDay(startsAt) > argentinaEndOfDay(endsAt)) {
    throw AppError.validation('La fecha de inicio no puede ser posterior a la de fin');
  }
}

/** Solo se escriben los campos que corresponden al tipo elegido. */
function effectFields(type: PromotionType, data: Partial<PromotionInput>) {
  return {
    targetPriceListId: type === PromotionType.PRICE_LIST ? data.targetPriceListId ?? null : null,
    percent: type === PromotionType.PERCENT_OFF ? new Prisma.Decimal(data.percent!) : null,
    amount: type === PromotionType.AMOUNT_OFF ? new Prisma.Decimal(data.amount!) : null,
    buyQuantity: type === PromotionType.BUY_X_PAY_Y ? data.buyQuantity! : null,
    payQuantity: type === PromotionType.BUY_X_PAY_Y ? data.payQuantity! : null,
  };
}

const promotionInclude = {
  targetPriceList: { select: { id: true, code: true, name: true } },
} satisfies Prisma.PromotionInclude;

// GET /api/promotions
promotionRouter.get(
  '/',
  requirePermission('tenant:settings'),
  asyncHandler(async (req, res) => {
    const promotions = await prisma.promotion.findMany({
      where: { tenantId: req.tenantId, deletedAt: null },
      orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }],
      include: promotionInclude,
    });
    res.json(successResponse(promotions));
  }),
);

/**
 * GET /api/promotions/available
 * Promos que la caja puede ofrecer ahora: activas y vigentes por fecha y día.
 * Las condiciones que dependen del carrito se validan al confirmar la venta.
 */
promotionRouter.get(
  '/available',
  requirePermission('sales:create'),
  asyncHandler(async (req, res) => {
    const now = new Date();

    const promotions = await prisma.promotion.findMany({
      where: {
        tenantId: req.tenantId,
        deletedAt: null,
        isActive: true,
        AND: [
          { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
          { OR: [{ endsAt: null }, { endsAt: { gte: now } }] },
        ],
      },
      orderBy: [{ autoApply: 'desc' }, { name: 'asc' }],
      include: promotionInclude,
    });

    const today = argentinaDayOfWeek(now);
    const vigentes = promotions.filter(
      (p) => p.daysOfWeek.length === 0 || p.daysOfWeek.includes(today),
    );

    res.json(successResponse(vigentes));
  }),
);

// GET /api/promotions/:id
promotionRouter.get(
  '/:id',
  requirePermission('tenant:settings'),
  asyncHandler(async (req, res) => {
    const promotion = await prisma.promotion.findFirst({
      where: { id: req.params.id, tenantId: req.tenantId, deletedAt: null },
      include: promotionInclude,
    });
    if (!promotion) throw AppError.notFound('Promoción');
    res.json(successResponse(promotion));
  }),
);

// POST /api/promotions
promotionRouter.post(
  '/',
  requirePermission('tenant:settings'),
  validate(promotionSchema),
  asyncHandler(async (req, res) => {
    const data = req.body as PromotionInput;

    assertTypeRules(data.type, data);
    assertDateRange(data.startsAt, data.endsAt);
    await assertTenantReferences(req.tenantId, data);

    const promotion = await prisma.promotion.create({
      data: {
        tenantId: req.tenantId,
        name: data.name,
        description: data.description ?? null,
        type: data.type,
        isActive: data.isActive ?? true,
        autoApply: data.autoApply ?? false,
        ...effectFields(data.type, data),
        paymentMethodIds: data.paymentMethodIds ?? [],
        priceListIds: data.priceListIds ?? [],
        productIds: data.productIds ?? [],
        daysOfWeek: data.daysOfWeek ?? [],
        startsAt: data.startsAt ? argentinaStartOfDay(data.startsAt) : null,
        endsAt: data.endsAt ? argentinaEndOfDay(data.endsAt) : null,
        minPurchaseAmount:
          data.minPurchaseAmount != null ? new Prisma.Decimal(data.minPurchaseAmount) : null,
      },
      include: promotionInclude,
    });

    res.status(201).json(successResponse(promotion, 'Promoción creada'));
  }),
);

// PATCH /api/promotions/:id
promotionRouter.patch(
  '/:id',
  requirePermission('tenant:settings'),
  validate(promotionPatchSchema),
  asyncHandler(async (req, res) => {
    const existing = await prisma.promotion.findFirst({
      where: { id: req.params.id, tenantId: req.tenantId, deletedAt: null },
    });
    if (!existing) throw AppError.notFound('Promoción');

    const patch = req.body as Partial<PromotionInput>;

    // El tipo define qué campos de efecto valen, así que se valida el resultado final
    const type = patch.type ?? existing.type;
    const merged: Partial<PromotionInput> = {
      targetPriceListId: patch.targetPriceListId ?? existing.targetPriceListId,
      percent: patch.percent ?? (existing.percent != null ? Number(existing.percent) : null),
      amount: patch.amount ?? (existing.amount != null ? Number(existing.amount) : null),
      buyQuantity: patch.buyQuantity ?? existing.buyQuantity,
      payQuantity: patch.payQuantity ?? existing.payQuantity,
      paymentMethodIds: patch.paymentMethodIds,
      priceListIds: patch.priceListIds,
      productIds: patch.productIds,
    };

    assertTypeRules(type, merged);
    await assertTenantReferences(req.tenantId, merged);

    const startsAt = patch.startsAt !== undefined ? patch.startsAt : undefined;
    const endsAt = patch.endsAt !== undefined ? patch.endsAt : undefined;
    assertDateRange(
      startsAt !== undefined
        ? startsAt
        : existing.startsAt?.toISOString().slice(0, 10) ?? null,
      endsAt !== undefined ? endsAt : existing.endsAt?.toISOString().slice(0, 10) ?? null,
    );

    const promotion = await prisma.promotion.update({
      where: { id: existing.id },
      data: {
        ...(patch.name !== undefined && { name: patch.name }),
        ...(patch.description !== undefined && { description: patch.description ?? null }),
        ...(patch.isActive !== undefined && { isActive: patch.isActive }),
        ...(patch.autoApply !== undefined && { autoApply: patch.autoApply }),
        type,
        ...effectFields(type, merged),
        ...(patch.paymentMethodIds !== undefined && { paymentMethodIds: patch.paymentMethodIds }),
        ...(patch.priceListIds !== undefined && { priceListIds: patch.priceListIds }),
        ...(patch.productIds !== undefined && { productIds: patch.productIds }),
        ...(patch.daysOfWeek !== undefined && { daysOfWeek: patch.daysOfWeek }),
        ...(startsAt !== undefined && {
          startsAt: startsAt ? argentinaStartOfDay(startsAt) : null,
        }),
        ...(endsAt !== undefined && { endsAt: endsAt ? argentinaEndOfDay(endsAt) : null }),
        ...(patch.minPurchaseAmount !== undefined && {
          minPurchaseAmount:
            patch.minPurchaseAmount != null
              ? new Prisma.Decimal(patch.minPurchaseAmount)
              : null,
        }),
      },
      include: promotionInclude,
    });

    res.json(successResponse(promotion, 'Promoción actualizada'));
  }),
);

// DELETE /api/promotions/:id — soft delete
promotionRouter.delete(
  '/:id',
  requirePermission('tenant:settings'),
  asyncHandler(async (req, res) => {
    const existing = await prisma.promotion.findFirst({
      where: { id: req.params.id, tenantId: req.tenantId, deletedAt: null },
    });
    if (!existing) throw AppError.notFound('Promoción');

    await prisma.promotion.update({
      where: { id: existing.id },
      data: { deletedAt: new Date(), isActive: false },
    });

    res.json(successResponse(null, 'Promoción eliminada'));
  }),
);
