# ECO-CONSOL (P25) — Düşük Emisyonlu Teslimat Konsolidasyonu Prototipi

**Proje Kodu:** `P25`  
**Öğrenci:** Ruzi Ahmedov (`2303013130`)  
**Sürüm:** `v1.0`

## Gereksinim Özeti
- **FG-01 (Sipariş Gruplama):** Aynı teslimat bölgesine ve zaman penceresine düşen yerel satıcı siparişlerini araç kapasite sınırına göre ≤ 2 saniyede gruplar.
- **FG-02 (Rota Planı ve KM Karşılaştırması):** Her konsolide grup için durak sırası üretir; bireysel seferler ile konsolide toplam km arasındaki farkı ve ≥ %25 tasarrufu gösterir.
- **FG-03 (CO₂ Hesabı ve Dışa Aktarım):** Tahmini CO₂ emisyon tasarrufunu hesaplar; sonuçları CSV/JSON olarak dışa aktarır ve geçersiz koordinatları reddeder.
- **KG-01 (Performans):** 30–100 siparişlik partilerde uçtan uca hesaplama ≤ 3 saniyedir.
- **KG-02 (Rol Sınırı):** Mikro Merkez Yöneticisi, Yerel Satıcı ve Kurye rolleri arasında erişim sınırını uygular.

## Nasıl Çalıştırılır?
1. Herhangi bir sunucu kurulumu gerekmeden `prototype/index.html` dosyasını tarayıcıda açabilir veya yerel bir HTTP sunucusuyla çalıştırabilirsiniz:
   ```bash
   cd prototype
   python -m http.server 8080
   ```
   Ardından tarayıcıdan `http://localhost:8080` adresine gidin.
2. **GitHub Pages ile Ücretsiz Demo Linki Alma:**
   - `prototype/` klasöründeki dosyaları bir GitHub deposuna yükleyin.
   - `Settings -> Pages -> Deploy from a branch` yolunu izleyin.
   - Oluşan `https://<kullanici>.github.io/<depo>/` bağlantısını Word dosyasındaki Ek 2 Teslim Kontrol Listesi'ne ekleyin.
