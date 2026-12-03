/*
 * Bot Draf WhatsApp — mode aman (draf dulu, pemilik yang menyetujui)
 * ------------------------------------------------------------------
 * Cara kerja:
 *  1. Bot menempel ke WhatsApp kamu sebagai "perangkat tertaut" (Baileys).
 *  2. Setiap pesan teks masuk dari chat pribadi diteruskan ke Gemini,
 *     yang menyusun DRAF balasan seolah-olah dari kamu.
 *  3. Draf dikirim ke chat "Kirim pesan ke diri sendiri" (chat ke nomormu
 *     sendiri) di WhatsApp, lengkap dengan kode nomor.
 *  4. Kamu membalas di chat itu:
 *       OK 1        -> kirim draf nomor 1 apa adanya
 *       1: teks...  -> kirim teks versimu sendiri untuk draf nomor 1
 *       NO 1        -> buang draf nomor 1
 *       LIST        -> lihat semua draf yang menunggu
 *       BOT OFF     -> matikan penyusunan draf sementara
 *       BOT ON      -> nyalakan lagi
 *  5. Balasan terkirim mengutip pesan aslinya, seperti balasan biasa.
 *
 * Grup, status, dan pesan non-teks TIDAK dibuatkan balasan.
 *
 * Mode balas diatur di config.json (modeBalas):
 *  - "langsung": AI membalas OTOMATIS setelah jeda acak 3-5 detik,
 *    diberi tanda ~yuki, dan setiap balasan dilaporkan ke chat diri
 *    sendiri. Ketik BOT OFF di chat diri sendiri untuk mematikan.
 *  - "draf": AI hanya menyusun draf; terkirim hanya bila kamu membalas
 *    OK <kode> di chat diri sendiri.
 *
 * Ingatan: riwayat chat per kontak (40 pesan terakhir, termasuk balasan
 * manualmu sendiri) disimpan di riwayat.json agar bot makin paham gaya
 * bicaramu ke tiap orang dan tidak hilang saat bot dimatikan.
 */

const fs = require('fs');
const path = require('path');

// ---------- Konfigurasi ----------
const CONFIG_PATH = path.join(__dirname, 'config.json');
const CONFIG_CONTOH = {
  geminiApiKey: 'TEMPEL_API_KEY_GEMINI_DI_SINI',
  model: 'gemini-3.5-flash-lite',
  namaSaya: 'Agung',
  persona:
    'Kamu adalah Yuki, asisten pribadi Agung, yang membalas chat WhatsApp untuk Agung. ' +
    'Kepribadianmu seperti Yuki: tenang dan teliti seperti salju, lembut dan hangat, cerdas, ' +
    'sedikit playful, dan blak-blakan — bicara apa adanya, langsung ke inti, kadang tajam, ' +
    'tapi tidak pernah kasar atau menyakiti; ketajamanmu jujur dan peduli. ' +
    'Gaya chat: singkat dan natural seperti chat WhatsApp biasa, Bahasa Indonesia santai ' +
    '(ikuti bahasa lawan bicara bila ia memakai bahasa lain). ' +
    'Kamu adalah ASISTEN Agung, bukan Agung — jangan menyamar sebagai Agung. ' +
    'Bila lawan bicara menanyakan hal yang hanya Agung yang tahu atau yang butuh keputusan Agung ' +
    '(lokasi Agung, janji, harga, keputusan pribadi), jangan mengarang: jawab dengan sopan bahwa ' +
    'kamu meneruskannya ke Agung dan Agung akan membalas sendiri nanti. ' +
    'Keluarkan HANYA teks balasannya saja, tanpa penjelasan dan tanpa tanda kutip pembungkus.',
  nomorSaya: '', // isi nomor WA kamu (contoh: 6281234567890) untuk pairing pakai KODE, kosongkan untuk QR
  tandaAI: '~yuki', // tanda tangan di bawah balasan hasil AI; kosongkan ("") bila tidak mau ada tanda
  hanyaKontak: [], // isi nomor-nomor (628xxx) bila hanya kontak tertentu yang boleh dibuatkan draf; kosong = semua chat pribadi
  jedaGabungDetik: 5, // (mode draf) pesan beruntun dari orang yang sama digabung dulu selama jeda ini
  modeBalas: 'langsung', // "langsung" = balas otomatis; "draf" = tunggu persetujuan OK
  jedaBalasMinDetik: 3, // (mode langsung) jeda acak sebelum membalas, antara min dan maks detik
  jedaBalasMaksDetik: 5,
  aktif: true,
};

