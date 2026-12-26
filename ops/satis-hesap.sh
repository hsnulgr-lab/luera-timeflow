#!/usr/bin/env bash
# Satış botu · otomatik deneme hesabı: bak, aç, kapat, test hesabı işaretle.
#   bash ops/satis-hesap.sh durum      YALNIZ OKUR: ayar, hesaplar, WhatsApp hatları
#   bash ops/satis-hesap.sh demo-mesaj YALNIZ OKUR: demo salondan giden mesaj sayısı
#   bash ops/satis-hesap.sh ac         otomatik hesabı herkese açar
#   bash ops/satis-hesap.sh kapat      kapatır (bot e-postayı alır, hesabı siz açarsınız)
#   bash ops/satis-hesap.sh isaretle [kod kod …]   seçtiğiniz hesapları "test" diye işaretler
#   bash ops/satis-hesap.sh isareti-kaldir
# Ayar: app_secrets tablosunda SATIS_HESAP_OTOMATIK. Her mesajda yeniden okunur,
# değişiklik bir sonraki mesajda geçerlidir; yükleme ya da yeniden başlatma gerekmez.
# Numara, e-posta ve anahtar ekrana tam yazılmaz (numaranın son iki hanesi görünür).
set -euo pipefail
HOST=root@76.13.4.164
DB=supabase-db-t6yi63jbebvj6c7oo7yjofnt
FN=supabase-edge-functions-t6yi63jbebvj6c7oo7yjofnt
DEMO=6d93e1c4-8dd9-49ad-824f-f44ce6da0d97
SSH=(ssh -i "$HOME/.ssh/luera_vps" "$HOST")
calistir() { "${SSH[@]}" "docker exec -i -u postgres $DB psql -U supabase_admin -d postgres -q -v ON_ERROR_STOP=1 -f -"; }

