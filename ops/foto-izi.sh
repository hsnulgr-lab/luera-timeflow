#!/usr/bin/env bash
# Satış botu · müşterinin gönderdiği fotoğraf nerede duruyor?  YALNIZ OKUR, YALNIZ SAYAR.
#   bash ops/foto-izi.sh
# Hiçbir şey silmez, değiştirmez, dosyaya yazmaz. Fotoğraf, isim, numara ve anahtar ekrana yazılmaz.
set -euo pipefail
HOST=root@76.13.4.164
DB=supabase-db-t6yi63jbebvj6c7oo7yjofnt
FN=supabase-edge-functions-t6yi63jbebvj6c7oo7yjofnt
SSH=(ssh -i "$HOME/.ssh/luera_vps" "$HOST")

say() { python3 -c '
import json, sys
kayit, hata, kanca = [], [], None
for satir in sys.stdin:
    satir = satir.strip()
    if not satir: continue
    try: j = json.loads(satir)
    except Exception: hata.append("JSON degil"); continue
    if isinstance(j, dict) and "messages" in j:
        m = j["messages"]; kayit += m.get("records", []) if isinstance(m, dict) else m
    elif isinstance(j, list): kayit += j
    elif isinstance(j, dict) and ("webhookBase64" in j or "enabled" in j): kanca = j
    else: hata.append(str(j.get("status") or j.get("error") or "beklenmeyen cevap")[:60] if isinstance(j, dict) else "beklenmeyen cevap")
def govde(r):
    m = r.get("message") or {}
    dis = bool(m.get("mediaUrl") or m.get("base64"))
    for k in ("ephemeralMessage", "viewOnceMessage", "viewOnceMessageV2", "documentWithCaptionMessage"):
        if isinstance(m.get(k), dict): m = m[k].get("message") or m
    return dis or bool(m.get("mediaUrl") or m.get("base64")), (m.get("imageMessage") or m.get("documentMessage") or {})
gelen = {r.get("id"): r for r in kayit if not (r.get("key") or {}).get("fromMe")}.values()
g = [govde(r) for r in gelen]
print("2) WHATSAPP SUNUCUSUNDAKI KAYIT (satis hatti, gelen fotograf ve belge)")
if hata: print("   Okunamayan cevap: " + ", ".join(sorted(set(hata))))
print("   Kayitli fotograf / belge        : %d" % len(g))
print("   Kucuk onizleme resmi duran      : %d" % sum(1 for m, i in g if i.get("jpegThumbnail")))
print("   Asil resmi acacak anahtar duran : %d" % sum(1 for m, i in g if i.get("mediaKey")))
print("   Dosya olarak ayrica saklanan    : %d" % sum(1 for m, i in g if m))
print("   Bota resmin kendisi gidiyor mu  : " + ("okunamadi" if kanca is None else "EVET" if kanca.get("webhookBase64") else "HAYIR"))
'; }
[ "${1:-}" = --say ] && { say; exit; }   # yalnız yerel sınama: stdin'i sayar, bağlanmaz

echo "1) TIMEFLOW VERITABANI (satis konusmalari)"
"${SSH[@]}" "docker exec -i -u postgres $DB psql -U supabase_admin -d postgres -q -v ON_ERROR_STOP=1 -At -F ' : ' -f -" <<'SQL'
SET default_transaction_read_only = on;
SELECT '   Yalniz [gorsel] yazan satir', count(*) FROM public.satis_mesajlar WHERE metin = '[görsel]'
UNION ALL SELECT '   Icinde resim verisi olan satir', count(*) FROM public.satis_mesajlar WHERE metin ~ '(/9j/|data:image|iVBORw0KGgo)'
UNION ALL SELECT '   Ozetinde resim verisi olan kisi', count(*) FROM public.satis_adaylari a WHERE a::text ~ '(/9j/|data:image|iVBORw0KGgo)';
SQL
"${SSH[@]}" bash -s -- "$DB" "$FN" <<'UZAK' | say
set -eu
oku() {
    v=$(docker exec "$2" printenv "$3" 2>/dev/null || true)
    [ -n "$v" ] || v=$(docker exec -u postgres "$1" psql -U supabase_admin -d postgres -tAc "select value from public.app_secrets where key='$3'")
    printf %s "$v"
}
url=$(oku "$1" "$2" EVOLUTION_API_URL); url=${url%/}; key=$(oku "$1" "$2" EVOLUTION_API_KEY)
hat=$(oku "$1" "$2" SATIS_INSTANCE); hat=${hat:-luera_satis}
cagir() { printf 'header = "apikey: %s"\n' "$key" | curl -sS -m 30 -K - "$@"; echo; }
cagir "$url/webhook/find/$hat"
for tur in imageMessage documentMessage documentWithCaptionMessage; do for s in 1 2 3; do
    cagir -H 'Content-Type: application/json' -d "{\"where\":{\"messageType\":\"$tur\"},\"page\":$s,\"offset\":100}" "$url/chat/findMessages/$hat"
done; done
UZAK
