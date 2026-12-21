---
name: anti-slop-craft
description: Töltsd be UI, kódkomment vagy hosszabb szöveg készítésekor a sablonos AI-minták elkerüléséhez.
---

# Anti-slop minőségi szűrő

## Szöveg és válaszok

- Kerüld a gondolatjelet (`—`) és a prózai `--` kapcsolót. Használj vesszőt, kettőspontot vagy új mondatot.
- Hagyd el a bókoló nyitásokat és zárásokat ("Remek kérdés!", "Remélem, ez segít!").
- Kérj vagy írj konkrét tényeket; ha nincs adat, mondd ki röviden.
- Igazítsd a válasz hosszát a kérdéshez, laza beszélgetésben írj természetes bekezdéseket bullet-fal helyett.

## Felület és stílus

- Tartsd meg a meglévő színpalettát és tokeneket; ellenőrizd a 4,5:1 szövegkontrasztot és a 3:1 komponenshatárt világos és sötét módban is.
- Használj valódi `<button>` és `<a href>` elemeket, látható `:focus-visible` fókuszgyűrűt és `100dvh` magasságot mobilon.
- Kerüld a felesleges díszcsíkokat, neon ragyogást és emoji-zsúfoltságot a fejlécekben.
- Minden adatnézethez készüljön üres, betöltő és hibaállapot.

## Kódkommentek

- Írj rövid, egyszintű kommentet ott, ahol a kód nem mutatja a korlátot, az üzleti szabályt vagy a biztonsági okot.
- Töröld az elválasztó sávokat, a nyilvánvaló sor-ismétléseket és a dekoratív emojikat a kommentekből.
