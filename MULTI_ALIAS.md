# Multi-Alias Inbox Isolation

Sistem ini memperlakukan setiap alias sebagai inbox virtual sendiri.

## Aturan Wajib

- Alias aktif selalu berbentuk `kyycaan<number>@depoizon.my.id`.
- Backend hanya boleh mengembalikan pesan jika alias aktual pesan sama persis dengan alias aktif.
- Alias aktual dideteksi dari identifier penerima, misalnya `To`, `Delivered-To`, `Envelope-To`, `X-Original-To`, `X-Forwarded-For`, atau alias yang tersimpan di mapping internal.
- Jika raw email tidak memiliki identifier alias, email itu tidak bisa diklasifikasikan otomatis secara aman.
- Pencarian harus memanggil backend dengan alias aktif dan hasilnya tetap difilter alias tersebut.
- Notifikasi juga harus memakai query alias aktif yang sama.

## Endpoint

```text
GET /api/aliases
GET /api/inbox?alias=kyycaan1
GET /api/search?alias=kyycaan1&q=canva
GET /api/message/:id?alias=kyycaan1
```

## Logika Backend

```js
const requestedAlias = validateAlias(req.query.alias);
const rawMessages = await loadCandidateMessages();

const inbox = rawMessages
  .map(parseMessage)
  .filter((message) => message.detectedAlias === requestedAlias);
```

Kuncinya adalah `detectedAlias === requestedAlias`. Jangan memakai fallback dari input user untuk menetapkan alias pesan, karena itu bisa mencampur inbox.

## Catatan Email Forwarding

Untuk deteksi otomatis, email harus dikirim ke alamat alias domain, contohnya:

```text
kyycaan2@depoizon.my.id
```

Jika email dikirim langsung ke Gmail tujuan seperti `proyek.suntik@gmail.com`, raw email biasanya tidak berisi alias `kyycaan2@depoizon.my.id`, sehingga backend tidak punya bukti otomatis untuk memasukkannya ke inbox alias tersebut.