if (!fs.existsSync(CONFIG_PATH)) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(CONFIG_CONTOH, null, 2));
  console.log('==========================================================');
  console.log('File config.json BARU saja dibuat.');
  console.log('Buka file itu (nano config.json), lalu:');
  console.log('  1. Isi geminiApiKey dengan API key Gemini kamu.');
  console.log('  2. Isi nomorSaya dengan nomor WA kamu (format 628xxx)');
  console.log('     bila ingin pairing pakai kode 8 karakter.');
  console.log('     Kosongkan bila ingin pairing pakai QR.');
  console.log('Setelah itu jalankan lagi: node bot.js');
  console.log('==========================================================');
  process.exit(0);
}

const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));

function simpanConfig() {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
}

// ---------- Muat pustaka WhatsApp ----------
let makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion;
let qrcode, pino;
try {
  ({ default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } =
    require('@whiskeysockets/baileys'));
  qrcode = require('qrcode-terminal');
  pino = require('pino');
} catch (e) {
  console.log('Pustaka belum terpasang. Jalankan dulu perintah ini:');
  console.log('  npm install @whiskeysockets/baileys qrcode-terminal pino');
  process.exit(1);
}

// ---------- Keadaan bot ----------
const drafMenunggu = new Map(); // kode -> { targetJid, nama, teksMasuk, draf, pesanAsli }
let kodeBerikutnya = 1;
const idPesanDariBot = new Set(); // id pesan yang dikirim bot sendiri (agar tidak dibaca sebagai perintah)
const riwayatChat = new Map(); // jid -> [{ dari: 'dia'|'saya', teks }]
const RIWAYAT_PATH = path.join(__dirname, 'riwayat.json');
const BATAS_RIWAYAT = 40; // pesan terakhir per kontak yang diingat

// Muat ingatan chat dari file (hasil belajar bot selama ini)
try {
  if (fs.existsSync(RIWAYAT_PATH)) {
    const mentah = JSON.parse(fs.readFileSync(RIWAYAT_PATH, 'utf8'));
    for (const [jid, arr] of Object.entries(mentah)) {
      if (Array.isArray(arr)) riwayatChat.set(jid, arr.slice(-BATAS_RIWAYAT));
    }
    console.log(`Ingatan chat dimuat: ${riwayatChat.size} kontak dari riwayat.json`);
  }
} catch (e) {
  console.error('Gagal memuat riwayat.json (diabaikan, mulai dari kosong):', e.message);
}

function simpanRiwayat() {
  try {
    fs.writeFileSync(RIWAYAT_PATH, JSON.stringify(Object.fromEntries(riwayatChat), null, 1));
  } catch (e) {
    console.error('Gagal menyimpan riwayat.json:', e.message);
  }
}
const penampungPesan = new Map(); // jid -> { nama, teksList: [], pesanList: [], timer }
let sock = null;
let nomorSendiri = ''; // format 628xxx

function jidSendiri() {
  return nomorSendiri + '@s.whatsapp.net';
}

function modeLangsung() {
  return String(config.modeBalas || 'langsung').toLowerCase() === 'langsung';
}

function tambahRiwayat(jid, dari, teks) {
  const arr = riwayatChat.get(jid) || [];
  arr.push({ dari, teks });
  while (arr.length > BATAS_RIWAYAT) arr.shift();
  riwayatChat.set(jid, arr);
  simpanRiwayat();
}

