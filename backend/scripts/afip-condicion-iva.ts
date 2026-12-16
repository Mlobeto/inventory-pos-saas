/**
 * Consulta FEParamGetCondicionIvaReceptor en AFIP y muestra los códigos válidos
 * de condición frente al IVA del receptor (RG 5616/2024, obligatorio desde el
 * 1/12/2026 en el pedido de CAE).
 *
 * Uso:  npm run afip:condicion-iva
 *
 * Toma el certificado del primer tenant que tenga AFIP configurado y fuerza
 * homologación, así la consulta no depende del entorno productivo.
 * Requiere AFIP_SDK_ACCESS_TOKEN en el .env (token de app.afipsdk.com).
 */
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import { buildAfipClient, type AfipSettings } from '../src/modules/afip/afip.service';

dotenv.config();

const prisma = new PrismaClient();

interface CondicionIva {
  Id: number;
  Desc: string;
  Cmp_Clase: string;
}

async function main() {
  const tenants = await prisma.tenant.findMany({ select: { id: true, name: true, settings: true } });

  const found = tenants
    .map((t) => ({
      tenant: t,
      afip: (t.settings as Record<string, unknown> | null)?.afip as Record<string, unknown> | undefined,
    }))
    .find((t) => t.afip?.cuit && t.afip?.cert && t.afip?.key);

  if (!found) {
    console.error('Ningún tenant tiene CUIT + certificado + clave cargados en Configuración > AFIP.');
    console.error('Cargá el certificado en Configuración > AFIP y volvé a correr este script.');
    console.error('');
    console.error('Referencia (Factura C / clase C) según FEParamGetCondicionIvaReceptor:');
    console.error('  5  Consumidor Final');
    console.error('  1  IVA Responsable Inscripto');
    console.error('  6  Responsable Monotributo');
    console.error('  4  IVA Sujeto Exento');
    console.error('  13 Monotributista Social');
    process.exit(1);
  }

  const settings: AfipSettings = {
    cuit: String(found.afip!.cuit),
    cert: String(found.afip!.cert),
    key: String(found.afip!.key),
    pointOfSale: Number(found.afip!.pointOfSale ?? 1),
    production: false, // siempre homologación para este script
  };

  console.log(`Tenant: ${found.tenant.name}`);
  console.log(`CUIT:   ${settings.cuit}`);
  console.log('Entorno: homologación\n');

  const afip = buildAfipClient(settings);

  // Sin ClaseCmp AFIP devuelve toda la tabla; con 'C' filtra las válidas para Factura C.
  const result = await afip.ElectronicBilling.executeRequest('FEParamGetCondicionIvaReceptor', {
    ClaseCmp: 'C',
  });
  const raw = result?.ResultGet?.CondicionIvaReceptor ?? result?.ResultGet ?? result;
  const list: CondicionIva[] = (Array.isArray(raw) ? raw : [raw]).filter(Boolean);

  console.log('Id  Clases   Descripción');
  console.log('──  ───────  ─────────────────────────────────────────────');
  for (const c of list) {
    console.log(
      `${String(c.Id).padStart(2)}  ${String(c.Cmp_Clase ?? '').padEnd(7)}  ${c.Desc}`,
    );
  }

  const claseC = list.filter((c) => {
    const clases = String(c.Cmp_Clase ?? '')
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    return clases.length === 0 || clases.includes('C');
  });
  console.log(`\nVálidos para Factura C: ${claseC.map((c) => `${c.Id}=${c.Desc}`).join(' | ') || '(ninguno)'}`);
  console.log('\nJSON:');
  console.log(JSON.stringify(list, null, 2));
}

main()
  .catch((err) => {
    console.error('Error al consultar AFIP:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
