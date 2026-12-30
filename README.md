# Chase by Bifflo

**Your chase cards. Ready for the hunt.**

A simple, free Pokémon TCG wishlist.

No accounts, no ads, and no subscriptions.

**[Open Chase](https://chase.bifflo.com)** | **[Website & FAQ](https://bifflo.com/chase)**

![Chase interface preview](https://bifflo.com/assets/chase001.webp)

## Features

- **A Wishlist, Not a Portfolio:** Still keeping your wantlist on paper, in notes, or in screenshots? Chase gives you a handy, visual list without the clutter of full collection trackers. Made for card shows, local TCG shops, or shopping online.
- **Organize Your Way:** Reorder cards freely by dragging, or star your top picks. Add a note to any card, and drop #tags in to create custom lists.
- **Search & Explore:** Search by Pokémon, card number, artist, or shortcuts like IR and SIR. Browse sets or flip through the Pokédex to discover new favorites.
- **Prices at a Glance:** See Cardmarket and TCGplayer reference prices side by side in the card view. Jump straight to either marketplace, or look up the card easily on PriceCharting.
- **Share Your Lists:** Send your full wishlist, starred favorites, or any tagged list with a link. Anyone can open it right in their browser (without seeing your notes or later edits).
- **Works Everywhere:** Use Chase right in your browser or add it to your home screen. Everything stays stored locally on your device, so your saved list works even offline.

**[Learn more](https://bifflo.com/chase)**

## Privacy & storage

Your saved cards, artwork, and notes stay in browser storage. The app has no accounts or server-side storage, so clearing browser data erases your list. Save a backup regularly from the app's menu and store it somewhere safe.

On `chase.bifflo.com`, Chase uses cookieless Cloudflare Web Analytics and anonymously counts basic feature interactions via [js/analytics.js](js/analytics.js). No analytics run locally or on other domains.

## Running locally

Requires **Node.js 22+** and Wrangler (`npx wrangler`), with no runtime dependencies or API keys. Card data and artwork load directly from TCGdex and PokéAPI, while [worker.mjs](worker.mjs) serves the app and proxies fallback card images when TCGdex is missing one.

Clone the repository and run:

```sh
npx wrangler dev
```

Open `http://localhost:8787`. Run `node --test tests/*.test.mjs` for unit tests.

## Project notes

Chase is a personal open-source project. I'm not accepting pull requests, so feel free to fork it for your own needs. Found a bug or have feedback? Open an issue or email [hey@bifflo.com](mailto:hey@bifflo.com).

## License

[GNU AGPL v3.0](LICENSE). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for fonts, icons, and third-party card data and imagery.

This is an independent project with no affiliation with The Pokémon Company. Pokémon trademarks and artwork belong to their respective owners.

Copyright © 2026 Bifflo.
