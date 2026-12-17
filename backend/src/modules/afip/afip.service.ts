/**
 * afip.service.ts
 * Servicio de integración con AFIP Web Services (WSAA + WSFE).
 *
 * Configuración por tenant (guardada en Tenant.settings.afip):
 *   cuit         {string}  CUIT del emisor (11 dígitos, sin guiones)
 *   cert         {string}  Certificado en formato PEM
 *   key          {string}  Clave privada en formato PEM
 *   pointOfSale  {number}  Número de punto de venta (ej: 1)
 *   production   {boolean} true = producción, false = homologación/testing
 *
 * Para obtener el certificado digital:
 *   1. Generar CSR: openssl req -new -newkey rsa:2048 -keyout key.pem -out csr.pem
 *   2. Subir el CSR en https://auth.afip.gob.ar/contribuyente/ → Administrar CUIT
 *   3. Descargar el certificado .crt y convertirlo a PEM
 *   4. Guardar cert y key en Configuración > AFIP
 */

import path from 'path';
import fs from 'fs';
import { generateKeyPair } from 'crypto';
import { promisify } from 'util';
import * as forge from 'node-forge';
import QRCode from 'qrcode';
import { prisma } from '../../config/database';
import { env } from '../../config/env';
import { AppError } from '../../core/errors/AppError';
import { logger } from '../../core/utils/logger';

const generateKeyPairAsync = promisify(generateKeyPair);

// ─── Types ────────────────────────────────────────────────────────────────────

export interface AfipSettings {
  cuit: string;
  cert?: string;
  key?: string;
  pointOfSale: number;
  production: boolean;
}

export interface AfipInvoiceResult {
  id: string;
  tenantId: string;
  saleId: string;
  invoiceType: number;
  pointOfSale: number;
  invoiceNumber: number;
  concept: number;
  invoiceDate: string;
  docType: number;
  docNumber: string;
  totalAmount: string;
  cae: string | null;
  caeExpiry: string | null;
  status: string;
  errorMessage: string | null;
  qrCode?: string; // base64 PNG del QR AFIP
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

export async function getTenantAfipSettings(tenantId: string): Promise<AfipSettings> {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { settings: true },
  });

  const settings = (tenant?.settings as Record<string, unknown> | null)?.afip as
    | Record<string, unknown>
    | undefined;

  if (!settings?.cuit) {
    throw AppError.validation(
      'AFIP no configurado. Ingresá el CUIT en Configuración > AFIP.',
    );
  }

  return {
    cuit: String(settings.cuit),
    cert: settings.cert ? String(settings.cert) : undefined,
    key: settings.key ? String(settings.key) : undefined,
    pointOfSale: Number(settings.pointOfSale ?? 1),
    production: Boolean(settings.production ?? false),
  };
}

// ─── CSR Generation ───────────────────────────────────────────────────────────

/**
 * Genera un par de claves RSA 2048-bit y un CSR (Certificate Signing Request)
 * para el tenant indicado. La clave privada se persiste en Tenant.settings.afip.key
 * y el CSR en .csr. El certificado anterior queda invalidado.
 */
export async function generateCsrForTenant(
  tenantId: string,
  cuit: string,
  businessName: string,
): Promise<{ csr: string }> {
  // Non-blocking key generation via Node.js native crypto (uses libuv thread pool)
  const { privateKey: privateKeyPem } = await generateKeyPairAsync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, // RSA PRIVATE KEY — compatible with AFIP
  });

  // Derive public key from private key and build the CSR using node-forge
  const privKey = forge.pki.privateKeyFromPem(privateKeyPem as string) as forge.pki.rsa.PrivateKey;
  const pubKey = forge.pki.rsa.setPublicKey(privKey.n, privKey.e);

  const csr = forge.pki.createCertificationRequest();
  csr.publicKey = pubKey;
  // ARCA exige serialNumber = "CUIT <cuit>" (palabra CUIT + espacio + número).
  // commonName es el nombre del sistema; organizationName la razón social.
  csr.setSubject([
    { name: 'countryName', value: 'AR' },
    { name: 'organizationName', value: businessName || `CUIT ${cuit}` },
    { name: 'commonName', value: 'facturacion' },
    { name: 'serialNumber', type: '2.5.4.5', value: `CUIT ${cuit}` },
  ]);
  csr.sign(privKey, forge.md.sha256.create());

  const csrPem = forge.pki.certificationRequestToPem(csr);

  // Persist key + CSR (clear old cert since keys changed)
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { settings: true },
  });
  const currentSettings = (tenant?.settings as Record<string, unknown> | null) ?? {};
  const currentAfip = (currentSettings.afip as Record<string, unknown>) ?? {};

  await prisma.tenant.update({
    where: { id: tenantId },
    data: {
      settings: {
        ...currentSettings,
        afip: {
          ...currentAfip,
          cuit,
          businessName,
          key: privateKeyPem as string,
          csr: csrPem,
          cert: null, // Old cert is invalid with new keys
        },
      },
    },
  });

  return { csr: csrPem };
}

