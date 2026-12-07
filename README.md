# Botkraft-Server

Chatbots für deine Kunden, angetrieben von Claude (Anthropic) oder OpenAI.
Ist `ANTHROPIC_API_KEY` gesetzt, nutzt der Server Claude, sonst `OPENAI_API_KEY` (Modell über `OPENAI_MODEL`).
Wissen und API-Schlüssel liegen **nur hier auf dem Server**, nie im Website-Code.

## Ordner

```
index.js             der Server
bots/                ein JSON pro Kunde (Dateiname = Bot-ID)
  botkraft.json      dein eigener Berater-Bot
  beispiel-salon.json  Vorlage für Kunden
einstellungen-beispiel.txt  Liste der Einstellungen (Umgebungsvariablen bei Render)
```

## 1. Claude-API-Schlüssel holen

1. Auf https://platform.claude.com ein Konto anlegen.
2. Guthaben aufladen bzw. Zahlungsmethode hinterlegen.
3. Unter „API Keys" einen Schlüssel erstellen (`sk-ant-…`) und sicher aufbewahren.
4. Ein Ausgabenlimit setzen, damit es keine Überraschungen gibt.

**Den Schlüssel niemals in index.html, chatbot.js, GitHub oder einen Chat kopieren.**

## 2. Auf Render veröffentlichen

1. Diesen Ordner in ein **privates** GitHub-Repository hochladen (ohne `node_modules` und ohne `.env`).
2. Bei Render: „New" → „Web Service" → das Repository wählen.
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Instanz: einen **bezahlten Plan, der dauerhaft läuft**, damit der Bot nicht einschläft.
3. Unter „Environment" die Variablen aus `einstellungen-beispiel.txt` eintragen, mindestens `ANTHROPIC_API_KEY`.
4. Nach dem Deploy die Adresse aufrufen (z. B. `https://dein-service.onrender.com/`).
   Es sollte `{"ok":true,...}` erscheinen.

Wenn du den bisherigen Service `tamim-chatbot-proxy-1` ersetzt, bleibt die Adresse gleich und du musst in
`chatbot.js` nichts ändern. Bei einer neuen Adresse: im Einbau-Code `data-api="https://neue-adresse"` ergänzen.

## 3. Neuen Kunden anlegen

1. `bots/beispiel-salon.json` kopieren, z. B. als `bots/friseur-mueller.json`.
2. Ausfüllen:
   - `name`, `botName`, `du` (true = duzen, false = siezen)
   - `allowedOrigins`: die Website(s) des Kunden, genau so wie in der Adresszeile, **ohne** Schrägstrich am Ende,
     z. B. `["https://www.friseur-mueller.de", "https://friseur-mueller.de"]`
   - `leadEmail`: wohin Terminanfragen gehen
   - `greeting`, `quickReplies`, `colors`
   - `wissen`: alles, was der Bot wissen soll (Adresse, Zeiten, Preise, Regeln). Je genauer, desto besser.
   - optional `model`: Standard ist `claude-sonnet-5-5`; günstiger ist `claude-haiku-5-5`.
3. Hochladen → Render startet neu → fertig.

## 4. Beim Kunden einbauen

Eine Zeile vor `</body>` auf der Website des Kunden:

```html
<script src="https://botkraft24.de/chatbot.js" data-bot="friseur-mueller" defer></script>
```

## 5. Terminanfragen per E-Mail

Der Bot fragt nach Leistung, Wunschzeit, Name und Telefon, fasst zusammen, fragt „Soll ich das so schicken?"
und schickt die Anfrage nach einem Ja per E-Mail an `leadEmail` (Kopie an `LEAD_BCC`).
Dafür brauchst du einen SMTP-Zugang (z. B. von deinem Mail-Anbieter oder einem Versanddienst) in den
`SMTP_…`-Variablen. Ohne SMTP landen Anfragen nur in den Render-Logs.

## Sicherheit

- Nur Websites aus `allowedOrigins` dürfen einen Bot benutzen.
- Max. 40 Nachrichten pro Besucher in 10 Minuten.
- Die Baukasten-Vorschau auf botkraft24.de nutzt das günstigere Modell und darf nur Fragen zum Betrieb beantworten.