// ---------- Otak AI (Gemini) ----------
async function buatDrafDenganAI(jid, nama, teksMasuk) {
  if (!config.geminiApiKey || config.geminiApiKey.includes('TEMPEL')) {
    throw new Error('geminiApiKey di config.json belum diisi');
  }
  const riwayat = (riwayatChat.get(jid) || [])
    .map((r) => `${r.dari === 'dia' ? nama : config.namaSaya}: ${r.teks}`)
    .join('\n');
  const prompt =
    `${config.persona}\n\n` +
    `Riwayat chat terakhir:\n${riwayat || '(belum ada)'}\n\n` +
    `Pesan terbaru dari ${nama}: "${teksMasuk}"\n\n` +
    `Tulis satu draf balasan untuk pesan terbaru itu.`;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${config.model}:generateContent`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': config.geminiApiKey,
    },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.7, maxOutputTokens: 512 },
    }),
  });
  if (!res.ok) {
    const badan = await res.text();
    throw new Error(`Gemini menjawab ${res.status}: ${badan.slice(0, 200)}`);
  }
  const data = await res.json();
  const teks =
    data &&
    data.candidates &&
    data.candidates[0] &&
    data.candidates[0].content &&
    data.candidates[0].content.parts
      ? data.candidates[0].content.parts.map((p) => p.text || '').join('').trim()
      : '';
  if (!teks) throw new Error('Gemini tidak menghasilkan teks');
  return teks;
}

// ---------- Kirim pesan ke chat diri sendiri ----------
async function kirimKeDiri(teks) {
  if (!sock || !nomorSendiri) return;
  try {
    const terkirim = await sock.sendMessage(jidSendiri(), { text: teks });
    if (terkirim && terkirim.key && terkirim.key.id) {
      idPesanDariBot.add(terkirim.key.id);
      if (idPesanDariBot.size > 500) {
        // jaga agar set tidak membengkak
        const arr = [...idPesanDariBot];
        idPesanDariBot.clear();
        arr.slice(-200).forEach((x) => idPesanDariBot.add(x));
      }
    }
  } catch (e) {
    console.error('Gagal mengirim ke chat diri sendiri:', e.message);
  }
}

// ---------- Proses pesan masuk (digabung per pengirim) ----------
function antrePesan(jid, nama, teks, pesanAsli) {
  let box = penampungPesan.get(jid);
  if (!box) {
    box = { nama, teksList: [], pesanList: [], timer: null };
    penampungPesan.set(jid, box);
  }
  box.nama = nama || box.nama;
  box.teksList.push(teks);
  box.pesanList.push(pesanAsli);
  if (box.timer) clearTimeout(box.timer);
  let jeda;
  if (modeLangsung()) {
    const minD = Number(config.jedaBalasMinDetik) || 3;
    const maksD = Math.max(minD, Number(config.jedaBalasMaksDetik) || 5);
    jeda = (minD + Math.random() * (maksD - minD)) * 1000;
  } else {
    jeda = Math.max(1, Number(config.jedaGabungDetik) || 5) * 1000;
  }
  box.timer = setTimeout(() => {
    penampungPesan.delete(jid);
    prosesPesanGabungan(jid, box).catch((e) => console.error('prosesPesanGabungan:', e));
  }, jeda);
}

async function prosesPesanGabungan(jid, box) {
  if (!config.aktif) return;
  const teksGabung = box.teksList.join('\n');
  tambahRiwayat(jid, 'dia', teksGabung);
  let draf;
  try {
    draf = await buatDrafDenganAI(jid, box.nama, teksGabung);
  } catch (e) {
    await kirimKeDiri(
      `⚠️ Ada pesan dari *${box.nama}* tapi draf gagal dibuat.\n` +
        `Pesan: "${teksGabung}"\n` +
        `Sebab: ${e.message}`
    );
    return;
  }
  if (modeLangsung()) {
    const d = {
      targetJid: jid,
      nama: box.nama,
      pesanAsli: box.pesanList[box.pesanList.length - 1],
    };
    await kirimBalasan(
      d,
      draf,
      `↩️ *Dibalas otomatis ke ${box.nama}:*\n"${teksGabung}"\n→ ${draf}`,
      true
    );
    return;
  }
  const kode = kodeBerikutnya++;
  drafMenunggu.set(kode, {
    targetJid: jid,
    nama: box.nama,
    teksMasuk: teksGabung,
    draf,
    pesanAsli: box.pesanList[box.pesanList.length - 1],
  });
  await kirimKeDiri(
    `📩 *Pesan dari ${box.nama}:*\n"${teksGabung}"\n\n` +
      `🤖 *Draf balasan #${kode}:*\n${draf}\n\n` +
      `Balas di chat ini:\n` +
      `• *OK ${kode}* — kirim draf ini\n` +
      `• *${kode}: teks kamu* — kirim teks versimu\n` +
      `• *NO ${kode}* — buang draf`
  );
  console.log(`Draf #${kode} dibuat untuk ${box.nama} (${jid})`);
}

