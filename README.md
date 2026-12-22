# Handla Bil – Företagsinköp

Publik svensk inskicksportal där företag kan skicka in en eller flera bilar för ett inköpsbud från Handla Bil Sverige AB.

## Starta lokalt

```bash
npm install
npm start
```

Appen körs på [http://localhost:3000](http://localhost:3000).

- `/` – publik inskicksportal, ingen inloggning
- `/bud/[token]` – kundens privata budlänk, ingen inloggning
- Ärendekod + e-post på startsidan öppnar samma budsida om den långa länken saknas
- `/admin` – intern översikt och budhantering för Johan Larsson och Jonas Elwan

## Miljövariabler

| Variabel | Beskrivning |
| --- | --- |
| `PORT` | Port, standard `3000` |
| `DATA_DIR` | Katalog för SQLite och hemligheter, standard `./data` |
| `ADMIN_PASSWORD` | Gemensamt adminlösenord om separata lösenord saknas. Om det också saknas skapas ett slumpat lösenord i `data/admin-password` |
| `ADMIN_PASSWORD_JOHAN` | Lösenord för Johan Larsson. Faller tillbaka till `ADMIN_PASSWORD` |
| `ADMIN_PASSWORD_JONAS` | Lösenord för Jonas Elwan. Faller tillbaka till `ADMIN_PASSWORD` |
| `SESSION_SECRET` | Hemlighet för adminsessioner. Skapas automatiskt om den saknas |
| `WEBHOOK_URL` | JSON-webhook efter inskick. Standard är Cursor-automationen. Tom sträng stänger av webhooken |
| `WEBHOOK_SECRET` | Om den finns skickas `Authorization: Bearer …` med webhook-anropet |

Webhooken skickar `event: "new_submission"` vid nya inskick och `event: "customer_bid_response"` när kunden accepterar, lämnar motbud eller avböjer. Nya inskick innehåller `contactPreference` (`email`, `phone` eller `both`) och den svenska etiketten `contactPreferenceLabel`. Ett misslyckat webhook-anrop stoppar aldrig kundens åtgärd.

## Adminlösenord

Lösenordet hårdkodas inte. Vid första start utan `ADMIN_PASSWORD`, `ADMIN_PASSWORD_JOHAN` och `ADMIN_PASSWORD_JONAS` skapas ett slumpat gemensamt lösenord och sparas i `data/admin-password`. Vid inloggning väljer man Johan Larsson eller Jonas Elwan.
