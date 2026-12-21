# Felület, ellenőrzés és korábbi projektek

## Buktató -- Shape contract párhuzamos backend+frontend delegációnál

**Probléma**: két agent (backend dev + marketing/frontend) párhuzamosan dolgozott egy új feature-en (admin oldal aggregát stats endpointokkal és charttal). A backend dev az RPC válaszát `{ts: ISO, calls: number}[]` shape-ben írta meg, a frontend `{label: string, count: number}[]`-et várt. Eredmény: chart üres (minden field `undefined`), a user screenshot-tal jelezte. Külön PR kellett a mappinghez.

**Megoldás**: amikor backend + frontend párhuzamosan megy két különböző agent-nek, az orchestrator-koordinátor-delegáció-promptban EXPLICIT JSON shape contract-ot kell adni MINDKÉT félnek. Pl.:

> Backend válasz shape: `{ts: ISO-8601 string, calls: integer}[]`. Frontend EZT a shape-et fogadja, ne map-eld másra; ha a renderer más field-neveket vár, a backend-ben definiált shape-hez kell igazítani a renderert, nem fordítva.

Pattern-rul: az orchestrator-prompt utolsó bekezdésében legyen egy "**Wire contract** (mindkét agent kötelezően ezt használja):" szekció, és sorold fel a kulcs endpoint-okat + JSON shape-üket. Ez egyszer leírva 30 sec, megtakarít 1-2 fix-PR-t.

## Buktató -- Chart.js világos témán hardcoded színek

**Probléma**: a chart-config tick + grid colors hardcoded `rgba(255,255,255,0.3-0.5)` voltak -- sötét témára tervezve. De a user a világos témán nyitotta meg, és a label-ek láthatatlanok voltak.

**Megoldás**: minden Chart.js `ticks.color`, `grid.color`, `tooltip.bodyColor` érték legyen CSS-var-driven, runtime-ban `getComputedStyle(document.documentElement).getPropertyValue('--ink-2').trim()` kifejezésével. Tipikus változó-mapping: `--ink-2` → tick color, `--border` → grid color, `--accent` → primary fill/stroke. Fallback dark-themed value, de a runtime-érték nyer mindig.

Snippet:
```ts
const css = (name: string, fb: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fb;
const tickColor = css('--ink-2', 'rgba(0,0,0,0.55)');
const gridColor = css('--border', 'rgba(0,0,0,0.08)');
```

**A delegáció-promptban a frontend agentnek**: amikor chart-renderelést kérsz, EXPLICIT írd, hogy "tick + grid colors CSS-var-driven (`--ink-2`, `--border`), NEM hardcoded".

## Ellenőrzés

- Kanban dashboard: parent + sub kártyák tisztán mutatják kit mi blokkol és mit done.
- Heti riport scheduled task: péntek 17:00 a user megkapja a haladást.
- Inter-agent message log (`/api/messages?agent=<orchestrator-agent-id>`): követhető hogy melyik ágenssel mikor mit kommunikáltam, ki válaszolt mit.
- Decision log memória (cold tier): a pivot-ok időbélyegezve, hogy később "miért így van" kérdésre tudjunk válaszolni.

## Korábbi projektek

- Egy SaaS projekt MCP-as-a-Service. ~5 óra alatt: 16+ kanban kártya, 11 marketing+tech artifact, 5 architektúra-pivot. 1 nap = ember-projektben 2-3 hét.
