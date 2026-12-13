-- Condición frente al IVA del receptor (código ARCA).
-- Obligatoria en el pedido de CAE desde el 1/12/2026 (RG 5616/2024, WSFEv1 v4.8).
-- Aditivo: columna opcional, las ventas existentes no cambian.

-- AlterTable
ALTER TABLE "Customer" ADD COLUMN "ivaCondition" INTEGER;
