# Inbox Alias Internal

Website ini sekarang punya dua mode:

- **Demo mode**: buka `index.html` langsung dari file explorer. Data yang tampil adalah mock.
- **Connected mode**: jalankan `node server.js`, lalu buka `http://localhost:3000`. Frontend akan memanggil backend lokal.

## Alur Email Yang Benar

1. Pengirim mengirim email ke alias domain, contoh `kyycaan2@depoizon.my.id`.
2. Cloudflare Email Routing untuk `depoizon.my.id` meneruskan email itu ke Gmail tujuan Anda.
3. Backend `server.js` membaca Gmail tujuan lewat IMAP app password atau Gmail API.
4. Frontend menampilkan email dari endpoint backend:
   - `GET /api/aliases`
   - `GET /api/inbox?alias=kyycaan2`
   - `GET /api/search?alias=kyycaan2&q=kata`
   - `GET /api/message/:id`

Kalau email dikirim langsung ke Gmail tujuan, misalnya `proyek.suntik@gmail.com`, Cloudflare Email Routing tidak terlibat dan alias `kyycaan2@depoizon.my.id` tidak akan muncul sebagai penerima alias. Untuk menguji alias, kirim ke `kyycaan<number>@depoizon.my.id`.

## Setup Cloudflare Email Routing

Di dashboard Cloudflare untuk domain `depoizon.my.id`:

1. Pastikan Email Routing aktif dan MX record Cloudflare sudah terpasang.
2. Tambahkan destination address Gmail Anda dan klik link verifikasi dari Cloudflare.
3. Buat routing rule:
   - Custom address: `kyycaan2@depoizon.my.id`, atau
   - Aktifkan catch-all address agar semua variasi `*@depoizon.my.id` diteruskan.
4. Arahkan rule/catch-all ke Gmail tujuan.
5. Pastikan rule statusnya Active.

Cloudflare Email Routing hanya meneruskan email. Cloudflare tidak menyimpan inbox untuk dibaca web, jadi backend tetap perlu membaca Gmail atau sumber email sah lain.

## Isolasi Multi-Alias

Setiap alias diperlakukan sebagai inbox virtual sendiri. Backend tidak boleh mencampur pesan antar alias. Aturan filternya:

```js
detectedAlias === requestedAlias
```

Contoh:

```text
GET /api/inbox?alias=kyycaan1
```

Hanya boleh mengembalikan pesan yang raw email-nya memiliki identifier `kyycaan1@depoizon.my.id`, misalnya di `To`, `Delivered-To`, `Envelope-To`, `X-Original-To`, atau header forwarding lain.

Contoh schema database dan query filter tersedia di `database.sql`. Detail desain multi-alias ada di `MULTI_ALIAS.md`.

## Setup Gmail Dengan App Password

Gunakan cara ini kalau Anda sudah membuat Google app password.

1. Pastikan IMAP aktif di Gmail:
   - Gmail Settings
   - See all settings
   - Forwarding and POP/IMAP
   - Enable IMAP
2. Salin `.env.example` menjadi `.env`.
3. Isi:
   - `EMAIL_AUTH_MODE=imap`
   - `GMAIL_ADDRESS=proyek.suntik@gmail.com`
   - `GMAIL_APP_PASSWORD=` dengan app password 16 karakter tanpa spasi
4. Install dependency:

```bash
npm install
```

5. Jalankan server:

```bash
npm start
```

6. Buka:

```text
http://localhost:3000
```

Untuk test, kirim email dari akun lain ke `kyycaan2@depoizon.my.id`. Jangan kirim langsung ke `proyek.suntik@gmail.com` kalau ingin mengecek alias Cloudflare.

## Setup Gmail API Opsional

1. Ubah `.env` menjadi `EMAIL_AUTH_MODE=gmail_api`.
2. Buat Google Cloud project.
3. Enable Gmail API.
4. Buat OAuth Client untuk akun Gmail tujuan forwarding.
5. Ambil refresh token dengan scope read-only Gmail.
6. Isi:
   - `GMAIL_CLIENT_ID`
   - `GMAIL_CLIENT_SECRET`
   - `GMAIL_REFRESH_TOKEN`
   - `GMAIL_USER=me` atau alamat Gmail tujuan
7. Jalankan:

```bash
node server.js
```

Lalu buka:

```text
http://localhost:3000
```

## Catatan Keamanan

- Jangan simpan password Gmail, app password, token, atau credential apa pun di frontend.
- Jika app password pernah tampil di screenshot publik atau dibagikan, revoke dan generate yang baru.
- Jangan membaca Gmail langsung dari browser.
- `.env` hanya untuk server lokal/hosting backend.
- Gunakan hanya untuk domain sendiri dan penggunaan legal.
- Jangan gunakan untuk spam, pendaftaran massal, penyamaran identitas, bypass OTP, atau automasi ke situs pihak ketiga.
