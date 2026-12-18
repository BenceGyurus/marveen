# Koordináció részletesen

## Mikor használd

A user átad egy projektet "csapatként vigyétek végig önállóan" instrukcióval. Triggerek:
- "Rátok bízom, csináljátok"
- "Folyamatosan adj feladatokat az ágenseknek", 
- "Nem akarok beleszólni, csak a heti riportot kérem"

## KANBAN-FIRST workflow (KÖTELEZŐ alapértelmezés)

Minden projekt és részfeladat KÖTELEZŐEN kanban-kártyán keresztül menedzselt. Az ad-hoc inter-agent message-csak delegálás csak EMERGENCY-re (pl. broken-prod fix, time-critical pairing) -- minden más:

1. **Részfeladat → új kártya**: project mezővel, assignee mezővel (backend dev / marketing / video agent / stb.), priority + status='planned' vagy 'in_progress'.
2. **Delegálás → inter-agent message + kanban referencia**: az üzenetben hivatkozz a kártya ID-ra (`Lásd kanban kártya XXXX, status=in_progress`). Az agent a kártyán is jelezzen vissza (`kanban_comments` táblába írjon kommentet).
3. **Sub-agent kötelezettsége**: az agent CLAUDE.md-jébe építve, hogy minden feladaton STATUS-OLJON (planned → in_progress → waiting/done). NEM csak inter-agent reply.
4. **Orchestrator 3-4 órás audit**: scheduled task ami 3 óránként:
   - Tisztítja a 7+ napos done-okat (archive)
   - Beakadt taskokat (>24h in_progress mozgás nélkül) számon kéri az assignee-nél inter-agent message-szel
   - Új delegálatlan/nélküli kártyákat jelzi az orchestratornak
5. **Heti riport**: az orchestrator összegzi a board-állapotot Telegramon a usernek (minden péntek).
6. **Meta-task NEM kerül kanbanra**: ami folyamatos monitor / scheduled-task / mindenkori `/loop`-ciklus (pl. "GitHub PR monitor", "Reggeli napindító"), ne legyen kanban-kártya -- mert a kanban-audit beakadtnak fogja jelölni. Ezeket `~/.claude/scheduled-tasks/<név>/` mappában tartsuk, vagy a `~/.claude/scheduled-tasks.json`-ben. (Sub-agent feedback alapján: a pr-figyelés scheduled-task-ja kezeli, nem kanban-kártya.)

## Eljárás

### 1. Indítás (~30 perc)

1. **Kanban parent kártya**: hozz létre egy nagy hierarchia-fa parent-kártyát a projektnek. Description: scope, célok, szabályok.

2. **Sub-kártyák**: bontsd a projektet ágensonkénti sub-task listára. Konvenció: `<projekt>m###` (orchestrator marketing-koordináció / DNS / heti riport), `<projekt>s###` (backend dev), `<projekt>n###` (urgent crash-targets), stb. Minden sub-card: assignee, prioritás, leírás, sort_order.

3. **Inter-agent kickoff**: küldj részletes task-listát az ágenseknek inter-agent msg-vel. Külön a marketing agent (üzleti/marketing) és a backend dev agent (technikai/fejlesztés). Brief mindkét oldalt, és figyelmezesd hogy NEM auto-pull (csak akkor dolgozik amikor pingelsz).

4. **Heti riport scheduled task**: hozz létre `~/.claude/scheduled-tasks/<projekt>-weekly-report.md` cron-os jelentés-küldővel. Péntek 17:00, kanban státusz + ágens-haladás.

5. **HOT memória**: mentsd el a projekt jelen állapotát (parent + sub kártya ID-k, scope, deadlines).

### 2. Folyamatos koordináció

- **Inter-agent msg = task delegálás**, **kanban = state tracking**. Egyik nélkül se megy.
- **Minden ágens-jelentésre**: 1) Kanban kártya frissítés (status, comment), 2) Inter-agent nyugta + következő task, 3) Telegram update a usernek CSAK ha döntés kell tőle vagy fontos milestone.
- **Párhuzamos taskok**: ha egy ágensnek nincs blokkolt taskja, NE várj, adj neki proaktív "ha unatkozol" feladatot (versenytárs analízis, README docs, stb.).
- **Brief revíziók**: minden review-d konkrét legyen (1, 2, 3 pontos lista a változtatandóakra). Ne általános észrevétel ("nem tetszik"), hanem konkrét string cseréket adj.

### 3. Stack pivot kezelés

A user gyakran pivot-ol architektúrát egy közbejövő ötlet alapján. Pivot-okra reagálva:

1. **Kanban update**: parent + érintett sub kártyák kommentbe pivot-info (mire váltottunk és miért).
2. **Inter-agent msg**: a változott scope-pal lerendelni az ágenseket. Pivot UTÁN csinált munkát NEM eldobni, hanem portolni / újrahasznosítani amennyit lehet (a kód 90%-a általában megmarad).
3. **Decision log memória** (cold tier): rögzítsd a pivot-okat időbélyegekkel.
4. **Időbecslés**: ne ember-órákban becslés (a user explicit korrigált). AI tempó ~5-10x gyorsabb mint humán fejlesztő. 8 órás meló = 1 óra AI-flotta-tempó.

### 4. Deploy-blokker kezelés

A flotta nem tud Cloudflare/Netlify/Stripe-fiókot regisztrálni, mert:
- computer-use Chrome tier=read (kattintás blokkolva)
- Nincs claude-in-chrome MCP általában
- Account-creation API-n keresztül nem support-olt

Ezért a deploy-blokkerek mindig a userre várnak. Mitigation:
- **Bundle a kéréseket egy Telegram-msg-be** (CF token + Account ID + Netlify connect + DNS CNAME = egy üzenet, a user 5-10 perc alatt csinálja).
- **Stack-egyszerűsítést mérlegelj**: ha az architektúra Supabase-only-vá redukálható (Edge Functions = Worker proxy egyenérték MVP-hez), drop-old a Cloudflare-t teljesen. Egy vendor = egy deploy-blokker.
