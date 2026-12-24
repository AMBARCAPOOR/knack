# Knack

**A museum of things people know by doing.** How a baker tells the dough is ready. What a mechanic hears just before a part fails.

You open a link, see one question, tap once and talk. No app, no sign-up, no email. Your voice turns a block of wood like a lathe, so every piece on the shelf is shaped by the person who spoke.

**[ambarcapoor.github.io/knack](https://ambarcapoor.github.io/knack/)**

<img src="share/knack-qr.svg" alt="QR code that opens Knack" width="180">

![Knack](docs/card.png)

## Using it

| Page | What it's for |
| --- | --- |
| `/` | One question and a record button. This is the link to share. |
| `/ask.html` | Pick a question, add your name, then text the link or print a sign with a QR code. |
| `/museum.html` | The shelf. Pick up a piece and listen. |
| `/desk.html` | Where doubtful pieces wait for you. Needs your curator key. |

Links can carry a question and a name: `/#ready/Maya` opens with "Maya wants to know: How do you know when it's ready?"

**Publishing.** Pieces publish themselves. A computer writes out the words, gives the piece a title in the speaker's language, checks it, and puts it on the shelf, usually within a minute. It holds a piece back if it seems to contain threats, hate, sexual content, private details, adverts or nothing at all.

**Fixing.** Computers mishear, and sometimes make up an ending when someone stops mid-sentence. So the thank-you page shows people what was written down, with a "Fix this" button for the title and words. A fix goes through the same check. If it doesn't pass, the old version stays up and the page says why. The button is only on that page, so later changes are made at the desk.

The check is good but not perfect, and it reads words, not sounds. So there are two backstops:

- **Anyone can report a piece.** After several reports it comes down until you've looked at it.
- **The desk.** Open `/desk.html` with your key to see what was held and why, fix a title, or take anything down. Once you put a piece up yourself, reports no longer hide it, unless its sender changes it afterwards.

If you'd rather approve everything yourself, set `AUTO_PUBLISH` to `"no"` in `wrangler.jsonc` and run `npx wrangler deploy`. Then change the sentence beginning "Anyone will be able to" in `docs/js/answer.js`, so people are told the truth about what happens next.

**Removing.** Everyone who adds a piece gets a private link that erases it. If someone loses theirs, find the piece on the desk and delete it for them.

## What's kept

- The recording or written answer, its shape, the question, and a first name, trade and place if they were given.
- No accounts, cookies, analytics or visitor tracking. The sender's internet address is used for a moment to slow down floods and isn't stored with the piece.
- Audio goes to Cloudflare, which stores it. Its AI models write out the words, suggest the title and check the piece. The site's host (GitHub Pages) and Cloudflare keep their own standard server logs.

## Set up your own

The pages live on GitHub Pages. Recordings need somewhere to go, so a small Cloudflare Worker stores them. Both have free plans that suit a small museum. You need [Node.js](https://nodejs.org) 22.19 or newer and a [Cloudflare account](https://dash.cloudflare.com/sign-up).

1. **Get the code.** Fork this repository, clone it, then run:

   ```sh
   npm install
   ```

2. **Say where your site lives.** In `wrangler.jsonc`, set `SITE_ORIGINS` to your address with no path, such as `https://you.github.io`. Only pages on that address can add recordings.

3. **Put the storage online.** The first deploy creates the database and audio store, and prints an address ending in `workers.dev`:

   ```sh
   npx wrangler login
   npx wrangler deploy
   ```

4. **Choose your curator key.** Make it long and random. Paste it when asked:

   ```sh
   npx wrangler secret put CURATOR_KEY
   ```

5. **Connect the two.** In `docs/js/config.js`, set `LIVE_API` to the `workers.dev` address, with no slash at the end.

6. **Make your QR code and preview card** (needs Google Chrome):

   ```sh
   npm run share-kit -- https://you.github.io/knack/
   ```

7. **Publish.** Commit and push. On GitHub, open **Settings → Pages**, choose **Deploy from a branch**, then `main` and `/docs`.

Until step 5 is done, the site says "Opening soon" and doesn't record anyone.

## Changing it

- **Questions:** `docs/js/questions.js`. Reword freely, but keep an `id` once its link has been shared.
- **Colours and type:** the top of `docs/style.css`.
- **What gets held back, and how titles are written:** `worker/check.mjs`. After a change, `npm run try-check` tries it on sample answers with the real AI and publishes nothing. Then run `npx wrangler deploy`.
- **Longest recording:** `MAX_SECONDS` in `docs/js/config.js`.

Run the whole museum on your own computer, with a stand-in for transcription:

```sh
npm run dev            # http://localhost:8080, and the desk key is printed
npm test               # the storage rules
npm run test:browser   # records, fixes, plays and removes a piece in real Chrome
```

## Credits

Code is under the [MIT License](LICENSE). Type is [Bricolage Grotesque](https://github.com/ateliertriay/bricolage) and [Atkinson Hyperlegible Next](https://www.brailleinstitute.org/freefont/), both under the SIL Open Font License. QR codes are drawn by [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) (MIT). The recordings belong to the people who made them.
