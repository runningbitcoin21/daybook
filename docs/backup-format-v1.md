# Backup format v1 (AES-GCM + NIP-44 wrap)

Binary container `DBB1` (single blob on Blossom (default https://blossom.primal.net, fallback blossom.data.haus; cdn.zapstore.dev lehnt octet-stream mit 415 ab)):

```
0..3   "DBB1"
4      version = 1
5      ivLen = 12
6..7   padLen (uint16 BE)
8..9   wrappedLen (uint16 BE)
10..   iv (12)
       wrappedKey (utf8, NIP-44-self of base64url(32-byte AES key))
       ciphertext (AES-256-GCM, AAD = "DBB1:<padLen>")
```

Plaintext = gzip(JSON payload), zero-padded to a 64 KiB multiple:

```json
{ "app": "daybook", "v": 5, "exportedAt": "ISO", "reason": "auto|manual",
  "appVersion": "0.11.x", "device": "...",
  "rows": [{ "kind": "events", "id": "...", "ref": "...", "updatedAt": 0, "data": {} }],
  "ls": { "daybook5:keyring:*": "...", "daybook5:keysafe:*": "...", "daybook4:lang": "en" } }
```

`ls` whitelist: `daybook4:(lang|theme|weekStart|showCompleted|onboarded|fuzz)` +
`daybook5:(npub|activePub|signerKind|remoteDevice|relays|profileName|paused|keyring*|keysafe:*|agent:*)`.

Manifest: Kind `30314`, `d=backup:<pub>`, content = NIP-44-self `{v:1, entries:[…]}`.
Entry: `{hash,url,size,createdAt,reason,version,counts}`. Retention: 7 newest distinct UTC days + 4 ISO weeks + 3 extra manual; older blobs `DELETE` (best effort).
Triggers: manual button; on load (45 s settle), every 5 min while open, on `visibilitychange` hidden; throttle 20 h + skip if max(row.updatedAt) <= last.
Restore: replace = auto safety backup → `clearAll` → rows → LS → reload; merge = per `kind:id` newer `updatedAt` wins.
