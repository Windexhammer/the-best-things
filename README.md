# The Best Things

Which is better? A site that shows you two things at a time and asks you to pick one. Your picks build your own ranking (kept in your browser) and feed an anonymous, shared ranking of everything.

- **Vote**: two nouns, tap the better one (← / → keys work, space skips).
- **Prune**: under each pair, vote to prune a rubbish word. You stop seeing it straight away. It's removed for everyone once it has at least 5 prune votes and at least one prune vote per 3 times it's been voted on. One prune vote per IP per word.
- **Daily**: the same 10 words for everyone each day (Sydney date; 6 common, 4 from the long tail). You rank them by binary insertion (about 20–25 picks) until the order is strict, then copy a shareable list. Everyone's daily ranking (average position, one submission per IP per day) can be browsed back through past days. Today's everyone-ranking unlocks once you finish.
- **My list**: your personal order, stored only in this browser's localStorage. Download it as a TSV.
- **Everyone**: the overall order from all votes, refreshed every few minutes.

No accounts, no cookies, no analytics.

## How it works

| Piece | What | Cost |
|---|---|---|
| `public/` | Static site (HTML/CSS/JS, no build step) | Cloudflare Pages, free |
| `functions/api/` | `POST /api/vote`, `GET /api/rankings` as Pages Functions | Workers free tier: 100k requests/day |
| `migrations/` | D1 (SQLite) schema | D1 free tier: 5M row reads, 100k row writes per day, 5 GB |

Expected running cost: **$0/month**. A vote costs about 5 row writes, so the free tier handles roughly 20,000 votes a day. If you ever outgrow it, the Workers paid plan is US$5/month. A custom domain is optional (about A$15–20/year for a `.com.au`), otherwise you get a free `*.pages.dev` address.

**Ranking.** Personal and shared rankings both use Elo (K=32 personal, K=24 shared). The database also keeps head-to-head tallies per pair (`pairs` table), so the shared order can be recomputed later with Bradley-Terry if wanted.

**Pair choice.** Words are drawn in proportion to their Australian web frequency to the power 0.8 (`FREQ_POWER` in `public/app.js`), so a word 100 times as common is about 40 times as likely to come up. About 58% of new words come from the top 1,000 and about 3% from the rarest 10,000, so obscure words still appear now and then. About half the pairs bring in something new; the rest pit things you've already rated against close rivals to sharpen your list.

**Abuse limits** (anonymous voting):
- 40 votes per minute and 3,000 per day per IP.
- One counted vote per IP per pair per day; repeats are accepted but ignored.
- Ids are checked against the noun list.
- IPs are never stored: rate-limit keys are salted SHA-256 hashes of IP + time bucket, and expire.

## The noun list

`public/nouns.json` holds 20,102 nouns, from everyday to very obscure, most common first: `{"id", "w" (word), "c" (category), "f" (frequency), "p" (plural shown on screen)}`. It's built by `scripts/build_nouns.py`, then `scripts/annotate_nouns.py` adds `f` and `p`:

1. Count words in Australian web text: the [Leipzig Corpora Collection](https://wortschatz.uni-leipzig.de/en/download/English) `eng-au_web_2020_1M` and `eng-au_web_2002_1M` corpora (1 million sentences each from `.au` websites, about 45 million words; the largest editions offered). Each is scaled to counts per million and the two are averaged. Every word seen at least once is a candidate, which is where the obscure nouns come from. Words seen mostly capitalised (names, brands, places) are dropped.
2. Keep words that [WordNet 3.0](https://wordnet.princeton.edu/) uses mainly as common nouns, judged by SemCor sense counts. Fold plurals into singulars; drop verb forms ("making"), adjective-dominant words ("current"), function words (spaCy's English stop words) and first names (NLTK names corpus). WordNet licence: Princeton WordNet licence (permissive).
3. Respell to Australian English (colour, centre, tyre, mum, jewellery, yoghurt...), merging both spellings' counts. The corpus already uses mostly Australian spellings; they're mapped to US forms only to look them up in WordNet.
4. Add `data/au_nouns.txt`: ~150 hand-picked everyday Australian nouns (ute, servo, arvo, Tim Tam, sausage sizzle, Bunnings...) and move them up the list so they appear early.
5. Remove slurs listed in `data/blocklist.txt`. Rude and grim words stay in on purpose.
6. `annotate_nouns.py` counts each noun's singular and plural uses per million words in the same corpora (`f`, which weights pair choice), and picks the plural to display (`p`: "bridges", "children"). A plural is shown only when the corpus uses it for at least 8% of the word's noun uses, so mass nouns ("information", "rice") stay singular; very rare words are pluralised only if they're things (animals, objects, people...). Plurals after "he", "she", "it", "who" and the like are treated as verbs ("she loves") and not counted. Hand overrides go in `data/plurals.txt`. `p` is display only: votes and rankings are keyed by `id`, so changing it never resets anything.

**Credit.** Word frequencies come from the Leipzig Corpora Collection, licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/): D. Goldhahn, T. Eckart & U. Quasthoff (2012), *Building Large Monolingual Dictionaries at the Leipzig Corpora Collection: From 100 to 200 Languages*, Proceedings of LREC 2012. Corpora: English, Australia, web text, 2020 and 2002 editions. Only derived word counts are used; no corpus text is redistributed.

Rebuild (appends new words; existing ids never change once votes exist):

```sh
pip install nltk spacy inflect
python3 -c "import nltk; nltk.download('wordnet'); nltk.download('names')"
# First run downloads the two Leipzig archives (~450 MB) to ~/.cache/leipzig
python3 scripts/build_nouns.py            # append-only
python3 scripts/build_nouns.py --rebuild  # renumber from scratch: only before launch!
python3 scripts/annotate_nouns.py         # then add frequencies and plurals
```

To hide a word after launch, add it to `data/blocklist.txt` and rerun; its id stays reserved.

## Deploy (about 10 minutes, free)

You need a free Cloudflare account and Node 18+.

```sh
npm install
npx wrangler login
npx wrangler d1 create the-best-things
# copy the printed database_id into wrangler.toml
npm run db:init                       # create/upgrade tables in the real database
npx wrangler pages project create the-best-things --production-branch main
npm run deploy                        # prints your https://the-best-things.pages.dev URL
```

Optional, recommended: set a secret salt for the rate-limit hashes:
`npx wrangler pages secret put RATE_SALT --project-name the-best-things` (any random string).

To redeploy on every push instead, connect the repo in the Cloudflare dashboard (Workers & Pages → the-best-things → Settings → Builds), with no build command and output directory `public`.

## Local development

```sh
npm install
npm run dev     # http://localhost:8788 with a local D1 database
```
