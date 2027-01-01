// Kampanya izni — müşteri kartında "istemiyor" seçilirse `custom_fields.kampanya_izni`
// 'yok' olur (src/lib/musteriKartligi.ts · FIELD.permit). Tanıtım sayılan mesajlar
// (sizi özledik, paket yenileme, bakım hatırlatması, sıradaki randevu daveti) ona
// gitmez; randevu hatırlatması ve değerlendirme isteği bunun dışındadır.
//
// Saf modül: remind, wa-scheduler, whatsapp-proxy ve testler import eder.

/** PostgREST süzgeci: izni sorulmamış müşteride alan hiç yoktur, o da geçer. */
export const CAMPAIGN_OK = 'custom_fields->>kampanya_izni.is.null,custom_fields->>kampanya_izni.neq.yok';

export function refusesCampaigns(customFields: unknown): boolean {
    return !!customFields && typeof customFields === 'object'
        && (customFields as Record<string, unknown>).kampanya_izni === 'yok';
}
