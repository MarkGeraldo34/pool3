# Blupool

Community-backed giving on Gno.land, built for the Gnome Tavern hackathon.

Someone posts a need and shows proof. A donor locks GNOT in the realm's escrow and chooses how many verified community members must vouch before the money moves. When the vouch count reaches that number, the funds go straight to the author. If it never does, the donor takes the money back after 7 days.

Blupool is the website. Vouch Pool is the name of the realm (the smart contract) behind it.

## Links

| | |
|---|---|
| Website | https://blupool.vercel.app |
| Realm (Onyx testnet, chain ID `onyx-1`) | `gno.land/r/g1ej2qfqhd60r0m89ra6halql9h4jyhxvd7yh2qk/vouchpool2` |
| Demo video | _add link_ |
| Source | https://github.com/MarkGeraldo34/blupool |

## How it works

1. **Post.** An author publishes a need with a title, a description and proof (a link or a document hash). One open post per author.
2. **Deposit.** A donor locks GNOT on the post and picks a vouch count, which must be above the post's current count.
3. **Vouch.** A verified voucher reads the proof and vouches. Each address can vouch once per post, and never for its own post.
4. **Release.** When the vouch count reaches the donor's number, the deposit is paid to the author in the same transaction. The donor earns one in-app point per whole GNOT.
5. **Expire.** A deposit that is not released within 7 days can be reclaimed by the donor.

### Who can vouch

Vouchers prove they have a Telegram account that is at least 4 years old. They open the Blupool Telegram Mini App, a small server function checks Telegram's signed login data, and a verifier address marks the voucher's wallet address as eligible on chain. Only a keyed hash of the Telegram ID is stored, never the ID itself. One Telegram account can be linked to one wallet address.

### Funding rules

The site shows and enforces these rules: a post takes **one deposit at a time**, and after **two deposits are released** the post closes. An expired or reclaimed deposit does not use up one of the two slots. A funded post shows a green note with a check mark for each released deposit.

Where the rules are enforced today:

| Rule | Deployed realm (v2) | Realm v3 (written, tested locally) |
|---|---|---|
| One deposit waiting at a time | Website only | On chain |
| Post closes after 2 released deposits | Website only | On chain |
| Distinct vouch thresholds | On chain | Implicit |
| 7-day expiry, 1 GNOT minimum, one open post per author | On chain | On chain |

The v3 realm passes its tests with `gno test`, and its deploy transaction was accepted by the Onyx testnet. The package did not show up afterwards (see "Known issues" below), so the live realm is still v2. Until v3 is live, someone sending transactions by hand could bypass the website's deposit rules.

## Fake and misleading proof

The chain cannot check whether a proof is true. It sees a link or a hash. So the design does not try to prove truth. It makes careless vouching harder, makes a faker's history visible, and keeps the money locked until real people have looked.

### What is built

| Protection | How it helps |
|---|---|
| **Money moves only after vouches.** | Nothing is released on a post that nobody has verified. |
| **Donors choose the bar.** | A donor who wants more certainty sets a higher vouch count. |
| **Vouchers need an aged Telegram account, one per wallet.** | Raises the cost of creating many fake vouchers. |
| **Deposits expire after 7 days and can be reclaimed.** | A post that never convinces anyone costs the donor nothing. |
| **Author history on every post.** | Shows the author's earlier needs, how many closed, and how many deposits were released to them. A first-time author is labelled as such. The page says plainly that a clean history is not proof. |
| **Proof checklist before vouching.** | A short list of checks sits above the Vouch button. A voucher must tick "I opened the proof and checked it against this post" before the button turns on. |
| **Proof reminder on deposits.** | The deposit form tells the donor to read the proof first. |
| **One deposit at a time, two in total.** | Limits how much money a single fake post can collect. |

### Written, waiting for the realm to be deployed

These are in the v3 realm and the website, and are tested in the realm's unit tests and in a browser against sample data. They are switched on with `realmV3: true` in `config.js`, once v3 is live on the testnet.

