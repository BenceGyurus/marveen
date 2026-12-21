---
name: ai-fleet-project-execution
description: AI fleet project execution (orchestrator=PM, marketing agent, backend dev agent, video agent). Fast-iteration architecture pivots and inter-agent task delegation across multi-hour sessions. Use when a user assigns a multi-agent project with "take it as a team" instruction.
---

# AI Fleet Project Execution

## Indítás

Akkor használd, ha a gazda egy projektet önálló csapatmunkára ad át. A Kanban-szülőkártyára írd fel a célt, a korlátokat és az elfogadási feltételeket. Minden önálló részfeladat kapjon felelőst, státuszt és kártyát. Az üzenetben a kártya azonosítóját, a kívánt eredményt és az ellenőrzést nevezd meg.

## Koordináció

- Minden ágensnek saját szerkesztési területet adj. Akinél függőség van, annak írd le, mire várhat és mivel tud addig haladni.
- Állapotot a kártyán rögzíts. Egy státuszüzenethez elég a befejezett lépés vagy a konkrét akadály. Küldj új feladatot, ha van értelme elindítani a következő lépést.
- Architektúraváltáskor javítsd a kártyákat, állítsd meg a már érvénytelen munkát, és mentsd, ami újrahasználható. Rögzítsd a döntést és az okát.
- Külső döntés vagy hozzáférés hiányában nevezd meg, mi áll, és haladj a független feladatokkal.

## Lezárás

Az egyesített kódot a szokásos belépési ponton ellenőrizd. A gazdának az elkészült eredményt, a futtatott ellenőrzést és a fennmaradt akadályt írd meg. Az ismétlődő monitorozást az ütemezésekben kezeld.

## Referenciák

- Részletes tervezés, delegálás és technológiai váltás → [koordináció](references/coordination.md)
- Ismétlődő problémák és helyreállítás → [korábbi esetek](references/incidents.md). Keresd ki a konkrét tünetet, és csak a hozzá tartozó bejegyzést olvasd el.
- Backend és frontend átadás, Chart.js, ellenőrzés → [ellenőrzés](references/verification.md)
