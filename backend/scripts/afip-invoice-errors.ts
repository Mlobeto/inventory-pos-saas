/**
 * Lista las facturas electrónicas con status ERROR a partir de una fecha, con el
 * mensaje devuelto por AFIP, para saber cuáles hay que reintentar.
 *
 * Uso:  npm run afip:errores [-- YYYY-MM-DD]
 * Por defecto arranca el 2026-12-01 (entrada en vigencia de la RG 5616/2024).
 */
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';

dotenv.config();

const prisma = new PrismaClient();

async function main() {
  const since = new Date(`${process.argv[2] ?? '2026-12-01'}T00:00:00.000-03:00`);

  const invoices = await prisma.afipInvoice.findMany({
    where: { status: 'ERROR', createdAt: { gte: since } },
    orderBy: { createdAt: 'asc' },
    include: {
      sale: {
        select: {
          saleNumber: true,
          totalAmount: true,
          status: true,
          customer: { select: { name: true, taxId: true, ivaCondition: true } },
        },
      },
    },
  });

  console.log(`Facturas con ERROR desde ${since.toISOString().slice(0, 10)}: ${invoices.length}\n`);

  for (const inv of invoices) {
    const c = inv.sale?.customer;
    console.log(`Venta #${inv.sale?.saleNumber ?? '?'} · ${inv.createdAt.toISOString().slice(0, 16).replace('T', ' ')}`);
    console.log(`  Cliente: ${c?.name ?? 'Consumidor final'}${c?.taxId ? ` (${c.taxId})` : ''} · condición IVA: ${c?.ivaCondition ?? 'sin cargar'}`);
    console.log(`  DocTipo ${inv.docType} · DocNro ${inv.docNumber} · total ${inv.totalAmount.toString()}`);
    console.log(`  Error: ${inv.errorMessage ?? '(sin mensaje)'}`);
    console.log(`  Venta ${inv.sale?.status ?? '?'} — ${inv.sale?.status === 'COMPLETED' ? 'se puede reintentar' : 'no se puede facturar'}\n`);
  }

  const porMensaje = new Map<string, number>();
  for (const inv of invoices) {
    const key = (inv.errorMessage ?? '(sin mensaje)').slice(0, 120);
    porMensaje.set(key, (porMensaje.get(key) ?? 0) + 1);
  }

  if (porMensaje.size > 0) {
    console.log('Resumen por mensaje:');
    for (const [msg, count] of [...porMensaje.entries()].sort((a, b) => b[1] - a[1])) {
      console.log(`  ${count}×  ${msg}`);
    }
  }
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