| Protection | How it works |
|---|---|
| **Report button** | Donors on a post and verified vouchers can report it, once each. The author cannot. Two reports freeze the post for good. |
| **Frozen posts** | Nothing is released, no new deposit or vouch is accepted, and donors can reclaim their deposits at once instead of waiting 7 days. When every deposit is back, the post closes. |
| **Proof fingerprint** | When posting, the author attaches the proof document. The browser computes its SHA-256 and the realm stores it. The document itself is never uploaded, and the fingerprint can never change. |
| **Check a document** | Anyone can drop the file they were shown onto the post page and see whether it matches the author's fingerprint. |
| **Proof link lock** | The author can fix the proof link only until the first vouch or deposit. After that the realm refuses changes, so the link cannot be swapped once people have relied on it. |

### Ideas not built yet

1. A challenge window of 24 to 48 hours after the vouch count is reached, during which a report can pause the release.
2. A refundable author bond that goes to donors if the post is confirmed fake.
3. Caps on how much a new author can receive, rising after a clean post.
4. A rule that links the vouch count to the deposit amount.
5. Voucher accountability, so vouchers on confirmed fake posts lose eligibility or weight.

### What this does not solve

- A convincing fake document will pass vouchers who do not look closely.
- Someone with several old Telegram accounts could still run fake vouches. The one-account-per-wallet rule stops reuse, not many accounts.
- Two people with eligible accounts could report an honest post and freeze it. There is no appeal yet.
- Reports can only stop money that has not moved. Without a challenge window, a deposit is released the moment the vouch count is reached.
- On the deployed v2 realm there are no reports and no fingerprint. The proof link is only visible, not committed.

Blupool is a testnet project. It should not hold real funds without the protections above.

## How it is built

| Part | What it is |
|---|---|
| Realm | Gno code in `realm/`: posts, deposits, vouches, expiry, points, verifier role |
| Website | Plain HTML, CSS and JavaScript, no build step, on Vercel. Fonts are hosted in `fonts/` |
| Accounts | A key is created in the browser and signs transactions there. Adena is optional |
| Reads | The site calls `/api/rpc`, a Vercel function that forwards read queries to a Gno node and falls back to a second node |
| Verification | `/api/verify` checks Telegram's signed login data and calls the realm as the verifier |

More detail: `vouchpool-site/README-site.md` (site) and `vouchpool-site/SETUP-TELEGRAM.md` (bot and environment variables).

## Status: what was tested

Tested:

- The realm's unit tests (`gno test .`) pass for v2 and v3.
- The site was exercised in a headless browser against sample data: creating and restoring an account, posting, the vouch checklist, the deposit form, author history, share links, search and filters, at phone and desktop widths.
- The Telegram login check has 11 automated tests.
- A need was posted from the website's built-in account to the Onyx testnet, and the v2 realm is deployed and readable.

Not yet confirmed end to end:

- The Telegram verifier against the live bot, including the final marking of an address as eligible.
- A full donor, voucher and release cycle on the live testnet, with real accounts.
- The 4-year age check uses an estimated Telegram ID cutoff that is set in an environment variable. It is an approximation, not an official figure.

## Known issues

- **Realm v3 did not persist on the Onyx testnet.** The v3 realm, a v4 copy of it, and a 5-line test package were all accepted with `success:true`, but none could be read back from either public RPC host. The v2 realm, deployed on 10 December, still works. The tiny test package failing too points to the chain rather than this code. The deploy will be retried when the testnet is healthier.
- The Onyx RPC nodes are sometimes slow or return 502 errors. The site retries and falls back to a second node.

## Run it yourself

```sh
cd vouchpool-site
python3 dev_server.py --mock     # sample data, no chain needed
```

Realm tests:

```sh
cd realm
export GNOROOT=~/gno
gno test .
```

Deploying the realm and the site is described in `vouchpool-site/README-site.md`.
