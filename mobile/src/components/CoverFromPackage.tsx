import { useState } from 'react';
import { ActivityIndicator, Alert, Pressable, Text, View } from 'react-native';

import { Glyph } from './Glyph';
import { feedback } from '../lib/feedback';
import { coverDialog, coverProblem, type CoverOffer, type CoverRefusal } from '../lib/createPackage';
import { font, useTheme } from '../theme';

/**
 * PAKETTEN KARŞILA — tek kişilik kumanda (153).
 *
 * Botun, online randevunun ya da takvimin açtığı randevu pakete bağlı
 * değil; masaüstü Kasa'nın "Paketten karşıla"sı telefonda yoktu. Tek kişilik
 * işletmenin bilgisayarı yok: paketli müşteriden ya tam ücret alınıyordu ya
 * da hak hiç düşmüyordu.
 *
 * Satır yalnız ÖNERİYOR (kullanıcı kararı 2026-10-16: paket görünür ama
 * kendiliğinden seçilmez). Karşılamak dokunuş + sistem uyarısıyla onay —
 * Kasa'nın "Geri al"ı gibi. Hak hesabı ve bütün retler sunucuda
 * (`cover_reservation_from_plan`); başarıda kumanda hesabı yeniden okuyor
 * ve tahsil çubuğu kendiliğinden "pakete dahil"e dönüyor.
 */
export function CoverFromPackage({
    offers, service, onCover,
}: {
    offers: readonly CoverOffer[];
    /** Randevunun hizmeti — paketle eşleşmiyorsa onay cümlesi söylüyor. */
    service: string;
    onCover: (offer: CoverOffer) => Promise<{ ok: true } | { ok: false; code: CoverRefusal }>;
}) {
    const { c } = useTheme();
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    if (!offers.length) return null;
    const first = offers[0];

    const run = async (offer: CoverOffer) => {
        setBusy(true);
        setProblem(null);
        const result = await onCover(offer);
        setBusy(false);
        if (result.ok) {
            feedback.success();
        } else {
            feedback.warning();
            setProblem(coverProblem(result.code));
        }
    };

    const confirm = (offer: CoverOffer) => {
        const dialog = coverDialog(offer, service);
        Alert.alert(dialog.title, dialog.message, [
            { text: dialog.cancel, style: 'cancel' },
            { text: dialog.confirm, onPress: () => { void run(offer); } },
        ]);
    };

    const ask = () => {
        if (busy) return;
        feedback.selection();
        if (offers.length === 1) {
            confirm(first);
            return;
        }
        // Birden çok paket: hangisinden düşüleceği seçiliyor; sıra eşleşen önce.
        Alert.alert('Hangi paketten?', 'Hakkı düşülecek paketi seçin.', [
            ...offers.slice(0, 4).map((offer) => ({
                text: `${offer.title} · kalan ${offer.left}`,
                onPress: () => confirm(offer),
            })),
            { text: 'Vazgeç', style: 'cancel' as const },
        ]);
    };

    const title = offers.length === 1 ? first.title : `${offers.length} paketi var`;
    const meta = offers.length === 1 ? `kalan ${first.left} seans` : 'hangisinden düşüleceğini seçin';

    return (
        <View style={{ alignSelf: 'stretch', gap: 8 }}>
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Paketten karşıla: ${title}, ${meta}`}
                accessibilityState={{ busy, disabled: busy }}
                disabled={busy}
                onPress={ask}
                style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 12,
                    paddingVertical: 12,
                    paddingHorizontal: 14,
                    borderRadius: 16,
                    backgroundColor: c.fld,
                    borderWidth: 1,
                    borderColor: c.bd,
                    opacity: pressed ? 0.7 : 1,
                })}
            >
                <Glyph name="box" size={20} color={c.tx2} />
                <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={{
                        color: c.tx, fontSize: 15, fontFamily: font.bold, fontWeight: '700',
                    }}>
                        {title}
                    </Text>
                    <Text numberOfLines={1} style={{
                        color: c.tx2, fontSize: 12.5, fontFamily: font.medium, fontWeight: '500', marginTop: 2,
                    }}>
                        Müşterinin paketi · {meta}
                    </Text>
                </View>
                {busy ? (
                    <ActivityIndicator color={c.tx2} />
                ) : (
                    <Text style={{
                        color: c.tx, fontSize: 13.5, fontFamily: font.bold, fontWeight: '700',
                    }}>
                        Paketten karşıla
                    </Text>
                )}
            </Pressable>
            {problem ? (
                <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 4, alignItems: 'flex-start' }}>
                    <View style={{ paddingTop: 1 }}>
                        <Glyph name="warn" size={15} color={c.am} />
                    </View>
                    <Text style={{
                        flex: 1, color: c.am, fontSize: 12.5, lineHeight: 18,
                        fontFamily: font.semiBold, fontWeight: '600',
                    }}>
                        {problem}
                    </Text>
                </View>
            ) : null}
        </View>
    );
}
