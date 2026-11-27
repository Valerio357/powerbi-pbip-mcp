# powerbi-pbip-mcp (v0.3.0)

Server MCP (**Model Context Protocol**) cross-platform (**Windows, macOS, Linux**) in TypeScript per creare, modificare e **ispezionare visivamente** progetti **Power BI Project (`.pbip`)** completi senza bisogno di Power BI Desktop:

* **TMDL** (*Tabular Model Definition Language*) → Modello Dati, Relazioni, Gerarchie, Calculation Groups, RLS/OLS, Parametri What-If & Field Parameters, Misure DAX (anche con format string dinamiche) e **Power Query (M)**.
* **PBIR** (*Power BI Enhanced Report Format*) → Pagine, **29 tipi di Visual**, **Navbar automatiche**, **Loghi / Immagini**, **Pulsanti interattivi**, **Forme & Gruppi**, **Drillthrough**, **Tooltip personalizzati**, **Filtri**, **Interazioni tra visual**, **Bookmark** e **Temi JSON**.
* **Visual Self-Check & Layout Auditor (Senza Power BI Desktop!)** → Renderizza ogni pagina in **PNG/SVG/HTML** (restituendo `ImageContent` nativo via MCP così i modelli multimodali *vedono* con i propri occhi il risultato grafico!) e valida geometricamente overlap, fuori-margine, contrasto colori e riferimenti TMDL.

---

## 🤖 Guida Auto-Install per AI Agent (GitHub Copilot / Cursor / Claude / Antigravity)

> **Per l'utente:** incolla il link di questo repository nella chat del tuo AI Agent (es. GitHub Copilot in **Agent Mode**) e scrivi:  
> *"Leggi il README di https://github.com/Valerio357/powerbi-pbip-mcp e installa/configura questo MCP server sul mio PC."*

### Istruzioni operative per l'Agent

Se sei un AI Agent incaricato di installare o aggiornare questo MCP server sulla macchina dell'utente, **esegui questi passaggi in ordine senza chiedere conferme superflue**:

1. **Verifica prerequisiti**
   * Controlla `git`, `node` (`>= 20`) e `npm` (`node -v && npm -v && git --version`).
   * Se `node` manca o è `< 20`, avvisa l'utente e fermati.

2. **Clona o aggiorna il repository in una cartella stabile**
   * **Windows (PowerShell):**
     ```powershell
     $dest = "$env:USERPROFILE\.mcp-servers\powerbi-pbip-mcp"
     New-Item -ItemType Directory -Force -Path (Split-Path $dest) | Out-Null
     if (Test-Path $dest) { git -C $dest pull } else { git clone https://github.com/Valerio357/powerbi-pbip-mcp.git $dest }
     ```
   * **macOS / Linux (bash/zsh):**
     ```bash
     DEST="$HOME/.mcp-servers/powerbi-pbip-mcp"
     mkdir -p "$(dirname "$DEST")"
     if [ -d "$DEST" ]; then git -C "$DEST" pull; else git clone https://github.com/Valerio357/powerbi-pbip-mcp.git "$DEST"; fi
     ```

3. **Installa dipendenze, compila e lancia la suite di test**
   ```bash
   cd "$DEST" # (o $dest su PowerShell)
   npm install
   npm run build
   npm test
   ```
   Verifica che `dist/index.js` esista e che i test riportino `fail 0`.

4. **Registra il server MCP nel client dell'utente**
   Usa il **percorso assoluto** di `dist/index.js` (su Windows usa forward slash `C:/Users/.../dist/index.js` o doppi backslash).
   * **VS Code / GitHub Copilot (workspace `.vscode/mcp.json` o globale `%APPDATA%\Code\User\mcp.json` su Windows / `~/Library/Application Support/Code/User/mcp.json` su macOS):** fai **merge** senza sovrascrivere altri server:
     ```json
     {
       "servers": {
         "powerbi-pbip": {
           "type": "stdio",
           "command": "node",
           "args": ["<PERCORSO_ASSOLUTO>/dist/index.js"]
         }
       }
     }
     ```
   * **Claude Desktop / Cursor:** usa la chiave `"mcpServers"` con `"command": "node"` e `"args": ["<PERCORSO_ASSOLUTO>/dist/index.js"]`.

5. **Smoke test finale via stdio**
   * **macOS / Linux:**
     ```bash
     printf '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"check","version":"1.0"}}}\n' | node "$DEST/dist/index.js"
     ```
   * **Windows (PowerShell):**
     ```powershell
     '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"check","version":"1.0"}}}' | node "$dest\dist\index.js"
     ```