sql_ayar() { cat <<'SQL'
\echo '1) OTOMATIK HESAP AYARI'
SELECT CASE WHEN v IS NULL OR v = '' THEN 'KAPALI (ayar yok)'
            WHEN v IN ('acik', 'açık') THEN 'HERKESE ACIK'
            WHEN v ~ '[0-9]{10}' THEN 'YALNIZ ' || array_length(string_to_array(v, ','), 1) || ' numaraya acik, sonu: '
                 || (SELECT string_agg('…' || right(regexp_replace(x, '\D', '', 'g'), 2), ', ') FROM unnest(string_to_array(v, ',')) x)
            ELSE 'KAPALI' END AS ayar
FROM (SELECT (SELECT lower(trim(value)) FROM public.app_secrets WHERE key = 'SATIS_HESAP_OTOMATIK') AS v) t;
SQL
}
sql_hesaplar() { cat <<'SQL'
\echo '2) SON 120 GUNDE ACILAN HESAPLAR (test sutunu: isaretli mi)'
SELECT to_regclass('public.satis_test_hesaplari') IS NOT NULL AS tablo_var \gset
\if :tablo_var
\set testler 'SELECT user_id FROM public.satis_test_hesaplari'
\else
\set testler 'SELECT NULL::uuid'
\endif
SELECT left(o.owner_id::text, 8) AS kod,
       COALESCE(NULLIF(CASE WHEN o.name LIKE '%@%' THEN '(ad yazilmamis)' ELSE o.name END, ''), '-') AS isletme,
       left(u.email, 2) || '***@' || split_part(u.email, '@', 2) AS eposta,
       to_char(o.created_at AT TIME ZONE 'Europe/Istanbul', 'DD.MM.YY') AS acildi,
       CASE WHEN EXISTS (SELECT 1 FROM public.satis_adaylari a WHERE a.hesap_user_id = o.owner_id) THEN 'bot' ELSE 'site/telefon' END AS nereden,
       COALESCE(e.state, '-') AS durum,
       to_char(e.trial_ends_at AT TIME ZONE 'Europe/Istanbul', 'DD.MM HH24:MI') AS deneme_bitis,
       CASE WHEN o.owner_id IN (:testler) THEN 'TEST' ELSE '' END AS test
FROM public.organizations o JOIN auth.users u ON u.id = o.owner_id
LEFT JOIN public.org_entitlement e ON e.organization_id = o.id
WHERE o.created_at > now() - interval '120 days' ORDER BY o.created_at DESC LIMIT 60;
SQL
}
sql_demo() { cat <<SQL
\echo '3) DEMO SALONUN WHATSAPP KAYDI (TimeFlow tarafi)'
SELECT o.name AS isletme, w.status AS durum, w.instance IS NOT NULL AS hat_adi_var,
       to_char(w.connected_at AT TIME ZONE 'Europe/Istanbul', 'DD.MM.YY HH24:MI') AS baglandi,
       to_char(w.last_seen_at AT TIME ZONE 'Europe/Istanbul', 'DD.MM.YY HH24:MI') AS son_gorulme
FROM public.organizations o LEFT JOIN public.org_whatsapp w ON w.organization_id = o.id WHERE o.id = '$DEMO';
SQL
}
sql_demo_mesaj() { cat <<SQL
\echo 'DEMO SALONDAN GIDEN / GELEN WHATSAPP MESAJLARI (15 Aralik sonrasi)'
SELECT to_char(created_at AT TIME ZONE 'Europe/Istanbul', 'DD.MM.YY') AS gun,
       CASE direction WHEN 'out' THEN 'giden' ELSE 'gelen' END AS yon, status AS sonuc, kind AS tur,
       count(*) AS adet, count(DISTINCT phone) AS kisi,
       to_char(min(created_at) AT TIME ZONE 'Europe/Istanbul', 'HH24:MI') AS ilk,
       to_char(max(created_at) AT TIME ZONE 'Europe/Istanbul', 'HH24:MI') AS son
FROM public.wa_message_log WHERE organization_id = '$DEMO' AND created_at >= '2026-12-15 00:00+03'
GROUP BY 1, 2, 3, 4 ORDER BY min(created_at);
SQL
}
sql_ayarla() { cat <<SQL
INSERT INTO public.app_secrets (key, value) VALUES ('SATIS_HESAP_OTOMATIK', '$1')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
SQL
}
sql_isaret() { # $1 ekle|sil  $2 sekiz haneli kod
    cat <<SQL
DO \$do\$
DECLARE n int; k uuid;
BEGIN
    SELECT count(*), min(owner_id::text)::uuid INTO n, k FROM (SELECT DISTINCT owner_id FROM public.organizations WHERE owner_id::text LIKE '$2%') t;
    IF n <> 1 THEN RAISE EXCEPTION 'DURDU: bu koda uyan % hesap var, tam 1 olmaliydi. Hicbir sey degismedi.', n; END IF;
    IF '$1' = 'ekle' THEN INSERT INTO public.satis_test_hesaplari (user_id) VALUES (k) ON CONFLICT DO NOTHING;
    ELSE DELETE FROM public.satis_test_hesaplari WHERE user_id = k; END IF;
END \$do\$;
SQL
}