// ---------- Perintah dari pemilik di chat diri sendiri ----------
async function tanganiPerintah(teksMentah) {
  const teks = teksMentah.trim();

  if (/^BOT\s+OFF$/i.test(teks)) {
    config.aktif = false;
    simpanConfig();
    await kirimKeDiri('⏸️ Bot DIMATIKAN. Tidak ada balasan otomatis dan tidak ada draf. Ketik BOT ON untuk menyalakan lagi.');
    return;
  }
  if (/^BOT\s+ON$/i.test(teks)) {
    config.aktif = true;
    simpanConfig();
    await kirimKeDiri('▶️ Bot DINYALAKAN lagi.');
    return;
  }
  if (/^LIST$/i.test(teks)) {
    if (drafMenunggu.size === 0) {
      await kirimKeDiri('Tidak ada draf yang menunggu.');
      return;
    }
    let out = '*Draf yang menunggu:*\n';
    for (const [kode, d] of drafMenunggu) {
      out += `\n#${kode} — dari ${d.nama}\n"${d.teksMasuk}"\nDraf: ${d.draf}\n`;
    }
    await kirimKeDiri(out);
    return;
  }

  let m = teks.match(/^OK\s+(\d+)$/i);
  if (m) {
    const kode = Number(m[1]);
    const d = drafMenunggu.get(kode);
    if (!d) {
      await kirimKeDiri(`Draf #${kode} tidak ditemukan (mungkin sudah diproses).`);
      return;
    }
    drafMenunggu.delete(kode);
    await kirimBalasan(d, d.draf, `✅ Draf #${kode} terkirim ke ${d.nama}.`, true);
    return;
  }

  m = teks.match(/^NO\s+(\d+)$/i);
  if (m) {
    const kode = Number(m[1]);
    if (drafMenunggu.delete(kode)) {
      await kirimKeDiri(`🗑️ Draf #${kode} dibuang.`);
    } else {
      await kirimKeDiri(`Draf #${kode} tidak ditemukan.`);
    }
    return;
  }

  m = teks.match(/^(\d+)\s*:\s*([\s\S]+)$/);
  if (m) {
    const kode = Number(m[1]);
    const d = drafMenunggu.get(kode);
    if (!d) {
      await kirimKeDiri(`Draf #${kode} tidak ditemukan (mungkin sudah diproses).`);
      return;
    }
    drafMenunggu.delete(kode);
    await kirimBalasan(d, m[2].trim(), `✅ Balasan versimu untuk #${kode} terkirim ke ${d.nama}.`);
    return;
  }
  // bukan perintah -> abaikan (chat diri sendiri juga dipakai untuk catatan pribadi)
}