/**
 * Cliente del SDK Afip. Desde @afipsdk/afip.js 1.2+ el tráfico va por
 * app.afipsdk.com y hace falta AFIP_SDK_ACCESS_TOKEN en el servidor.
 */
export function buildAfipClient(settings: AfipSettings) {
  const accessToken = settings.production
    ? env.AFIP_SDK_TOKEN_PROD || env.AFIP_SDK_ACCESS_TOKEN
    : env.AFIP_SDK_TOKEN_DEV || env.AFIP_SDK_ACCESS_TOKEN;

  if (!accessToken) {
    const needed = settings.production ? 'AFIP_SDK_TOKEN_PROD' : 'AFIP_SDK_TOKEN_DEV';
    throw AppError.validation(
      `Falta configurar ${needed} en el servidor (modo ${
        settings.production ? 'producción' : 'homologación'
      }). También se acepta AFIP_SDK_ACCESS_TOKEN como fallback.`,
    );
  }

  // SDK uses CommonJS — import at runtime to avoid top-level errors
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Afip = require('@afipsdk/afip.js');

  const storageDir = path.join(process.cwd(), 'storage', 'afip', settings.cuit);
  fs.mkdirSync(storageDir, { recursive: true });

  const config: Record<string, unknown> = {
    CUIT: parseInt(settings.cuit, 10),
    production: settings.production,
    access_token: accessToken,
    res_folder: storageDir,
    ta_folder: storageDir,
  };

  if (settings.cert) config.cert = settings.cert;
  if (settings.key) config.key = settings.key;

  return new Afip(config);
}

/** Extrae el mensaje útil del error del SDK / AFIP. */
function extractAfipErrorMessage(err: unknown): string {
  if (!err || typeof err !== 'object') {
    return err instanceof Error ? err.message : 'Error desconocido al contactar AFIP';
  }

  const e = err as {
    message?: string;
    data?: unknown;
    status?: number;
  };

  const data = e.data;
  if (typeof data === 'string' && data.trim()) return data.trim();
  if (data && typeof data === 'object') {
    const d = data as Record<string, unknown>;
    if (typeof d.message === 'string' && d.message.trim()) return d.message.trim();
    if (typeof d.error === 'string' && d.error.trim()) return d.error.trim();
    if (d.error && typeof d.error === 'object') {
      const nested = (d.error as { message?: string }).message;
      if (typeof nested === 'string' && nested.trim()) return nested.trim();
    }
    // Algunos rechazos de WSFE vienen como lista de Err[{ Code, Msg }]
    const errors = (d.Errors as { Err?: unknown } | undefined)?.Err
      ?? (d as { Err?: unknown }).Err;
    const errList = Array.isArray(errors) ? errors : errors ? [errors] : [];
    const msgs = errList
      .map((item) => {
        if (!item || typeof item !== 'object') return null;
        const row = item as { Code?: unknown; Msg?: unknown };
        if (row.Msg == null) return null;
        return row.Code != null ? `${row.Code}: ${row.Msg}` : String(row.Msg);
      })
      .filter(Boolean);
    if (msgs.length > 0) return msgs.join(' · ');
  }

  if (typeof e.message === 'string' && e.message.trim()) return e.message.trim();
  return 'Error desconocido al contactar AFIP';
}

