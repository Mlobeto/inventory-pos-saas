/**
 * Condiciones frente al IVA del receptor (CondicionIVAReceptorId).
 *
 * Válidas para Factura C según FEParamGetCondicionIvaReceptor (WSFEv1).
 * Confirmá / actualizá la lista con: npm run afip:condicion-iva
 * (RG 5616/2024 — obligatorio en el CAE desde el 1/12/2026).
 */
export const IVA_CONDITIONS_FACTURA_C = [
  { id: 5, label: 'Consumidor Final' },
  { id: 1, label: 'IVA Responsable Inscripto' },
  { id: 6, label: 'Responsable Monotributo' },
  { id: 4, label: 'IVA Sujeto Exento' },
  { id: 13, label: 'Monotributista Social' },
] as const;

export const AFIP_IVA_CONDITION_IDS = new Set(
  IVA_CONDITIONS_FACTURA_C.map((c) => c.id),
);
