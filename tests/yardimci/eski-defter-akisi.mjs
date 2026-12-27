/**
 * _shared'ın, DEFTER_FOTOGRAFI_ISTE anahtarı AÇIK geçici kopyası (2026-12-28).
 * Bot şimdilik fotoğraf istemiyor; fotoğraf silme düzeni kurulunca eski akış
 * dönecek. Testler bu kopyayla o akışı da koşturur ki beklerken bozulmasın.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const dizin = mkdtempSync(join(tmpdir(), 'satis-eski-'));
cpSync(new URL('../../supabase/functions/_shared/', import.meta.url), dizin, { recursive: true });
const bilgi = join(dizin, 'satis/bilgi.ts');
const kaynak = readFileSync(bilgi, 'utf8');
const acik = kaynak.replace(/(DEFTER_FOTOGRAFI_ISTE: boolean = )(?:true|false);/, '$1true;');
if (!acik.includes('DEFTER_FOTOGRAFI_ISTE: boolean = true;')) throw new Error('anahtar bulunamadı');
writeFileSync(bilgi, acik);
process.on('exit', () => rmSync(dizin, { recursive: true, force: true }));

export const eskiDefterKoku = pathToFileURL(`${dizin}/`).href;