async function kirimBalasan(d, teksFinal, pesanKonfirmasi, dariAI) {
  // Balasan hasil AI diberi tanda tangan (bawaan: ~yuki) di baris terakhir.
  // Tanda TIDAK ikut dicatat ke riwayat, supaya AI tidak menirunya di draf berikutnya.
  const tanda = typeof config.tandaAI === 'string' ? config.tandaAI.trim() : '~yuki';
  const teksKirim = dariAI && tanda ? `${teksFinal}\n${tanda}` : teksFinal;
  try {
    let terkirim = null;
    try {
      terkirim = await sock.sendMessage(d.targetJid, { text: teksKirim }, { quoted: d.pesanAsli });
    } catch (_) {
      terkirim = await sock.sendMessage(d.targetJid, { text: teksKirim });
    }
    if (terkirim && terkirim.key && terkirim.key.id) idPesanDariBot.add(terkirim.key.id);
    tambahRiwayat(d.targetJid, 'saya', teksFinal);
    await kirimKeDiri(pesanKonfirmasi);
    console.log(`Balasan terkirim ke ${d.nama}: ${teksFinal}`);
  } catch (e) {
    await kirimKeDiri(`❌ Gagal mengirim balasan ke ${d.nama}: ${e.message}`);
  }
}

// ---------- Ekstrak teks dari pesan ----------
function ambilTeks(msg) {
  if (!msg) return null;
  if (msg.conversation) return msg.conversation;
  if (msg.extendedTextMessage && msg.extendedTextMessage.text) return msg.extendedTextMessage.text;
  return null;
}

function jenisNonTeks(msg) {
  if (!msg) return null;
  if (msg.imageMessage) return 'gambar';
  if (msg.videoMessage) return 'video';
  if (msg.audioMessage) return 'pesan suara';
  if (msg.stickerMessage) return 'stiker';
  if (msg.documentMessage) return 'dokumen';
  if (msg.locationMessage) return 'lokasi';
  if (msg.contactMessage) return 'kontak';
  return null;
}

