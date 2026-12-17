# card-profit

A small offline-first web app for tracking trading card purchases and sales.

- All records stay in the browser of the device. Nothing is sent anywhere.
- The card catalog and reference prices are a daily snapshot of public data from TCGCSV (TCGplayer market prices, USD). Thanks to https://tcgcsv.com/
- Japanese name dictionary for Pokemon species comes from PokeAPI.

The page is rebuilt once a day by GitHub Actions (`.github/workflows/update.yml`).
