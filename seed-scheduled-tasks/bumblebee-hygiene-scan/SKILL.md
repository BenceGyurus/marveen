---
name: bumblebee-hygiene-scan
description: Heti csomagleltár összevetése ismert ellátásilánc-fenyegetésekkel. Hétfő 09:00.
---

# Bumblebee heti ellátásilánc-ellenőrzés

A parancsfeladat a `scripts/bumblebee-hygiene-scan.py` szkriptet futtatja, modellhívás nélkül. A szkript a `~/.local/bin/bumblebee` binárist keresi. A `~/.claude/tools/bumblebee-threat-intel` katalógusait használja, ennek hiányában a repóban szállított katalógusokat.

A legutóbbi futás a `store/bumblebee-last-scan.json` fájlban látható. A `skipped` állapot hiányzó binárist jelent. Az `unverified` azt jelzi, hogy a szkennelés vagy a pozitív kontroll meghiúsult. A `complete` állapotú nulla találatot egy ténylegesen telepített csomagra futtatott szintetikus kontroll igazolja. Találat esetén a meglévő gazdai értesítési csatorna kapja meg a csomagazonosítókat.

A binárist és a saját katalógusokat a gazda frissíti. A telepítési forrás a `github.com/perplexityai/bumblebee` repó.
