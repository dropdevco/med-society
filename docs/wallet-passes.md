# Adding a reservation to a phone wallet

Researched 29 November 2026 from the platforms' own developer pages. Nothing here is built yet. Today the ticket offers **Add to calendar** (an `.ics` file) and **Print or save PDF**, which need no sign-up.

## What each wallet needs

| | Apple Wallet | Google Wallet | Samsung Wallet |
|---|---|---|---|
| Sign-up | Apple Developer Program, US$99 a year. An organization needs a legal entity (not a trade name), a D-U-N-S number, a company-domain e-mail and website; one person can enroll under their own name | A Wallet issuer account, then publishing-access review (no stated timeline). Works for listed test accounts before approval. No fee stated (not verified) | A Wallet partner business account, a certificate request and approval of each card template |
| Card type | `generic` pass. Not a boarding pass: only the airline issues those | Generic pass | Reservation card (`etickets` or `accommodations`) |
| How it is made | A signed `.pkpass` file (`pass.json`, images, manifest, signature), served as `application/vnd.apple.pkpass` | A signed link `pay.google.com/gp/v/save/<token>`, signed with a service account (under 1,800 characters) | An "Add to Samsung Wallet" link with an encrypted, signed token that expires in 30 seconds |
| Secrets on our server | Pass certificate private key and passphrase | Service account key | Partner private key |
| Updating after a change or cancellation | Our own web service, device registration and Apple push notifications | A REST call | Partner API |
| Button | Apple's official badge only | Google's official button, at least 48dp, on black | Samsung's |

Check before building:

- **Personal data in Google Wallet.** Google says the Generic pass is not for personal information, and the private variant is limited to approved uses. Ask Google support whether a traveller's name and booking number are allowed; until then keep personal data out.
- **Airline and hotel names and logos.** Google requires a reseller to be authorised by the content owner. Check what the LiteAPI terms allow.
- **Samsung.** Whether Samsung Wallet imports Apple or Google passes was not verified; assume not. Galaxy owners can normally use Google Wallet.

## Order

1. Calendar file (done).
2. Start the Google and Apple sign-ups (they take the longest and need a person with the company's details).
3. Build Google, then Apple.
4. Add updates on cancel and change.
5. Samsung only if our own visitor numbers justify it.

Do not show a wallet button before the pass behind it works.

## Sources

- Google: [developers.google.com/wallet/generic](https://developers.google.com/wallet/generic), including signed-token links, publishing access, terms and brand guidelines
- Apple: [developer.apple.com/programs/enroll](https://developer.apple.com/programs/enroll/), Wallet Passes documentation ("Building a pass", "Adding a web service to update passes"), Add to Apple Wallet guidelines
- Samsung: [developer.samsung.com/wallet](https://developer.samsung.com/wallet)
