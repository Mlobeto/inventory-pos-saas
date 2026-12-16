/**
 * Genera un CSR de prueba (sin persistir) y muestra el subject decodificado,
 * para verificar que ARCA recibe serialNumber = "CUIT <cuit>".
 *
 * Uso:  npm run afip:csr-subject [-- CUIT "Razon Social"]
 */
import * as forge from 'node-forge';
import { generateKeyPair } from 'crypto';
import { promisify } from 'util';

const generateKeyPairAsync = promisify(generateKeyPair);

async function main() {
  const cuit = (process.argv[2] ?? '20123456789').replace(/\D/g, '');
  const businessName = process.argv[3] ?? 'Negocio de Prueba SA';

  if (!/^\d{11}$/.test(cuit)) {
    console.error('El CUIT debe tener 11 dígitos.');
    process.exit(1);
  }

  const { privateKey: privateKeyPem } = await generateKeyPairAsync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  });

  const privKey = forge.pki.privateKeyFromPem(privateKeyPem as string) as forge.pki.rsa.PrivateKey;
  const pubKey = forge.pki.rsa.setPublicKey(privKey.n, privKey.e);

  const csr = forge.pki.createCertificationRequest();
  csr.publicKey = pubKey;
  csr.setSubject([
    { name: 'countryName', value: 'AR' },
    { name: 'organizationName', value: businessName },
    { name: 'commonName', value: 'facturacion' },
    { name: 'serialNumber', type: '2.5.4.5', value: `CUIT ${cuit}` },
  ]);
  csr.sign(privKey, forge.md.sha256.create());

  const csrPem = forge.pki.certificationRequestToPem(csr);
  const parsed = forge.pki.certificationRequestFromPem(csrPem);
  const subject = parsed.subject.attributes.map((a) => ({
    name: a.name ?? a.type,
    shortName: a.shortName,
    type: a.type,
    value: a.value,
  }));

  console.log('Subject del CSR:\n');
  for (const attr of subject) {
    console.log(`  ${(attr.name ?? attr.type ?? '?').toString().padEnd(20)} = ${attr.value}`);
  }

  const serial = subject.find(
    (a) => a.name === 'serialNumber' || a.type === '2.5.4.5' || a.shortName === 'SN',
  );
  const expected = `CUIT ${cuit}`;
  if (!serial || String(serial.value) !== expected) {
    console.error(`\nFALLO: serialNumber esperado "${expected}", obtenido "${serial?.value ?? '(ausente)'}"`);
    process.exitCode = 1;
    return;
  }

  console.log(`\nOK: serialNumber = "${serial.value}"`);
  console.log('\nPEM (primeras 2 líneas):');
  console.log(csrPem.split(/\r?\n/).slice(0, 2).join('\n'));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