# Evolution'a yalnız GET atar; numaralar burada kısaltılır.
hatlar() {
    echo "4) EVOLUTION'DAKI HATLAR"
    "${SSH[@]}" bash -s -- "$DB" "$FN" <<'UZAK' | python3 -c '
import json, sys
demo = "tf_" + sys.argv[1].replace("-", "")
try: l = json.load(sys.stdin)
except Exception: sys.exit("   Evolution okunamadi (cevap JSON degil).")
if not isinstance(l, list): sys.exit("   Evolution okunamadi: " + str(l)[:120])
def al(x):
    x = x.get("instance", x)
    no = str(x.get("ownerJid") or x.get("owner") or "").split("@")[0].split(":")[0]
    return dict(ad=x.get("name") or x.get("instanceName") or "", durum=x.get("connectionStatus") or x.get("status") or x.get("state") or "?", no=no, profil=x.get("profileName") or "(bos)")
h = [al(x) for x in l]
satis = next((x for x in h if x["ad"] == "luera_satis"), None)
d = next((x for x in h if x["ad"] == demo), None)
def yaz(et, x):
    print("   " + et + ": " + ("Evolution hatti YOK" if not x else "durum=" + x["durum"] + "  numara=" + ("…" + x["no"][-2:] if x["no"] else "yok") + "  profil adi=" + x["profil"]))
yaz("Satis hatti (luera_satis)", satis); yaz("Demo salon", d)
if d and satis and d["no"] and satis["no"]: print("   Demo hatti satis numarasina mi bagli: " + ("EVET" if d["no"] == satis["no"] else "HAYIR"))
if satis and satis["no"]:
    ayni = [x["ad"][:11] + "… (" + x["durum"] + ")" for x in h if x["no"] == satis["no"] and x is not satis]
    print("   Satis numarasina bagli BASKA hat: " + (", ".join(ayni) or "yok"))
' "$DEMO"
set -eu
oku() {
    v=$(docker exec "$2" printenv "$3" 2>/dev/null || true)
    [ -n "$v" ] || v=$(docker exec -u postgres "$1" psql -U supabase_admin -d postgres -tAc "select value from public.app_secrets where key='$3'")
    printf %s "$v"
}
url=$(oku "$1" "$2" EVOLUTION_API_URL); key=$(oku "$1" "$2" EVOLUTION_API_KEY)
printf 'header = "apikey: %s"\n' "$key" | curl -sS -m 20 -K - "${url%/}/instance/fetchInstances"
UZAK
    if [ -n "$("${SSH[@]}" "docker exec $FN printenv SATIS_HESAP_OTOMATIK 2>/dev/null || true")" ]; then
        echo "   UYARI: SATIS_HESAP_OTOMATIK sunucu ortaminda da tanimli; tablodaki ayari ezer. Claude'a soyleyin."
    fi
}

case "${1:-}" in
    --sql) shift; f="sql_$1"; shift; "$f" "$@" ;;   # yalnız yerel sınama: SQL'i yazar, bağlanmaz
    demo-mesaj) { echo 'SET default_transaction_read_only = on;'; sql_demo_mesaj; } | calistir ;;
    durum) { echo 'SET default_transaction_read_only = on;'; sql_ayar; sql_hesaplar; sql_demo; } | calistir; hatlar ;;
    ac|kapat)
        sql_ayar | calistir
        if [ "$1" = ac ]; then deger=acik; soru="Bottaki otomatik deneme hesabı HERKESE açılsın mı?"; else deger=kapali; soru="Otomatik deneme hesabı KAPATILSIN mı?"; fi
        read -r -p "$soru (evet yazın) " c
        [ "$c" = evet ] || { echo "Vazgeçildi, hiçbir şey değişmedi."; exit 0; }
        { sql_ayarla "$deger"; sql_ayar; } | calistir ;;
    isaretle|isareti-kaldir)
        sql_hesaplar | calistir
        [ "$1" = isaretle ] && is=ekle || is=sil
        shift; kodlar="$*"
        if [ -n "$kodlar" ]; then
            read -r -p "Bu hesaplar için sürdürülsün mü: $kodlar (evet yazın) " c
            [ "$c" = evet ] || { echo "Vazgeçildi, hiçbir şey değişmedi."; exit 0; }
        else
            read -r -p "Hesap kodları (ilk sütun, 8 hane; aralarına boşluk): " kodlar
        fi
        [[ "$kodlar" =~ ^[0-9a-f]{8}(\ [0-9a-f]{8})*$ ]] || { echo "Her kod 8 haneli olmalı. Hiçbir şey değişmedi."; exit 1; }
        { echo 'BEGIN;'; for k in $kodlar; do sql_isaret "$is" "$k"; done; echo 'COMMIT;'; sql_hesaplar; } | calistir ;;
    *) sed -n '2,9p' "$0"; exit 1 ;;
esac