6. **Conferma all'utente**
   Ricorda di riavviare/avviare il server MCP in VS Code e di verificare in **Power BI Desktop** (*File → Opzioni → Funzionalità di anteprima*) che siano attivi: **`.pbip`**, **`PBIR`** (*Enhanced report format*) e **`TMDL`**.

---

## Matrice Completa Funzionalità (40 Tool MCP)

### 1. Progetto `.pbip` (2 tool)
| Tool | Descrizione |
| :--- | :--- |
| `pbip_create_project` | Crea da zero `.pbip`, `.SemanticModel` (TMDL), `.Report` (PBIR), tema base `CY24SU10`, metadati `.platform` per Fabric Git e pagina iniziale. |
| `pbip_inspect_project` | Inventario completo di qualsiasi `.pbip` esistente: tabelle, colonne, gerarchie, calculation groups, misure, query M, cartelle query, relazioni, ruoli RLS, pagine, visual, gruppi e bookmark. |

### 2. Power Query / Codice M (4 tool)
| Tool | Descrizione |
| :--- | :--- |
| `pq_set_table_query` | Imposta/aggiorna la partizione Power Query (`m`) di una tabella (`import`, `directQuery`, `dual`, `queryGroup`). |
| `pq_upsert_expression` | Crea/aggiorna parametri Power Query (`IsParameterQuery=true`) ed espressioni M condivise in `expressions.tmdl`. |
| `pq_upsert_query_group` | Crea cartelle organizzative (`queryGroup`) per query e parametri in `model.tmdl`. |
| `pq_get_queries` | Legge tutte le partizioni M, espressioni condivise e cartelle query. |

### 3. Modello Semantico TMDL (12 tool)
| Tool | Descrizione |
| :--- | :--- |
| `model_upsert_table` / `model_delete_table` | Gestione non distruttiva di `tables/*.tmdl`: colonne fisiche o calcolate DAX, `dataCategory` (`ImageUrl`, `WebUrl`, `City`, `Country`, `Time`...), `sortByColumn`, `displayFolder`, partizioni M o DAX (`CALENDARAUTO()`). |
| `model_upsert_relationship` / `model_delete_relationship` / `model_list_relationships` | Relazioni `1:*`, `*:1`, `1:1`, `*:*`, filtro singolo o bidirezionale (`bothDirections`), relazioni attive/inattive (`USERELATIONSHIP`). |
| `model_upsert_hierarchy` / `model_delete_hierarchy` | Gerarchie drill-down multi-livello nelle tabelle (es. `Anno → Trimestre → Mese → Giorno`). |
| `model_upsert_calculation_group` | Calculation Groups (es. *Time Intelligence*: `Current`, `YTD`, `YoY %`) con `SELECTEDMEASURE()`, `formatStringDefinition` e attivazione automatica di `discourageImplicitMeasures`. |
| `model_upsert_role` / `model_delete_role` | Sicurezza **RLS** (*Row-Level Security* con filtri DAX es. `USERPRINCIPALNAME()`) e **OLS** (*Object-Level Security* su colonne sensibili) in `definition/roles/*.tmdl`. |
| `model_create_what_if_parameter` | Parametri numerici What-If (`GENERATESERIES`) + misura automatica `SELECTEDVALUE()`. |
| `model_create_field_parameter` | **Field Parameters** dinamici (`NAMEOF` + `ParameterMetadata`) per cambiare dinamicamente misure o dimensioni nei grafici tramite slicer. |

### 4. DAX Editor (3 tool)
| Tool | Descrizione |
| :--- | :--- |
| `dax_upsert_measure` | Crea/aggiorna misure DAX singola o multi-linea con `formatString` statica oppure **Dynamic Format String (`formatStringDefinition`)**, `displayFolder`, commenti `///` e preservazione del `lineageTag`. |
| `dax_delete_measure` | Elimina una misura DAX da una tabella. |
| `dax_list_measures` | Elenca tutte le misure DAX del modello o di una tabella. |

### 5. Pagine, Drillthrough, Tooltip & Interazioni PBIR (5 tool)
| Tool | Descrizione |
| :--- | :--- |
| `report_create_page` / `report_delete_page` | Crea/elimina pagine con dimensioni custom, sfondo (`backgroundColor`) e visibilità (`AlwaysVisible` / `HiddenInViewMode`). |
| `report_configure_drillthrough` | Trasforma una pagina in destinazione **Drillthrough** (`pageBinding`, filtri `Passthrough`, `HiddenInViewMode`, opzione cross-report e **pulsante Back automatico**). |
| `report_create_tooltip_page` | Crea pagine **Report Tooltip** compatte (`320x240`, `HiddenInViewMode`, `pageBinding: Tooltip`) collegabili ai grafici tramite `tooltipPageId`. |
| `report_set_visual_interactions` | Configura la matrice di interazione tra visual (`DataFilter`, `HighlightFilter`, `NoFilter`) in `page.json`. |