/** Texto buscable del error (mensaje + data + code) para detectar códigos ARCA. */
function afipErrorHaystack(err: unknown, message: string): string {
  const parts = [message];
  if (err && typeof err === 'object') {
    const e = err as { code?: unknown; data?: unknown; statusText?: unknown };
    if (e.code != null) parts.push(String(e.code));
    if (e.statusText != null) parts.push(String(e.statusText));
    if (e.data != null) {
      try {
        parts.push(typeof e.data === 'string' ? e.data : JSON.stringify(e.data));
      } catch {
        parts.push(String(e.data));
      }
    }
  }
  return parts.join(' ');
}

/**
 * Traduce errores conocidos de ARCA / Afip SDK a mensajes accionables para el cliente.
 * Devuelve null si no hay traducción específica.
 */
function translateKnownAfipError(haystack: string): string | null {
  const h = haystack.toLowerCase();

  if (
    /coe\.notauthorized/i.test(haystack) ||
    /not\s*authorized/i.test(haystack) ||
    /no\s+autorizad/i.test(h) ||
    (/computador(a)?\s+fiscal/i.test(h) && /no\s+(existe|autoriz)/i.test(h))
  ) {
    return (
      "El certificado no está autorizado para Facturación Electrónica. En ARCA, entrá a " +
      "'Administrador de Relaciones de Clave Fiscal' y creá una Nueva Relación con el servicio " +
      "'Facturación Electrónica' para el alias del certificado. Ver Configuración > AFIP, paso 2B."
    );
  }

  if (
    /cert(ificate|ificado).*(invalid|expir|vencenc|mismatch|no coincide|wrong|incorrect)/i.test(haystack) ||
    /(invalid|expir|vencenc).*(cert|key|clave)/i.test(h) ||
    /private\s*key/i.test(h) && /(match|coincide|invalid)/i.test(h) ||
    /does\s+not\s+match/i.test(h) ||
    /certificado.*(no corresponde|inválido|vencenc)/i.test(h)
  ) {
    return (
      'El certificado no corresponde a las claves generadas o venció. ' +
      'Regenerá las claves y pedí un certificado nuevo en ARCA.'
    );
  }

  const posMatch =
    haystack.match(/punto\s+de\s+venta\s*[#:]?\s*(\d+)/i) ||
    haystack.match(/pto\.?\s*vta\.?\s*[#:]?\s*(\d+)/i) ||
    haystack.match(/sales?\s*point\s*[#:]?\s*(\d+)/i);
  const posDisabled =
    /punto\s+de\s+venta.*no\s+(existe|habilit|habilitado)/i.test(haystack) ||
    /not\s+(enabled|available|exist).*sales?\s*point/i.test(haystack) ||
    /sales?\s*point.*not\s+(enabled|available|exist)/i.test(haystack) ||
    /web\s*services?.*(punto|pto|sales?\s*point)/i.test(h) ||
    /FEParamGetPtosVenta/i.test(haystack);
  if (posMatch || posDisabled) {
    const n = posMatch?.[1] ?? 'N';
    return (
      `El punto de venta ${n} no está habilitado para Web Services. ` +
      "Creá uno de tipo 'RECE para aplicativo y web services' en ARCA y cargá ese número en " +
      'Configuración > AFIP.'
    );
  }

  return null;
}

function isAfipValidationFailure(err: unknown, message: string): boolean {
  const status =
    err && typeof err === 'object' && 'status' in err
      ? Number((err as { status?: number }).status)
      : undefined;

  if (status === 400 || status === 422) return true;
  if (status != null && status >= 500) return false;

  return /validaci[oó]n|rechaz|observaci|CondicionIVA|CbteFch|DocTipo|DocNro|1024\d|100\d{2}|coe\.notAuthorized|not\s*authorized/i.test(
    message,
  );
}

/** Convierte un error del SDK en AppError 400 (validación) o 502 (comunicación). */
export function mapAfipError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  const rawMessage = extractAfipErrorMessage(err);
  const haystack = afipErrorHaystack(err, rawMessage);
  const translated = translateKnownAfipError(haystack);
  const message = translated ?? rawMessage;

  if (translated || isAfipValidationFailure(err, haystack)) {
    return AppError.badRequest(message);
  }
  return AppError.badGateway(message);
}

/** Ejecuta una llamada al SDK, loguea el fallo completo y lo mapea a AppError. */
export async function withAfipCall<T>(label: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err: unknown) {
    logger.error(`AFIP ${label} falló`, {
      message: err instanceof Error ? err.message : String(err),
      status: err && typeof err === 'object' ? (err as { status?: number }).status : undefined,
      data: err && typeof err === 'object' ? (err as { data?: unknown }).data : undefined,
      stack: err instanceof Error ? err.stack : undefined,
      error: err,
    });
    throw mapAfipError(err);
  }
}

/**
 * Determina el tipo y número de documento del receptor.
 *  - 11 dígitos → CUIT (80)
 *  - 7-8 dígitos → DNI (96)
 *  - sin datos  → Consumidor Final (99, docNumber="0")
 */
function parseDocInfo(taxId?: string | null): { docType: number; docNumber: string } {
  if (!taxId) return { docType: 99, docNumber: '0' };
  const clean = taxId.replace(/[-.\s]/g, '');
  if (/^\d{11}$/.test(clean)) return { docType: 80, docNumber: clean };
  if (/^\d{7,8}$/.test(clean)) return { docType: 96, docNumber: clean };
  return { docType: 99, docNumber: '0' };
}

/**
 * Códigos de CondicionIVAReceptorId válidos para Factura C (clase C).
 * Fuente: FEParamGetCondicionIvaReceptor (WSFEv1). Ver `npm run afip:condicion-iva`.
 * 5 = Consumidor Final (default cuando no hay CUIT).
 */
export const AFIP_IVA_CONSUMIDOR_FINAL = 5;

/**
 * Resuelve CondicionIVAReceptorId según RG 5616/2024.
 * Con CUIT (DocTipo 80) la condición tiene que estar cargada en el cliente;
 * con DNI o sin identificar se asume Consumidor Final.
 */
export function resolveCondicionIvaReceptor(params: {
  docType: number;
  ivaCondition?: number | null;
  customerName?: string | null;
}): number {
  if (params.ivaCondition != null) return params.ivaCondition;

  if (params.docType === 99 || params.docType === 96) {
    return AFIP_IVA_CONSUMIDOR_FINAL;
  }

  if (params.docType === 80) {
    const who = params.customerName?.trim() || 'el cliente';
    throw AppError.validation(
      `Falta la condición frente al IVA del cliente ${who}. Cargala en la ficha del cliente.`,
    );
  }

  return AFIP_IVA_CONSUMIDOR_FINAL;
}

/** Argentina sin horario de verano: offset fijo UTC-3. */
const ARGENTINA_OFFSET_MS = 3 * 60 * 60 * 1000;

/** Partes de calendario en hora de Argentina. */
function argentinaYmdParts(date: Date): { y: number; m: number; d: number } {
  const shifted = new Date(date.getTime() - ARGENTINA_OFFSET_MS);
  return {
    y: shifted.getUTCFullYear(),
    m: shifted.getUTCMonth() + 1,
    d: shifted.getUTCDate(),
  };
}

/** Date → yyyymmdd en calendario argentino. */
function toAfipDateInt(date: Date): number {
  const { y, m, d } = argentinaYmdParts(date);
  return y * 10000 + m * 100 + d;
}

/** Hoy (Argentina) como yyyymmdd. */
function argentinaTodayYmd(): number {
  return toAfipDateInt(new Date());
}

/** Suma días a un yyyymmdd (calendario gregoriano, sin TZ). */
function addDaysToYmd(ymd: number, days: number): number {
  const y = Math.floor(ymd / 10000);
  const m = Math.floor((ymd % 10000) / 100);
  const d = ymd % 100;
  const utc = Date.UTC(y, m - 1, d + days);
  const dt = new Date(utc);
  return (
    dt.getUTCFullYear() * 10000 + (dt.getUTCMonth() + 1) * 100 + dt.getUTCDate()
  );
}

/** yyyymmdd / "yyyymmdd" → "YYYY-MM-DD" para el QR. */
function afipDateIntToIso(ymd: number | string): string {
  const s = String(ymd).padStart(8, '0');
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

/**
 * Elige CbteFch para Concepto 1 (Productos) según WSFEv1:
 * - rango N-5 … N+5 respecto del día de generación (hoy AR)
 * - no puede exceder el mes de presentación
 * - no puede ser anterior a la fecha del último comprobante del mismo PtoVta/tipo
 *
 * Si la fecha de la venta no cumple, se usa hoy.
 */
function resolveCbteFch(saleDate: Date, lastVoucherDateYmd: number | null): number {
  const today = argentinaTodayYmd();
  const saleYmd = toAfipDateInt(saleDate);
  const minYmd = addDaysToYmd(today, -5);
  const maxYmd = addDaysToYmd(today, 5);
  const todayMonth = Math.floor(today / 100);
  const saleMonth = Math.floor(saleYmd / 100);

  const inRange = saleYmd >= minYmd && saleYmd <= maxYmd;
  const samePresentationMonth = saleMonth === todayMonth;
  const notBeforeLast =
    lastVoucherDateYmd == null || saleYmd >= lastVoucherDateYmd;

  if (inRange && samePresentationMonth && notBeforeLast) {
    return saleYmd;
  }

  // Hoy suele cumplir el rango; si el último comprobante es posterior (raro), lo respetamos
  // siempre que siga dentro de N+5.
  let chosen = today;
  if (lastVoucherDateYmd != null && chosen < lastVoucherDateYmd) {
    chosen = lastVoucherDateYmd <= maxYmd ? lastVoucherDateYmd : today;
  }
  return chosen;
}

interface RecoveredVoucher {
  invoiceNumber: number;
  cae: string;
  caeExpiry: string;
  invoiceDate: string;
}

/**
 * En un reintento tras error de comunicación, AFIP pudo haber autorizado el CAE
 * sin que nosotros lo hayamos recibido. Si el último comprobante del PtoVta
 * coincide en importe y documento y nadie lo tiene guardado, lo adoptamos.
 */
function voucherMatchesSale(
  info: Record<string, unknown>,
  totalAmount: number,
  docType: number,
  docNumber: string,
): boolean {
  const impTotal = Number(info.ImpTotal);
  if (Number.isNaN(impTotal) || Math.abs(impTotal - totalAmount) > 0.01) return false;
  if (Number(info.DocTipo) !== docType) return false;
  const infoDoc = String(info.DocNro ?? '0');
  const expectedDoc = String(parseInt(docNumber, 10) || 0);
  return infoDoc === expectedDoc;
}

function recoveredFromInfo(
  invoiceNumber: number,
  info: Record<string, unknown>,
): RecoveredVoucher | null {
  const cae = String(info.CodAutorizacion ?? info.CAE ?? '');
  if (!cae) return null;
  return {
    invoiceNumber,
    cae,
    caeExpiry: String(info.FchVto ?? info.CAEFchVto ?? ''),
    invoiceDate: String(info.CbteFch ?? argentinaTodayYmd()),
  };
}

async function tryRecoverAuthorizedVoucher(
  afip: {
    ElectronicBilling: {
      getLastVoucher: (pos: number, type: number) => Promise<number>;
      getVoucherInfo: (
        number: number,
        pos: number,
        type: number,
      ) => Promise<Record<string, unknown> | null>;
    };
  },
  params: {
    tenantId: string;
    pointOfSale: number;
    invoiceType: number;
    totalAmount: number;
    docType: number;
    docNumber: string;
  },
): Promise<RecoveredVoucher | null> {
  const last: number = await afip.ElectronicBilling.getLastVoucher(
    params.pointOfSale,
    params.invoiceType,
  );
  if (!last || last < 1) return null;

  const alreadySaved = await prisma.afipInvoice.findFirst({
    where: {
      tenantId: params.tenantId,
      pointOfSale: params.pointOfSale,
      invoiceType: params.invoiceType,
      invoiceNumber: last,
      status: 'AUTHORIZED',
    },
    select: { id: true },
  });
  if (alreadySaved) return null;

  const info = await afip.ElectronicBilling.getVoucherInfo(
    last,
    params.pointOfSale,
    params.invoiceType,
  );
  if (!info) return null;
  if (!voucherMatchesSale(info, params.totalAmount, params.docType, params.docNumber)) {
    return null;
  }
  return recoveredFromInfo(last, info);
}

/**
 * Genera el QR que exige AFIP en cada comprobante electrónico (RG 4291/2018).
 * El QR apunta a la verificación de comprobante en la página de AFIP.
 */
async function buildAfipQR(params: {
  cuit: string;
  /** Fecha del comprobante como yyyymmdd o Date */
  invoiceDate: number | string | Date;
  pointOfSale: number;
  invoiceType: number;
  invoiceNumber: number;
  totalAmount: number;
  docType: number;
  docNumber: string;
  cae: string;
}): Promise<string> {
  const dateStr =
    params.invoiceDate instanceof Date
      ? afipDateIntToIso(toAfipDateInt(params.invoiceDate))
      : afipDateIntToIso(params.invoiceDate);

  const qrPayload = {
    ver: 1,
    fecha: dateStr,
    cuit: parseInt(params.cuit, 10),
    ptoVta: params.pointOfSale,
    tipoCmp: params.invoiceType,
    nroCmp: params.invoiceNumber,
    importe: params.totalAmount,
    moneda: 'PES',
    ctz: 1,
    tipoDocRec: params.docType,
    nroDocRec: parseInt(params.docNumber, 10) || 0,
    tipoCodAut: 'E',
    codAut: parseInt(params.cae, 10),
  };

  const encoded = Buffer.from(JSON.stringify(qrPayload)).toString('base64');
  const qrUrl = `https://www.afip.gob.ar/fe/qr/?p=${encoded}`;

  // Generate QR as base64 PNG (strip the "data:image/png;base64," prefix)
  const dataUrl = await QRCode.toDataURL(qrUrl, { width: 180, margin: 1 });
  return dataUrl.replace(/^data:image\/png;base64,/, '');
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Crea un comprobante electrónico en AFIP para la venta indicada.
 * - Solo ventas COMPLETED sin comprobante previo.
 * - Monotributista → siempre Factura C (tipo 11).
 * - Guarda un registro AfipInvoice con el resultado (AUTHORIZED / ERROR).
 */
export async function createAfipInvoice(
  tenantId: string,
  saleId: string,
): Promise<AfipInvoiceResult> {
  // ── Obtener venta ──────────────────────────────────────────────────────────
  const sale = await prisma.sale.findFirst({
    where: { id: saleId, tenantId },
    include: {
      customer: { select: { name: true, taxId: true, type: true, ivaCondition: true } },
      afipInvoice: true,
    },
  });

  if (!sale) throw AppError.notFound('Venta');
  if (sale.status === 'CANCELLED')
    throw AppError.validation('No se puede facturar una venta anulada.');

  // Si ya hay CAE no se vuelve a emitir. Un ERROR sí se puede reintentar
  // (mismo registro), que es el caso típico desde el 1/12/2026 sin CondicionIVAReceptorId.
  if (sale.afipInvoice && sale.afipInvoice.status !== 'ERROR') {
    throw AppError.validation('Esta venta ya tiene comprobante electrónico.');
  }

  // ── Configuración AFIP ─────────────────────────────────────────────────────
  const settings = await getTenantAfipSettings(tenantId);
  const { docType, docNumber } = parseDocInfo(sale.customer?.taxId);
  const totalAmount = parseFloat(sale.totalAmount.toString());
  const isRetry = !!sale.afipInvoice;

  // ── Crear o reutilizar el registro (parte en ERROR) ─────────────────────────
  const record =
    sale.afipInvoice ??
    (await prisma.afipInvoice.create({
      data: {
        tenantId,
        saleId,
        invoiceType: 11,
        pointOfSale: settings.pointOfSale,
        invoiceNumber: 0,
        concept: 1,
        invoiceDate: String(argentinaTodayYmd()),
        docType,
        docNumber,
        totalAmount: sale.totalAmount,
        status: 'ERROR',
      },
    }));

  // Si reintentamos, refrescamos los datos del receptor por si se cargó la condición IVA
  if (isRetry) {
    await prisma.afipInvoice.update({
      where: { id: record.id },
      data: {
        pointOfSale: settings.pointOfSale,
        docType,
        docNumber,
        totalAmount: sale.totalAmount,
        errorMessage: null,
      },
    });
  }

  // ── Condición frente al IVA del receptor (RG 5616/2024) ─────────────────────
  let condicionIva: number;
  try {
    condicionIva = resolveCondicionIvaReceptor({
      docType,
      ivaCondition: sale.customer?.ivaCondition,
      customerName: sale.customer?.name,
    });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : 'Falta la condición frente al IVA del cliente.';
    await prisma.afipInvoice.update({
      where: { id: record.id },
      data: { status: 'ERROR', errorMessage: message },
    });
    throw err instanceof AppError ? err : AppError.validation(message);
  }

  // ── Llamar AFIP ────────────────────────────────────────────────────────────
  try {
    const afip = buildAfipClient(settings);
    const invoiceType = 11;

    // Reintento tras timeout/caída: AFIP pudo haber autorizado el CAE sin respuesta.
    // Si el último comprobante coincide en importe y documento, lo adoptamos.
    if (isRetry) {
      const recovered = await tryRecoverAuthorizedVoucher(afip, {
        tenantId,
        pointOfSale: settings.pointOfSale,
        invoiceType,
        totalAmount,
        docType,
        docNumber,
      });
      if (recovered) {
        const updated = await prisma.afipInvoice.update({
          where: { id: record.id },
          data: {
            invoiceNumber: recovered.invoiceNumber,
            invoiceDate: recovered.invoiceDate,
            cae: recovered.cae,
            caeExpiry: recovered.caeExpiry || null,
            status: 'AUTHORIZED',
            errorMessage: null,
          },
        });

        let qrCode: string | undefined;
        try {
          qrCode = await buildAfipQR({
            cuit: settings.cuit,
            invoiceDate: recovered.invoiceDate,
            pointOfSale: settings.pointOfSale,
            invoiceType,
            invoiceNumber: recovered.invoiceNumber,
            totalAmount,
            docType,
            docNumber,
            cae: recovered.cae,
          });
        } catch {
          // QR no bloquea
        }

        return { ...updated, totalAmount: updated.totalAmount.toString(), qrCode };
      }
    }

    const lastVoucher: number = await withAfipCall('getLastVoucher', () =>
      afip.ElectronicBilling.getLastVoucher(settings.pointOfSale, invoiceType),
    );
    const nextNumber = lastVoucher + 1;

    // Fecha del último comprobante: tope inferior de CbteFch (WSFEv1)
    let lastVoucherDateYmd: number | null = null;
    if (lastVoucher > 0) {
      try {
        const lastInfo = await afip.ElectronicBilling.getVoucherInfo(
          lastVoucher,
          settings.pointOfSale,
          invoiceType,
        );
        if (lastInfo?.CbteFch) {
          lastVoucherDateYmd = parseInt(String(lastInfo.CbteFch), 10);
        }
      } catch {
        // Si no se puede consultar, seguimos sin tope inferior explícito
      }
    }

    // Por si getLastVoucher quedó atrás tras un timeout: el número esperado
    // (last+1) ya puede estar autorizado.
    if (isRetry) {
      try {
        const expectedInfo = await afip.ElectronicBilling.getVoucherInfo(
          nextNumber,
          settings.pointOfSale,
          invoiceType,
        );
        if (
          expectedInfo &&
          voucherMatchesSale(expectedInfo, totalAmount, docType, docNumber)
        ) {
          const recovered = recoveredFromInfo(nextNumber, expectedInfo);
          if (recovered) {
            const updated = await prisma.afipInvoice.update({
              where: { id: record.id },
              data: {
                invoiceNumber: recovered.invoiceNumber,
                invoiceDate: recovered.invoiceDate,
                cae: recovered.cae,
                caeExpiry: recovered.caeExpiry || null,
                status: 'AUTHORIZED',
                errorMessage: null,
              },
            });
            let qrCode: string | undefined;
            try {
              qrCode = await buildAfipQR({
                cuit: settings.cuit,
                invoiceDate: recovered.invoiceDate,
                pointOfSale: settings.pointOfSale,
                invoiceType,
                invoiceNumber: recovered.invoiceNumber,
                totalAmount,
                docType,
                docNumber,
                cae: recovered.cae,
              });
            } catch {
              // QR no bloquea
            }
            return { ...updated, totalAmount: updated.totalAmount.toString(), qrCode };
          }
        }
      } catch {
        // No existe o falló la consulta: seguimos a pedir CAE nuevo
      }
    }

    // Concepto 1: N-5…N+5, mismo mes de presentación, >= último comprobante
    const invoiceDateInt = resolveCbteFch(new Date(sale.createdAt), lastVoucherDateYmd);

    await prisma.afipInvoice.update({
      where: { id: record.id },
      data: { invoiceDate: String(invoiceDateInt) },
    });

    const voucherData = {
      CantReg: 1,
      PtoVta: settings.pointOfSale,
      CbteTipo: invoiceType,
      Concepto: 1,
      DocTipo: docType,
      DocNro: parseInt(docNumber, 10) || 0,
      CondicionIVAReceptorId: condicionIva,
      CbteDesde: nextNumber,
      CbteHasta: nextNumber,
      CbteFch: invoiceDateInt,
      ImpTotal: totalAmount,
      ImpTotConc: 0,
      ImpNeto: totalAmount,
      ImpOpEx: 0,
      ImpIVA: 0,
      ImpTrib: 0,
      MonId: 'PES',
      MonCotiz: 1,
    };

    const result = await withAfipCall<{
      CAE: string;
      CAEFchVto: string;
      Observaciones?: unknown;
    }>('createVoucher', () => afip.ElectronicBilling.createVoucher(voucherData));

    const updated = await prisma.afipInvoice.update({
      where: { id: record.id },
      data: {
        invoiceNumber: nextNumber,
        invoiceDate: String(invoiceDateInt),
        cae: result.CAE,
        caeExpiry: result.CAEFchVto,
        status: 'AUTHORIZED',
        observations: result.Observaciones ?? undefined,
        errorMessage: null,
      },
    });

    let qrCode: string | undefined;
    try {
      qrCode = await buildAfipQR({
        cuit: settings.cuit,
        invoiceDate: invoiceDateInt,
        pointOfSale: settings.pointOfSale,
        invoiceType,
        invoiceNumber: nextNumber,
        totalAmount,
        docType,
        docNumber,
        cae: result.CAE,
      });
    } catch {
      // QR generation failure should not block the response
    }

    return { ...updated, totalAmount: updated.totalAmount.toString(), qrCode };
  } catch (err: unknown) {
    const mapped = mapAfipError(err);
    await prisma.afipInvoice.update({
      where: { id: record.id },
      data: { status: 'ERROR', errorMessage: mapped.message },
    });
    throw mapped;
  }
}

/**
 * Devuelve el comprobante completo de una venta, con todos los datos para imprimir.
 * También regenera el QR si el comprobante está autorizado.
 */
export async function getInvoiceWithDetails(tenantId: string, saleId: string) {
  const invoice = await prisma.afipInvoice.findFirst({
    where: { saleId, tenantId },
    include: {
      sale: {
        include: {
          seller: { select: { firstName: true, lastName: true } },
          customer: {
            select: {
              name: true,
              taxId: true,
              type: true,
              phone: true,
              email: true,
              address: true,
            },
          },
          details: {
            include: {
              product: { select: { name: true, internalCode: true } },
            },
          },
        },
      },
    },
  });

  if (!invoice) return null;

  // Regenerate QR for authorized invoices
  let qrCode: string | undefined;
  if (invoice.status === 'AUTHORIZED' && invoice.cae) {
    try {
      const settings = await getTenantAfipSettings(tenantId);
      qrCode = await buildAfipQR({
        cuit: settings.cuit,
        invoiceDate: invoice.invoiceDate,
        pointOfSale: invoice.pointOfSale,
        invoiceType: invoice.invoiceType,
        invoiceNumber: invoice.invoiceNumber,
        totalAmount: parseFloat(invoice.totalAmount.toString()),
        docType: invoice.docType,
        docNumber: invoice.docNumber,
        cae: invoice.cae,
      });
    } catch {
      // Non-fatal
    }
  }

  return { ...invoice, qrCode };
}
