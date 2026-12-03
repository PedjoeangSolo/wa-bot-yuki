# WA Bot Yuki

Bot WhatsApp AI pribadi berbasis **Baileys** + **Google Gemini**, ditulis dalam
satu file Node.js (`bot.js`) dan dirancang untuk berjalan di **Termux** (Android).

Bot ini berperan sebagai **Yuki**, asisten pribadi pemilik nomor, dan membalas
chat pribadi secara otomatis. Bot ini **tidak menyamar** sebagai pemilik nomor —
setiap balasan AI ditandai dengan tanda tangan `~yuki`.

## Fitur

- **Dua mode balas** (diatur lewat `config.json`):
  - `langsung` — balas otomatis setelah jeda acak 3–5 detik.
  - `draf` — draf balasan dikirim ke chat diri sendiri; balas hanya setelah
    persetujuan `OK <kode>`, bisa juga diubah dulu (`<kode>: teks`) atau
    ditolak (`NO <kode>`).
- **Ingatan per kontak** — 40 pesan terakhir per kontak disimpan persisten di
  `riwayat.json`, termasuk balasan manual pemilik, supaya gaya balasannya nyambung.
- **Laporan** — semua balasan otomatis dilaporkan ke chat diri sendiri.
- **Saklar** — kirim `BOT OFF` / `BOT ON` di chat diri sendiri untuk
  mematikan/menghidupkan bot tanpa menghentikan prosesnya.
- Hanya chat pribadi yang diproses; grup, status, dan newsletter diabaikan.
  Pesan non-teks tidak dibalas, hanya diberitahukan ke pemilik.

## Syarat

- Node.js (di Termux: `pkg install nodejs`)
- API key Google Gemini dari [Google AI Studio](https://aistudio.google.com)
  (bot ini memakai model `gemini-3.5-flash-lite`)

## Cara pakai (Termux)

```bash
pkg install nodejs git
mkdir -p ~/wa-bot && cd ~/wa-bot
# salin bot.js dan package.json ke folder ini, lalu:
npm install @whiskeysockets/baileys qrcode-terminal pino
node bot.js
```

1. Jalan pertama membuat `config.json` dari contoh bawaan lalu berhenti.
2. Edit `config.json` (mis. `nano config.json`): isi `geminiApiKey` dan
   `nomorSaya` (format `628xxx`, hanya angka).
3. Jalankan lagi `node bot.js`, lalu masukkan kode pairing 8 karakter di
   WhatsApp → Perangkat tertaut → Tautkan perangkat → "Tautkan dengan nomor
   telepon saja".
4. Setelah terhubung, bot aktif selama sesi Termux menyala. Pakai
   `termux-wake-lock` agar tidak mudah dimatikan sistem.

Menjalankan ulang tidak perlu pairing lagi — sesi tersimpan di folder `sesi/`.
Bila bot ter-logout, hapus folder `sesi/` dan pairing ulang.

## Konfigurasi (`config.json`)

| Kunci | Fungsi |
| --- | --- |
| `geminiApiKey` | API key Google Gemini (jangan dibagikan / jangan di-commit) |
| `model` | Model Gemini yang dipakai |
| `namaSaya` | Nama pemilik nomor |
| `persona` | Instruksi kepribadian bot |
| `nomorSaya` | Nomor WA pemilik (untuk pairing kode & chat diri sendiri) |
| `tandaAI` | Tanda tangan di akhir balasan AI |
| `hanyaKontak` | Daftar nomor yang boleh dibalas; kosong = semua chat pribadi |
| `modeBalas` | `langsung` atau `draf` |
| `jedaBalasMinDetik` / `jedaBalasMaksDetik` | Rentang jeda acak sebelum membalas |
| `aktif` | Keadaan awal saklar bot |

## Peringatan

Baileys adalah library **tidak resmi**. Memakai bot pada nomor WhatsApp pribadi
berisiko nomor dibatasi atau diblokir oleh WhatsApp. Gunakan dengan wajar dan
atas risiko sendiri.

File `config.json`, folder `sesi/`, dan `riwayat.json` berisi data pribadi —
sudah masuk `.gitignore`, jangan di-commit manual.