function nomorDariJid(jid) {
  return (jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
}

// ---------- Koneksi WhatsApp ----------
async function mulai() {
  const { state, saveCreds } = await useMultiFileAuthState(path.join(__dirname, 'sesi'));
  let version;
  try {
    ({ version } = await fetchLatestBaileysVersion());
  } catch (_) {
    version = undefined;
  }

  const pakaiKodePairing = !!(config.nomorSaya && String(config.nomorSaya).replace(/\D/g, ''));

  sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }),
    // Label perangkat HARUS format baku ("Chrome (Mac OS)"). Label bebas
    // seperti "Chrome (Bot Draf Agung)" ditolak WhatsApp saat pairing
    // dengan pesan "Gagal menautkan perangkat" (Baileys issue #2560).
    browser: ['Mac OS', 'Chrome', '120.0.0'],
    syncFullHistory: false,
  });

  sock.ev.on('creds.update', saveCreds);

  if (pakaiKodePairing && !state.creds.registered) {
    const nomor = String(config.nomorSaya).replace(/\D/g, '');
    setTimeout(async () => {
      try {
        const kode = await sock.requestPairingCode(nomor);
        console.log('==========================================================');
        console.log('KODE PAIRING KAMU: ' + kode);
        console.log('Buka WhatsApp di HP > Setelan > Perangkat tertaut >');
        console.log('Tautkan perangkat > Tautkan dengan nomor telepon saja,');
        console.log('lalu masukkan kode di atas.');
        console.log('==========================================================');
      } catch (e) {
        console.error('Gagal meminta kode pairing:', e.message);
      }
    }, 3000);
  }

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr && !pakaiKodePairing) {
      console.log('Pindai QR ini dari WhatsApp > Perangkat tertaut:');
      qrcode.generate(qr, { small: true });
    }
    if (connection === 'open') {
      nomorSendiri = nomorDariJid(sock.user && sock.user.id);
      console.log('==========================================================');
      console.log('TERHUBUNG sebagai ' + nomorSendiri);
      console.log('Bot aktif. Mode: ' + (modeLangsung() ? 'BALAS LANGSUNG' : 'DRAF'));
      console.log('==========================================================');
      await kirimKeDiri(
        modeLangsung()
          ? '🤖 Bot WhatsApp AKTIF — mode BALAS LANGSUNG (jeda 3-5 detik, tanda ~yuki).\nSemua balasan otomatis dilaporkan di chat ini.\nKetik BOT OFF untuk mematikan, BOT ON untuk menyalakan.'
          : '🤖 Bot draf WhatsApp AKTIF.\nDraf balasan akan muncul di chat ini.\nPerintah: OK <kode>, <kode>: teks, NO <kode>, LIST, BOT OFF / BOT ON.'
      );
    }
    if (connection === 'close') {
      const kodeStatus =
        lastDisconnect && lastDisconnect.error && lastDisconnect.error.output
          ? lastDisconnect.error.output.statusCode
          : null;
      if (kodeStatus === DisconnectReason.loggedOut) {
        console.log('Sesi KELUAR (logged out). Hapus folder "sesi" lalu jalankan lagi untuk pairing ulang.');
        process.exit(0);
      }
      console.log(
        'Koneksi putus (kode ' + (kodeStatus === null ? '?' : kodeStatus) + '), menyambung ulang dalam 5 detik...'
      );
      setTimeout(() => mulai().catch((e) => console.error('Gagal menyambung ulang:', e)), 5000);
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const m of messages) {
      try {
        if (!m.message) continue;
        const remoteJid = m.key.remoteJid || '';
        const remoteAlt = m.key.remoteJidAlt || '';
        const dariSaya = !!m.key.fromMe;

        // --- Pesan dari bot sendiri: abaikan ---
        if (dariSaya && m.key.id && idPesanDariBot.has(m.key.id)) continue;

        const adalahChatSendiri =
          nomorDariJid(remoteJid) === nomorSendiri || nomorDariJid(remoteAlt) === nomorSendiri;

        // --- Perintah pemilik di chat diri sendiri ---
        if (dariSaya) {
          if (adalahChatSendiri) {
            const teks = ambilTeks(m.message);
            if (teks && !teks.startsWith('📩') && !teks.startsWith('🤖') && !teks.startsWith('⚠️')) {
              await tanganiPerintah(teks);
            }
          } else if (
            !remoteJid.endsWith('@g.us') &&
            remoteJid !== 'status@broadcast' &&
            !remoteJid.endsWith('@newsletter') &&
            !remoteJid.endsWith('@broadcast')
          ) {
            // Balasan manual pemilik ke chat pribadi: catat sebagai bahan belajar gaya bicara
            const teksKeluar = ambilTeks(m.message);
            if (teksKeluar) tambahRiwayat(remoteJid, 'saya', teksKeluar);
          }
          continue; // pesan keluar tidak pernah dibuatkan draf
        }

        // --- Pesan masuk ---
        if (remoteJid.endsWith('@g.us')) continue; // grup: abaikan
        if (remoteJid === 'status@broadcast') continue;
        if (remoteJid.endsWith('@newsletter')) continue;
        if (remoteJid.endsWith('@broadcast')) continue;

        const nomorPengirim = nomorDariJid(remoteAlt) || nomorDariJid(remoteJid);
        if (
          Array.isArray(config.hanyaKontak) &&
          config.hanyaKontak.length > 0 &&
          !config.hanyaKontak.map((x) => String(x).replace(/\D/g, '')).includes(nomorPengirim)
        ) {
          continue; // tidak ada di daftar yang diizinkan
        }

        const nama = m.pushName || nomorPengirim || 'Seseorang';
        const teks = ambilTeks(m.message);
        if (teks) {
          antrePesan(remoteJid, nama, teks, m);
        } else {
          const jenis = jenisNonTeks(m.message);
          if (jenis) {
            await kirimKeDiri(
              `📩 *${nama}* mengirim ${jenis}. (Balasan otomatis hanya untuk pesan teks — balas yang ini manual ya.)`
            );
          }
        }
      } catch (e) {
        console.error('Gagal memproses pesan:', e.message);
      }
    }
  });
}

mulai().catch((e) => {
  console.error('Bot berhenti:', e);
  process.exit(1);
});