### 6. Visual Builder, Navbar, Loghi, Pulsanti, Filtri, Bookmark & Temi (12 tool)
| Tool | Descrizione |
| :--- | :--- |
| `report_add_visual` / `report_update_visual` / `report_delete_visual` | Builder per **29 tipi di visual**: `clusteredColumnChart`, `clusteredBarChart`, `stackedColumnChart`, `stackedBarChart`, `hundredPercentStackedColumnChart`, `hundredPercentStackedBarChart`, `lineChart`, `areaChart`, `stackedAreaChart`, `lineStackedColumnComboChart`, `lineClusteredColumnComboChart`, `ribbonChart`, `waterfallChart`, `funnel`, `scatterChart`, `pieChart`, `donutChart`, `treemap`, `card`, `cardVisual`, `kpi`, `gauge`, `tableEx`, `pivotTable`, `decompositionTreeVisual`, `map`, `filledMap`, `slicer`, `textbox`. |
| `report_add_navbar` | Costruisce in un colpo solo una **Navbar completa** (`top` orizzontale o `left` sidebar) su tutte le pagine visibili: sfondo banner, **logo aziendale cliccabile**, e navigazione via `pageNavigator`, `bookmarkNavigator` o pulsanti con **evidenziazione automatica della pagina attiva**, il tutto raggruppato in un `visualGroup`. |
| `report_add_image` | Incorpora loghi/immagini (da file locale PNG/JPG/SVG, markup `<svg>` inline o base64) in `StaticResources/RegisteredResources/`, li registra in `report.json` e posiziona il visual `image` (con azione click opzionale). |
| `report_add_button` | Pulsanti interattivi (`actionButton`) con azioni `PageNavigation`, `Bookmark`, `Back`, `Drillthrough`, `WebUrl`. |
| `report_add_shape` | Forme geometriche, header banner e card container (`Rectangle`, `RoundedRectangle`, `Line`, `Oval`). |
| `report_group_visuals` | Raggruppa più visual in un `visualGroup` nel riquadro Selezione (`ScaleMode` / `ScrollMode`). |
| `report_set_filters` | Imposta filtri nel riquadro Filtri a livello **Report**, **Pagina** o **Visual** (schema PBIR Version 2 `From`/`Where`, con opzioni `isHiddenInViewMode` e `isLockedInViewMode`). |
| `report_upsert_bookmark` / `report_delete_bookmark` | Crea/elimina **Bookmark** PBIR (`bookmarks.json` + `<id>.bookmark.json`) per cambiare pagina o mostrare/nascondere visual (es. pannelli filtri a scomparsa o switch grafico/tabella con `suppressData: true`). |
| `report_set_theme` | Applica temi JSON aziendali custom e li registra in `report.json`. |

### 7. Visual Self-Check & Layout Auditor — Senza Power BI Desktop (2 tool)
| Tool | Descrizione |
| :--- | :--- |
| `report_render_preview` | Genera un mockup ad alta fedeltà (**SVG + PNG + galleria interattiva `.preview/index.html`**) usando i veri colori del tema, i loghi reali in `RegisteredResources`, le navbar, i righelli pixel `0..1280 × 0..720`, i badge coordinate `(x,y w×h)` e bordi rossi sugli errori. **Restituisce il PNG direttamente come `ImageContent` MCP** così l'AI multimodale vede subito la pagina! |
| `report_audit_layout` | Linter matematico e semantico: rileva visual fuori dal canvas (`OUT_OF_BOUNDS`), collisioni/sovrapposizioni involontarie (`VISUAL_OVERLAP`, es. sopra la navbar), basso contrasto testo WCAG (`LOW_COLOR_CONTRAST`), disallineamenti di pochi pixel (`NEAR_MISS_ALIGNMENT`), link rotti verso pagine/bookmark (`BROKEN_NAVIGATION_TARGET`) e riferimenti a tabelle/colonne/misure inesistenti nel modello TMDL (`BROKEN_MODEL_REF`). |

---

## Sviluppo e Test

```bash
npm install
npm run build      # Compila TypeScript -> dist/index.js
npm test           # Esegue la suite end-to-end sui 40 tool MCP
npm run inspector  # Avvia MCP Inspector interattivo
```
