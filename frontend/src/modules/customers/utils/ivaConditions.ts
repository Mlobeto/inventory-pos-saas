/**
 * Condiciones frente al IVA del receptor (CondicionIVAReceptorId).
 *
 * Códigos válidos para Factura C según FEParamGetCondicionIvaReceptor (WSFEv1).
 * Fuente operativa: `npm run afip:condicion-iva` en el backend (homologación).
 * RG 5616/2024 — obligatorio en el pedido de CAE desde el 1/12/2026.
 */
export interface IvaConditionOption {
  id: number;
  label: string;
}

/** Opciones que ARCA acepta en comprobantes clase C (Factura C). */
export const IVA_CONDITIONS_FACTURA_C: IvaConditionOption[] = [
  { id: 5, label: 'Consumidor Final' },
  { id: 1, label: 'IVA Responsable Inscripto' },
  { id: 6, label: 'Responsable Monotributo' },
  { id: 4, label: 'IVA Sujeto Exento' },
  { id: 13, label: 'Monotributista Social' },
];

export const IVA_CONDITION_LABELS: Record<number, string> = Object.fromEntries(
  IVA_CONDITIONS_FACTURA_C.map((o) => [o.id, o.label]),
);

/** true cuando el taxId limpio es un CUIT de 11 dígitos */
export function isCuit(taxId?: string | null): boolean {
  if (!taxId) return false;
  return /^\d{11}$/.test(taxId.replace(/[-.\s]/g, ''));
}
