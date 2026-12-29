/**
 * The developer guide (Markdown) and the per-operation code samples of the
 * public API document (openapi/document.js). Redoc renders the guide before
 * the reference on cellarion.app/developers, and routes/og/site.js renders the
 * same text for crawlers, so the page, the raw document and the crawler copy
 * cannot disagree.
 *
 * Everything takes the server's own base URL: a self-hosted server's
 * document shows its own address in every example.
 *
 * Add-ons are in the guide only while that feature is open (addOnTexts): a
 * chapter, a row in the first table, two of the terms and, in early access, a
 * sentence under Experimental operations.
 */

const fs = require('fs');
const path = require('path');
const { ADDON_LIMITS } = require('../config/addOnRights');
const { DEPRECATED_SINCE, SUNSET } = require('../config/apiDeprecations');
const { BULK_ADD_MAX } = require('../services/apiNewWines');

// The add-on the guide shows is the file itself, which
// openapi/example-add-on.mongo.test.js runs against the real app.
const EXAMPLE_ADD_ON = fs.readFileSync(path.join(__dirname, 'example-add-on.mjs'), 'utf8').trim();
const EXAMPLE_SERVER = 'https://cellarion.app';

const H = (base) => `-H "Authorization: Bearer $CELLARION_TOKEN" "${base}`;
const A = (base) => `-H "Authorization: Bearer $ACCESS_TOKEN" "${base}`;
const longDate = (d) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** The chapter for whoever builds an add-on. `early`: the feature is in early access. */
const addOnChapter = (base, early) => `
## Build an add-on

An add-on is an app or a service of your own that other members connect to their Cellarion account. For example, a phone app that reads a label in a shop, and shows whether the member has the wine, whether it is on their wishlist, and how close it is to the wines they choose. With the member's yes to each of these, an add-on can ask about one wine or a whole list, add to the wishlist or to a cellar, tell Cellarion about a wine it does not know, read the wishlist, the taste and the cellars, mark a bottle as drunk, and change and move bottles. It can never delete a bottle, a rack or a cellar, and it never gets an email address.

### Register it

${early ? 'Add-ons are in early access: to register one, turn on *Settings → Early access* first. The members who connect it do not need to.\n\n' : ''}In the app, open *Add-ons → Build your own*. On a server of your own, open add-ons first: in *SuperAdmin → Feature flags*, set *Add-ons* to ${early ? 'early access or to ' : ''}everyone. With *Only me*, no add-on of yours can connect. Three answers in the form decide what you write:

- **Where it runs.** An add-on on a server gets a client id and a secret. A phone or desktop app gets only a client id. You cannot change this later. A web page without a server cannot connect: the browser stops its calls to Cellarion.
- **Return addresses:** where a member comes back after connecting. The address in your request must be the same as a registered one, character by character. Use \`https://\`, or an address such as \`http://localhost:8080/callback\` while you try it on your own computer. A phone app uses an \`https://\` address that it has claimed (an Android App Link, an iOS Universal Link), because \`myapp://\` is refused.
- **What it may do.** Each right opens these calls. Every add-on has \`identity\`. The form shows the name of each right as your code writes it. A member allows all of them or connects nothing, so your code can count on them. Mark a right as optional when your add-on works without it: only such a right can be left out.

The form also asks for a website and a privacy policy, both on \`https://\`, for a first try on your own computer too. Any page of yours will do until others use the add-on, and you can change both later.

| Right | Opens |
|---|---|
| \`identity\` | \`GET /api/add-ons/me\`: who the member is, and which rights you have now |
| \`wine_match\` | \`POST /api/wines/check\`: how many bottles of a wine they have, how it is rated, whether it is on their wishlist, and how close it is to their wines. \`POST /api/wines/check-list\`: the same for a whole list |
| \`wine_similar\` | The same two calls, with up to three wines the member has at home that are most like the asked one. Only together with \`wine_match\` |
| \`wishlist_add\` | \`POST /api/wishlist\` |
| \`bottles_add\` | \`GET /api/add-ons/cellars\`, then \`POST /api/bottles\` |
| \`wine_tell\` | \`POST /api/wines/tell\`: a wine Cellarion does not know goes to its curators |
| \`taste_read\` | \`GET /api/add-ons/taste\`: which types, countries, regions, grapes and producers they have most. It counts wines and names none |
| \`wishlist_read\` | \`GET /api/add-ons/wishlist\` |
| \`cellar_read\` | \`GET /api/add-ons/inventory\`: their cellars, racks and bottles, also what they have drunk |
| \`cellar_details\` | The same call, with prices, when and where a bottle was bought, ratings, notes and the member's own data fields. Only together with \`cellar_read\` |
| \`bottles_drink\` | \`POST /api/add-ons/bottles/{bottleId}/drink\`: mark a bottle as drunk |
| \`bottles_change\` | \`PATCH /api/add-ons/bottles/{bottleId}\`: change its price, notes, rating and so on. \`PUT /api/add-ons/bottles/{bottleId}/place\`: move it to another place, rack or cellar |

A right you did not tick in the form is left out when a member connects, and so is one that is spelled wrong. Neither gives an error, so compare \`scope\` in the answer with what you asked for.

Ask for the least that does the job. A member reads every one of these lines before they connect. To say whether they have a wine you need no \`cellar_read\`: a wine check tells it.

### Connect a member

These steps are OAuth 2 with an authorization code and PKCE, so an OAuth library can do them for you.

1. Make two random texts, \`state\` and \`code_verifier\` (43 to 128 letters and digits). Keep them with this member's browser session.
2. Send the browser to this address. A phone app opens it in a browser tab (a Custom Tab on Android), never in a web view of its own.

   \`\`\`
   ${base}/api/mcp/oauth/authorize
     ?response_type=code&client_id=addon_…
     &redirect_uri=https%3A%2F%2Fexample.com%2Fcallback
     &scope=identity%20wine_match&state=…
     &code_challenge=…&code_challenge_method=S256
   \`\`\`

   \`code_challenge\` is the SHA-256 of \`code_verifier\` in base64url, without \`=\`. Keep \`state\` short.
3. The member comes back to your return address with \`state\`, and with \`code\` or \`error\` (\`access_denied\` after *Cancel*). Stop if \`state\` is not the one you kept. Beside the code stands \`iss\`, the address of the server that answers: if your members can name a server of their own, check that it is the one you asked.
4. Trade the code for two keys. It works once, within five minutes.

   \`\`\`bash
   curl -u "$CLIENT_ID:$CLIENT_SECRET" \\
     -d grant_type=authorization_code \\
     -d "code=…" -d "code_verifier=…" \\
     "${base}/api/mcp/oauth/token"
   \`\`\`

   Without a secret, send \`-d "client_id=addon_…"\` in place of \`-u\`.

The answer has \`access_token\`, \`refresh_token\`, \`expires_in\` (3600 seconds) and \`scope\`. Send the access token with every call: \`Authorization: Bearer cel_…\`.

**A member can leave out what you marked as optional:** \`scope\` says what you got. Whoever connected before you asked for more, or before you made a right required, keeps what they allowed then. A call without its right answers \`403\` with \`code: addon_right_missing\`. To ask again, send the member to the same page with **all** the rights you need, because the new keys get only what that request names and the member allows. The page offers only the rights you have ticked in *Add-ons → Build your own*, and leaves any other out without an error.

### Keep the connection

- **A call answers \`401\`:** refresh once, and send the call again. To refresh, post \`grant_type=refresh_token\` and the \`refresh_token\` to the same address as the code, with the same id and secret. You get two new keys and the old ones stop, so save the new ones before you use them.
- **Refresh one at a time.** Of two refreshes at the same moment, one can answer \`invalid_grant\` although the connection lives on: use the keys the other one got.
- **No answer to a refresh?** Send the same refresh token again, also days later. It works until one of the keys you were sent has been used. After that, a used refresh token ends the connection.
- **\`401\` with a new key too?** Stop, and try again the next day. The member may have asked to delete their account, and has a week to change their mind.
- **Cellarion does not tell you when a member removes your add-on** (in *Settings → AI & connections → Connected add-ons*). You see it at the next refresh, so refresh now and then for as long as you keep data about a member.
- **To disconnect,** post the refresh token as \`token\` to \`/api/mcp/oauth/revoke\`, with the same id and secret.

| You get | It means | What to do |
|---|---|---|
| \`400 invalid_grant\` on a refresh | These keys have ended. The member removed the add-on or changed their password, for example | Forget the keys. If you have no others for this member, delete what you hold about them |
| \`401 invalid_client\` | The client id or the secret is wrong, or add-ons are closed on this server. It is not about one member | Delete nothing. Check it in *Add-ons → Build your own* |
| A page of Cellarion that says the link is not complete | The client id or the return address is not known, or \`state\` is too long | Compare them with *Add-ons → Build your own* |

### Sign in with Cellarion

An app can use the connection as its login. Register it with no right but \`identity\`.

**With a sign-in library** that knows OpenID Connect, this is all it needs: the issuer \`${base}\`, your client id and secret, \`scope=openid\`, and PKCE switched on. It finds the rest at \`${base}/.well-known/openid-configuration\`. The \`id_token\` it gets says who the member is: \`sub\`, \`preferred_username\` and \`locale\`. With \`openid-client\` for Node.js:

\`\`\`js
import * as client from 'openid-client';

const cellarion = await client.discovery(new URL('${base}'), CLIENT_ID, CLIENT_SECRET);

// The button "Sign in with Cellarion". Keep the three words in this browser's session.
const words = {
  pkceCodeVerifier: client.randomPKCECodeVerifier(),
  expectedState: client.randomState(),
  expectedNonce: client.randomNonce(),
};
const page = client.buildAuthorizationUrl(cellarion, {
  redirect_uri: 'https://example.com/callback',
  scope: 'openid',
  state: words.expectedState,
  nonce: words.expectedNonce,
  code_challenge: await client.calculatePKCECodeChallenge(words.pkceCodeVerifier),
  code_challenge_method: 'S256',
});

// The member is back at your return address. This checks everything, or throws.
const tokens = await client.authorizationCodeGrant(cellarion, new URL(addressTheyCameTo), words);
const { sub, preferred_username: name } = tokens.claims();
\`\`\`

**Without one,** follow the steps above with \`scope=identity\`, and read \`GET /api/add-ons/me\`. Its \`id\` is the same as \`sub\`.

- **Keep your own settings and data under \`sub\` or \`id\`,** never under the user name. It stays the same for this member, and is another one in every other add-on.
- **The member presses *Allow* at each sign-in.** How long they stay signed in with you is yours to decide.
- **There is no email address.** Ask the member for it if you need one.
- **When your app sends the access token to a server of yours,** that server asks \`/api/add-ons/me\` itself, trusts only that answer, and looks whether its \`clientId\` is yours: a key that a member gave to another add-on is answered too.
- **A library that knows OAuth 2 only** needs three addresses: \`${base}/api/mcp/oauth/authorize\`, \`${base}/api/mcp/oauth/token\` and, as its user info address, \`${base}/api/add-ons/me\`.
- **\`prompt=none\` answers \`interaction_required\`,** because the member always presses *Allow*.
- **When a member deletes their Cellarion account,** they cannot sign in any more.

### Check a wine and add it

A check creates nothing. How you ask depends on what your app knows about the wine.

**It knows the name:** describe the wine in \`newWine\` as its label does, with the name, the producer, the country in English and the type (\`red\`, \`white\` and so on). The answer is one of three things:

- **A \`wine\`:** Cellarion's wine registry has it. Use its \`_id\` when you add it, and link to its \`url\` when there is one.
- **\`candidates\`:** several wines come close. Let the member choose, and check again with that \`_id\` as \`wineDefinition\`, or with \`newWine.confirmCreate: true\` when it is none of them.
- **Neither:** the registry does not have the wine under that name. You can add it with the same \`newWine\`.

Give the names as completely as you have them: *Cloudy Bay, Sauvignon* finds nothing, and *Cloudy Bay, Sauvignon Blanc* finds the wine. Where the name can be a short one, as on a menu, ask once more before you call a wine unknown, with the same words as \`label\` lines (\`{"label": {"lines": ["Cloudy Bay", "Sauvignon"]}}\`). That search copes with half a name. \`country\` is required in \`newWine\`, and a \`label\` needs none: when a menu does not print it, take it from the region or the heading, or ask the member.

**It reads labels:** send what the text recognition on the phone gave you, line by line and in any order, with the barcode if there is one. You do not have to find out which line is the name.

\`\`\`json
{"label": {"lines": ["GRAND VIN", "CHÂTEAU EXEMPLE", "2016", "PAUILLAC"], "barcode": "3012345678902"}}
\`\`\`

Reading the photo is your own work, because Cellarion's label scan is not open to add-ons. Send the lines as they were read, because a name is told from a sentence by its capitals. Start with the front alone. Lines of two photos of it can go together, which helps when some letters are hard to read, and a barcode from the back can go with them. Send the text of the back only when that answer names no \`wine\`, and the front with it: with the story and the importer of a back label, the answer is hardly ever sure. Again there are three answers:

- **A \`wine\`:** the label names it. Show which wine it is, and put the \`candidates\` beside it behind a "Not this wine?".
- **\`candidates\` and no \`wine\`:** the normal case for a real label. Show the first one large and the others below it, and check again with the \`_id\` the member taps as \`wineDefinition\`.
- **Neither:** nothing comes close. Show the lines, let the member tap the name and the producer, ask for the country, and send that as \`newWine\`.

Always offer "None of these", also beside a \`wine\`: when the registry does not have the bottle, something else nearly always comes close. \`read.vintage\` is a guess at the vintage, the one year on the label that does not stand beside a word such as *since* or *bottled*, so let the member confirm it. The text is used for the search and not kept, and your privacy policy should say that your app sends it to Cellarion.

\`fit.percentile: 85\` means that the wine is closer to the wines this member chooses than 85 of 100 wines are. It is not a rating and does not predict one, so do not show it as stars or points. When it is null, \`fit.missing\` says why: a wine the registry does not have needs a type (\`type_needed\`). \`owned\` and \`rated\` have a line for each vintage. Show them that way, because a rating of the 2015 says little about the 2020. All three count the cellars the member owns or may edit, so a rating can be from the person they share a cellar with.

\`wished.onWishlist\` is for "This one is on your wishlist". \`wished.vintages\` has the years they wish for, and is empty when no single year is known. Show the years when there are any. When the year of the bottle is not among them, do not call it the wrong one: another wish can be for any year, and the answer does not show that. A check tells of the wishlist for the wine you ask about. The list itself has a right of its own, \`wishlist_read\`.

\`similar\` is for "You have something like this at home", and is there only when the member allowed \`wine_similar\`. It names up to three wines in their cellars, with how many they have and how each is rated, the nearest first. An empty list means that nothing at home is much like it. Null means that it cannot be told. It speaks of the kind of wine, so do not say that it is as good.

**It has a whole wine list,** such as the one of a restaurant: ask about up to ${ADDON_LIMITS.winesPerList} wines at once with \`POST /api/wines/check-list\`. Reading the menu and finding the wines on it is your app's work. Cellarion adds what only it knows: what this member has of each wine, how it is rated, and how close it is to their wines. So describe each wine you found with \`newWine\`, its type too. A list takes no text of the menu: ask about a wine that came back empty by itself, with its words as a \`label\`.

\`\`\`json
{"wines": [{"newWine": {"name": "Grand Vin", "producer": "Château Exemple", "country": "France", "type": "red"}}, {"newWine": {"name": "Exemple Blanc", "producer": "Château Exemple", "country": "France", "type": "white"}}]}
\`\`\`

\`results\` has an answer for each wine, in the same order. Show the member what the menu says, and beside it the wine Cellarion took it for: on a menu, two wines of one house are easily mixed up.

\`POST /api/bottles\` and \`POST /api/wishlist\` work as in *Adding bottles*, with \`candidates\` and an \`Idempotency-Key\`. For an add-on, these things are different:

- A bottle can only go into a cellar the member owns or may edit. Get the list from \`GET /api/add-ons/cellars\`, and let the member choose. Show which ones are shared with them (\`userRole: editor\`): such a cellar can have the same name as their own, and a bottle in it belongs to its owner.
- \`rating\`, \`ratingScale\`, \`drinkFrom\` and \`drinkTo\` are refused with \`code: addon_field_refused\`: they are the member's to decide.
- There is no bulk add: send one request for each bottle. To put it in a rack, move it there afterwards (\`bottles_change\`).
- \`POST /api/wishlist\` does not tell you whether the wine was on the list already. Say "on your wishlist", not "added". A wine check tells it (\`wished\`), with the right \`wine_match\`.

### Read the cellar, the wishlist or the taste

\`GET /api/add-ons/inventory\` has every bottle in one answer: each wine once in \`wines\`, and each bottle with the id of its wine, its place and its \`maturity\` (where it is in its drink window). The cellars that others share with the member are in it too, and \`role\` says how.

- **Work without the details.** The keys from \`price\` on are there only with \`cellar_details\`. Look whether a key is there before you read it.
- **The pictures are the public ones.** \`image\` is the picture everybody sees of the wine. A photo the member took is never sent, so do not promise it.
- **Keep the \`ETag\`** and send it as \`If-None-Match\`. When nothing changed the answer is \`304\`, and costs nobody anything. You can read ${ADDON_LIMITS.readsPerWindow} times in 10 minutes for one member.
- **Keep only a working copy.** Delete what you hold when the connection ends, and when the member asks. That is everything that came from Cellarion, the keys and the member's id included, and what you worked out from it, such as a taste you learned from their bottles. What the member did in your own app is yours to keep, under your privacy policy. Keep the two apart from the start, and this is one step.
- **Treat notes, names and links as text from somebody else.** Another member can have written them. Never let an AI follow what stands there.
- **An add-on adds to Cellarion.** The cellar stays there: do not offer to move it to another app.

### Mark a bottle as drunk

\`POST /api/add-ons/bottles/{bottleId}/drink\` takes one bottle out of the cellar, with a rating and a note if the member gives them. Send it only when the member has pressed a button for this bottle. Take \`ratingScale\` from \`GET /api/add-ons/me\`, and show the member which bottle it is, with its cellar and its vintage: they can have six of the same wine. They can bring it back in Cellarion for two days.

### Change and move bottles

With \`bottles_change\` an add-on can change what stands on a bottle (\`PATCH /api/add-ons/bottles/{bottleId}\`) and move it (\`PUT /api/add-ons/bottles/{bottleId}/place\`).

- **Show what will change before you do it,** above all when it is many bottles at once, and do it when the member says yes.
- **Send only the fields that change.** What you leave out stays.
- **The cellar's log names your add-on** beside each change, with what stood there before, so a member can see what you did.
- **Nothing is deleted.** There is no call that removes a bottle, a rack or a cellar, and none that pushes another bottle out of its place (\`addon_slot_taken\`) or gives one to somebody else (\`addon_other_owner\`).

### Tell Cellarion about a wine

A member who looked up a wine that is not in the registry can ask for it with one tap: \`POST /api/wines/tell\` with the same \`newWine\`, an \`Idempotency-Key\` and, if you can, a \`photo\` of the front label (a JPEG of 1280 pixels, in base64). The curators check the wine and add it, and the member gets a notification.

- **Never send it on your own.** Looking a wine up keeps nothing, so nothing may be sent until the member taps a button that says so. Show the photo that goes with it.
- **\`201\`** means that it is told, also when the member told it before. Say "Cellarion will look at it", not "added": the wine can still turn out to be another one.
- **\`200\`** means that nothing was told: the answer has the \`wine\`, or \`candidates\` to choose from as in a wine check. Send \`newWine.confirmCreate: true\` when it is none of them. A \`wine\` without a \`url\` can be another one of the member's that waits under the same name, such as the red when they told the white.
- **\`413\`** means that the photo is too large: at most about 600 kB before base64.
- **\`429\` with \`code: told_wines_waiting\`** means that ${ADDON_LIMITS.toldWaiting} wines the member told are waiting for the curators, the most there can be. Say so: trying again the same day seldom helps.
- Your privacy policy should say that your app sends the photo to Cellarion.

### Limits and money

- For each member, your add-on can check ${ADDON_LIMITS.checksPerDay} wines (each wine of a list counts) and make ${ADDON_LIMITS.addsPerDay} adds a day, and ${ADDON_LIMITS.newWinesPerDay} of the adds can create a new wine. A wine that is told counts as an add. An add that answers \`candidates\` counts too, and so does the second check after a member has chosen a wine. It can mark ${ADDON_LIMITS.drinksPerDay} bottles as drunk, and make ${ADDON_LIMITS.changesPerDay} changes and moves. Past a limit you get \`429\`, and \`Retry-After\` is the time to the next day (UTC).
- The *Rate limits* above count for each member your add-on calls for, not for its address. All its members together can make ${ADDON_LIMITS.requestsPerWindow} requests in 15 minutes, or ${ADDON_LIMITS.requestsPerWindowOnDevices} for an add-on without a secret; past that a call answers \`429\` with \`code: addon_busy\` and \`Retry-After\`.
- Your add-on can have ${ADDON_LIMITS.membersUnchecked} members until Cellarion has checked it (see *Be seen by everybody*). A member counts for ${ADDON_LIMITS.memberIdleDays} days after their keys were last issued or refreshed, also when the connection has ended. So refreshing for someone who has stopped using your add-on keeps their place taken. After those days somebody else can take it, and then the next refresh answers \`invalid_grant\`.
- One member can have ${ADDON_LIMITS.keysPerConnection} connections to it, such as a phone and a tablet. One more ends the oldest.
- Cellarion can stop an add-on that breaks the rules or is not safe. Its calls then answer \`403\` with \`code: addon_stopped\`, and you read the reason in *Add-ons → Build your own*. Keep the keys: when the add-on is started again, they work again.
- An add-on may cost money. Say what it costs when you register it. Payment is between you and your members.

### Be seen by everybody

Cellarion has a page where everybody can look through the add-ons. Yours is there once we have checked it.

1. In *Add-ons → Build your own*, make its page: a logo, a text, up to four pictures, the languages it speaks, where it runs, and the address where a member gets it. You can write the sentence and the text in more languages: a member reads them in their own, and the ones you wrote first in every other.
2. Ask for the check. We connect the add-on to an account of ours and read the page, and you get the answer as a notification. We look at five things:
   - it does what its page says;
   - it asks only for what it needs;
   - we can see who runs it: the website is there, and the contact address answers;
   - its privacy policy says what happens with the data;
   - what the page says it costs is what it costs.
3. When it is checked, the page is public, members see "Works with Cellarion" on it and when they connect it, and there is no limit of members any more.

**Not ready yet?** Say on the page that your add-on is coming soon, and ask for the check. We read the page only, because there is nothing to try yet. Everybody then sees the page with the words "Coming soon", after the add-ons that are out. It has no mark, and the limit of members stays, so you can go on trying it with people who want to help. When it is out, take the words away, write where a member gets it, and ask for the check.

You can change the page at any time and ask again; everybody sees the page we said yes to until then. **A new name, operator, website, privacy policy, right or return address takes the mark away, and the page with it, until we have checked the add-on again.** Fewer rights do not. We do not read the code of an add-on, and cannot see what it does with the data afterwards. Its page says that to members. The add-ons stand in alphabetical order, and nobody can pay for a place.

### If you need more

**A right or a call you miss:** [tell us](https://github.com/jagduvi1/Cellarion/discussions) what you want to build. We are open to more of both when an add-on needs them for something that is good for members. Three things stay as they are: no add-on deletes anything, none gets an email address, and none uses Cellarion's own label scan or chat.

**What is here stays:** ${early ? 'when add-ons leave early access, the promises under *Stability and versioning* cover' : 'the promises under *Stability and versioning* cover'} these calls and their rights too. Before one is removed, or changed so that an add-on breaks, there are at least six months.

### An example

**The code on this page is free to copy.** Use it in any add-on, also in one that costs money or whose code you keep to yourself, and you need not name us (the MIT-0 licence). This is about the examples only: Cellarion itself is under the AGPL-3.0.

A whole add-on for a server, in one file. Register it with the right \`wine_match\` and the return address \`http://localhost:8080/callback\`.

\`\`\`js
${EXAMPLE_ADD_ON.replaceAll(EXAMPLE_SERVER, base)}
\`\`\`
`;

/**
 * What the guide says about add-ons, by the place it stands in. `addOns` is
 * the state of that feature's flag (config/featureFlags): while it is 'off',
 * only the terms that hold without them.
 */
function addOnTexts(base, addOns) {
  const early = addOns === 'beta';
  if (addOns === 'off') {
    return {
      row: '',
      chapter: '',
      experimental: 'No operation carries the label today.',
      money: '**Keep it free.** Don\'t charge for a product or service built on the Cellarion API, or for access to Cellarion data. Have a commercial idea? Talk to us first.',
      others: '**If other people use your service,** keep it free and open source and say clearly that it isn\'t run by Cellarion. Never ask anyone for their Cellarion password, only for a token, which you keep safe and its owner can remove. You are responsible for the data your service receives.',
    };
  }
  return {
    row: '\n| An app or a service for other members | An **add-on**: a member connects it and chooses what it may do (see *Build an add-on*) |',
    chapter: addOnChapter(base, early),
    experimental: early
      ? 'Today these are the operations under *Add-ons*, and what `POST /api/bottles` does with the key of an add-on.'
      : 'No operation carries the label today.',
    money: '**Keep it free, or make it an add-on.** Don\'t charge for something that works with personal tokens, or for access to Cellarion data. An add-on may cost money, under the add-on rules you accept when you register it. Have another commercial idea? Talk to us first.',
    others: '**If other people use your service,** make it an add-on, so that nobody has to give you a token. If you do ask for tokens, keep your service free and open source and keep the tokens safe: their owners can remove them. Say clearly that your service isn\'t run by Cellarion, and never ask anyone for their Cellarion password. You are responsible for the data your service receives.',
  };
}

/** The guide for one server. `addOns`: the state of that feature's flag, as openapi/document.js takes it. */
function guideMarkdown(base, { addOns = 'off' } = {}) {
  const { row, chapter, experimental, money, others } = addOnTexts(base, addOns);
  return `
The stable REST API for **your own Cellarion data**: your cellars and the ones shared with you, bottles, racks, personal fields, statistics and notifications. You reach it with a personal API token. This page describes the version of the server it is served from; the raw OpenAPI 3.1 document is at [/api/openapi.json](/api/openapi.json).

## Which interface should I use?

| You are building | Use |
|---|---|
| A dashboard, a home-automation integration, a script, an import tool | **This REST API**, starting with \`GET /api/inventory\`. It reads the cellar, adds bottles, takes them out and moves them |
| Something that should react when the cellar changes | The **event stream**, \`GET /api/events/stream\`, then refetch |
| An AI assistant (Claude, ChatGPT and others) | **MCP**: see [Connect an AI assistant](/connect-ai) |
| A temperature or humidity sensor | **Climate ingest**, \`POST /api/climate/ingest\` |
| A light controller: LED strips behind the bottles | **Cellar lights**, \`GET /api/lights/stream\` (see *Building a light client*) |${row}

The API gives you your own data. It does not expose Cellarion's AI features (label scanning, enrichment, the cellar chat); those stay in the app, and nothing in this reference spends AI credits.

## Getting started

1. **Create a token.** In the app, open *Settings → API tokens* and create one with the fewest scopes you need: \`read\` for a dashboard, plus \`consume\` if your integration takes bottles out, plus \`write\` if it adds or moves them. The token is shown once; store it like a password.
2. **Pick the base URL.** \`https://cellarion.app\`, or your own server's address if you self-host. A self-hosted server can run an older version (see *Stability and versioning*).
3. **Make a first call.**

   \`\`\`bash
   export CELLARION_TOKEN=cel_…
   curl ${H(base)}/api/auth/whoami"
   curl ${H(base)}/api/inventory"
   \`\`\`

4. **Or use a ready-made client.**
   - **Python:** [pycellarion](https://pypi.org/project/pycellarion/) (\`pip install pycellarion\`), the async client behind the Home Assistant integration.
   - **Home Assistant:** [Cellarion for Home Assistant](https://github.com/jagduvi1/ha-cellarion), installable from HACS.

   \`\`\`python
   import aiohttp
   from pycellarion import CellarionClient

   async with aiohttp.ClientSession() as session:
       client = CellarionClient(session, "${base}", token="cel_…")
       result = await client.get_inventory()
       print(len(result.data["bottles"]), "bottles")
   \`\`\`

## Authentication and scopes

Send the token in the \`Authorization\` header: \`Authorization: Bearer cel_…\`. Never put it in a URL, where it ends up in logs and browser history.

| Scope | Allows |
|---|---|
| \`read\` | Reading your cellars and the ones shared with you: bottles, racks, personal fields, statistics, notifications, and the event stream |
| \`consume\` | Taking bottles out of the cellar |
| \`climate\` | Posting sensor readings. Device tokens get it when you add a climate device in the app |
| \`lights\` | A light controller's own stream, frame and status report, nothing else. Device tokens get it when you add a light controller in the app. |
| \`write\` | Adding a bottle, and moving one to another cellar, into a rack slot or out of one. It is the broadest scope: the same token also works over MCP, where it can add, edit and delete bottles, racks and cellars, change your profile and make a download link for your account export. Give it only to something you trust |

A request outside the token's scopes answers \`403\`. An unknown or revoked token answers \`401\`.

## Errors

Every error is JSON: \`{"error": "A human-readable message"}\`, sometimes with a machine-readable \`code\`.

| Status | Meaning | What to do |
|---|---|---|
| \`400\` | The request is malformed | Fix the request |
| \`401\` | No token, or it is invalid or revoked | Ask the user for a new token; retrying will not help |
| \`403\` | The token lacks the scope, or the user lacks the role in that cellar | Ask for a token with the right scope |
| \`404\` | Not found, or not visible to this user | Check the id |
| \`409\` | The state moved on, e.g. the bottle already left the cellar; or a request with the same \`Idempotency-Key\` is still being answered | Refetch before trying again; for a key still being answered, wait \`Retry-After\` seconds and send it again |
| \`422\` | The \`Idempotency-Key\` was already used for a different request | Use a new key for each request you change |
| \`429\` | Rate limited | Wait \`Retry-After\` seconds |
| \`5xx\` | Server trouble | Retry later, with backoff |

## Rate limits

Every answer carries \`RateLimit-Limit\`, \`RateLimit-Remaining\`, \`RateLimit-Reset\` (seconds until the window resets) and \`RateLimit-Policy\` (e.g. \`200;w=900\`: 200 requests per 900 seconds). A \`429\` also carries \`Retry-After\`. Today that is about 200 reads per 15 minutes per address, 60 writes per 15 minutes, and 60 inventory reads per 10 minutes per user. These numbers can change: read the headers rather than hard-coding them.

New wines created by adding bottles have their own daily allowance per account; see *Adding bottles*.

## Adding bottles

\`POST /api/bottles\` adds one bottle to a cellar you own or edit (\`write\` scope).

- **Name the wine by its id** when you have one: the wine of a bottle you hold (\`GET /api/inventory\`), or a candidate from an earlier answer.
- **Or describe it** with \`newWine\`: the name and the country, and the producer whenever you know it, as the label says them. The description is matched against the shared wine registry first, and a wine the registry has is used as it is.
- **When a few wines come close**, the answer is \`200\` with \`candidates\` and nothing is added. Send the request again with the right one as \`wineDefinition\`, or with \`newWine.confirmCreate: true\` when none of them is yours.
- **A wine the registry does not have is created for you.** On a server that reviews contributions, such as cellarion.app, it waits for a curator's check: your bottle shows it at once, nobody else sees it until then, and the curator may complete it, correct it or merge it into a wine the registry already has. The bottle follows, so read the wine from the bottle later instead of keeping the id.
- **New wines have a daily allowance per account.** Past it, a description of a wine the registry has still adds the bottle, and one that would create a wine answers \`429\` with \`code: new_wine_limit\` until the next UTC day.
- **Send an \`Idempotency-Key\`** with every add, new for each request: 16 to 100 letters, digits, \`-\` or \`_\`, such as a UUID. If the answer is lost, send the same request with the same key: nothing is added twice. After \`candidates\`, the request completed with your choice may keep the key; any other change needs a new one.
- **Many bottles at once:** \`POST /api/bottles/bulk-add\` takes up to ${BULK_ADD_MAX} bottles for one cellar, each with the fields of a single add, and counts once against the write limit. Each bottle is added as it would be alone and gets its own result in \`results\`, with the status the single add would have answered; one that is refused never stops the others. Send the bottles that were not added again in a new call, with a new key.
- **Then place them** in a rack with \`PUT /api/racks/{rackId}/slots/{position}\`.

Adding a bottle through the API makes no AI call: the wine's description and drink window come later, from the curators' work on the registry. Moving a whole cellar from CellarTracker, Vivino or a spreadsheet? In the app, open a cellar and choose *Import bottles*.

## Caching with ETag

\`GET /api/inventory\` answers with an \`ETag\`. Send it back as \`If-None-Match\`; when nothing changed you get \`304 Not Modified\` with no body, at almost no cost on either side. A good pattern is to poll the inventory every few minutes with \`If-None-Match\`, or to refetch when the event stream says something changed.

## Pagination

\`GET /api/bottles\` takes \`limit\` (1 to 200, default 30) and \`offset\` (default 0). The answer gives \`total\`, \`count\`, \`limit\` and \`skip\` (the offset of this page); page until \`skip + count\` reaches \`total\`. For the whole cellar at once, use \`GET /api/inventory\` instead.

## Live updates

\`GET /api/events/stream\` is a Server-Sent Events stream. It sends \`stats_changed\`, \`racks_changed\`, \`notification\` or \`climate\` when your data changes: it says *that* something changed, not what, so refetch what you show. A \`: hb\` comment arrives every 25 seconds; reconnect with backoff after 90 seconds of silence. Authenticate with the \`Authorization\` header (a browser \`EventSource\` cannot send headers; use a client that can).

## Building a light client

Cellar lights puts LED strips behind the bottles. A light controller, a small board on the home network or anything else that speaks the protocol, holds one connection to Cellarion and shows what it is told: Cellarion decides what is lit.

1. **Get a token.** Add a controller in the app (*Settings → Light controllers*) and copy the token shown once. It carries only the \`lights\` scope and finds its controller by itself.
2. **Start dark**, then open \`GET /api/lights/stream\` and keep it open. After \`hello\` comes the current \`frame\`, then a new \`frame\` whenever it changes.
3. **Show every frame.** Paint the layers in order (a later one wins where two overlap), each range \`[output, first LED, how many]\` in the layer's colour, effect and level. Ignore LEDs you do not have.
4. **Keep the time yourself.** \`ttl\` counts seconds from when the frame arrives. When it runs out, go dark, with or without a connection.
5. **Reconnect patiently.** Treat 90 seconds without a byte as a lost connection; wait 1 second, then longer, up to 60 seconds between tries. A new connection with the same token ends the old one.
6. **Report what you are** with \`POST /api/lights/status\` when you start, when your settings change and a few times a day.

A client that cannot hold a stream reads \`GET /api/lights/frame\` instead. The whole protocol, with its limits, is in [docs/cellar-lights.md](https://github.com/jagduvi1/Cellarion/blob/main/docs/cellar-lights.md).
${chapter}
## Revoking a token

When a user removes your integration, revoke its token with the token itself: \`DELETE /api/tokens/self\`. Users can also revoke any token under *Settings → API tokens*. A device token (a climate device's or a light controller's) ends when its device is removed in the app.

## Stability and versioning

What is in this reference is **stable**:

- A documented endpoint, parameter or field keeps its name, type and meaning.
- New endpoints, optional parameters, fields and enum values can appear at any time. Ignore what you don't know.
- A removal or breaking change is announced in the [release notes](https://github.com/jagduvi1/Cellarion/releases) and on this page, its answers carry \`Deprecation\` and \`Sunset\` headers, and it takes effect **no sooner than six months later**.
- \`GET /api/inventory\` carries a \`schema\` number that changes only with a breaking change.
- Anything a token can reach that is **not** in this reference is internal and may change without notice. Please don't build on it. If you need something that isn't here, [open an issue](https://github.com/jagduvi1/Cellarion/issues).

### Experimental operations

An operation whose description starts with **Experimental** is the one exception to these promises. It belongs to a feature still in early access and may change, or go away, without the six months' notice while the feature is there. When the feature leaves early access the label goes, and from then on the promises above apply to it. ${experimental}

**Self-hosted servers** update on their owner's schedule, so they can be older than cellarion.app. Read a server's version from \`GET /api/health\`, or treat a \`404\` or \`403\` on a documented endpoint as "not supported on this server" and carry on without it.

### Being removed

Until now a \`read\` token could also reach other \`GET\` routes under \`/api/cellars\`, \`/api/bottles\`, \`/api/stats\` and \`/api/notifications\` that are not in this reference, such as \`/api/cellars/{id}\` or \`/api/stats/value-history\`. They are deprecated from ${longDate(DEPRECATED_SINCE)}: their answers carry \`Deprecation\`, \`Sunset\` and \`Link\` headers, and **from ${longDate(SUNSET)} they answer tokens with \`403\`**. \`GET /api/inventory\` covers most of what they were used for; if something you need is missing, [open an issue](https://github.com/jagduvi1/Cellarion/issues) before then. The owner of a token that still calls them is notified, reminded as the date nears, and sees which routes on the token under *Settings → API tokens*.

## Security

- Keep tokens secret: store them like passwords, never commit them, never put them in a URL.
- Ask for the fewest scopes you need.
- Revoke tokens you no longer use under *Settings → API tokens*, and revoke your integration's token when it is removed.
- Call \`https://\` addresses only, so the token never crosses the network in the clear.
- Image paths in answers point at the same server; fetch only paths of the documented shape.

## Terms of use

Build whatever helps you and others enjoy a cellar. A few ground rules keep it fair:

- **Personal and open-source use is welcome.** Use the API for yourself, or share what you build for free as open source, like the Home Assistant integration.
- ${money}
- ${others}
- **Play nice.** Stay within the rate limits, don't copy the shared wine registry in bulk (see the [Registry Data Terms](/terms)), and don't present your project as an official Cellarion product.

We may revoke a token or block access that breaks these terms or puts users or the service at risk. These terms cover cellarion.app: the owner of a self-hosted server sets their own, and the Cellarion software stays open source under the AGPL-3.0.
`.trim();
}

const PY_CLIENT = (base, body) => `import aiohttp
from pycellarion import CellarionClient

async with aiohttp.ClientSession() as session:
    client = CellarionClient(session, "${base}", token="cel_…")
${body.split('\n').map((l) => `    ${l}`).join('\n')}`;

// `once`: a write that is sent with a new Idempotency-Key.
const PY_PLAIN = (base, path, { method = 'GET', body, once } = {}) => `import json, urllib.request${once ? ', uuid' : ''}

req = urllib.request.Request(
    "${base}${path}",
    method="${method}",
    headers={"Authorization": "Bearer cel_…"${body ? ', "Content-Type": "application/json"' : ''}${once ? ', "Idempotency-Key": str(uuid.uuid4())' : ''}},${body ? `\n    data=json.dumps(${body}).encode(),` : ''}
)
with urllib.request.urlopen(req) as res:
    answer = json.load(res)`;

const curl = (source) => ({ lang: 'Shell', label: 'curl', source });
const python = (source) => ({ lang: 'Python', label: 'Python', source });

/** operationId → x-codeSamples for one server's base URL. */
function codeSamples(base) {
  const ID = '66f0a1b2c3d4e5f6a7b8c906';
  const RACK = '66f0a1b2c3d4e5f6a7b8c904';
  const CELLAR = '66f0a1b2c3d4e5f6a7b8c902';
  const CELLAR_2 = '66f0a1b2c3d4e5f6a7b8c90d';
  const BOTTLE_2 = '66f0a1b2c3d4e5f6a7b8c907';
  const WINE = '66f0a1b2c3d4e5f6a7b8c905';
  return {
    getInventory: [
      curl(`curl -i ${H(base)}/api/inventory"\n\n# Later: send the ETag back; 304 means nothing changed\ncurl -i -H 'If-None-Match: W/"…"' ${H(base)}/api/inventory"`),
      python(PY_CLIENT(base, 'result = await client.get_inventory()\n# later, with the tag of the copy you hold:\nresult = await client.get_inventory(etag=result.etag)\nif result.not_modified:\n    pass  # your copy is current')),
    ],
    streamEvents: [
      curl(`curl -N -H "Accept: text/event-stream" ${H(base)}/api/events/stream"`),
      python(PY_CLIENT(base, 'async for event in client.events_stream():\n    if event != "_connected":\n        print("changed:", event)')),
    ],
    whoAmI: [
      curl(`curl ${H(base)}/api/auth/whoami"`),
      python(PY_CLIENT(base, 'account_id = await client.get_account_id()')),
    ],
    listCellars: [
      curl(`curl ${H(base)}/api/cellars"`),
      python(PY_CLIENT(base, 'cellars = (await client.get_cellars())["cellars"]')),
    ],
    listBottles: [
      curl(`curl ${H(base)}/api/bottles?maturity=peak&limit=10"`),
      python(PY_CLIENT(base, 'peak = await client.get_peak_bottles(limit=10)\nfor bottle in peak["bottles"]["items"]:\n    print(bottle["wineDefinition"]["name"], bottle.get("vintage"))')),
    ],
    getBottle: [
      curl(`curl ${H(base)}/api/bottles/${ID}"`),
      python(PY_PLAIN(base, `/api/bottles/${ID}`)),
    ],
    addBottle: [
      curl(`curl -X POST -H "Content-Type: application/json" \\\n  -H "Idempotency-Key: $(uuidgen)" \\\n  -d '{"cellar": "${CELLAR}", "vintage": "2016", "price": 395, "currency": "SEK",\n       "newWine": {"name": "Château Exemple", "producer": "Château Exemple", "country": "France", "type": "red"}}' \\\n  ${H(base)}/api/bottles"`),
      python(`import json, urllib.request, uuid

body = {
    "cellar": "${CELLAR}",
    "vintage": "2016",
    "newWine": {"name": "Château Exemple", "producer": "Château Exemple", "country": "France", "type": "red"},
}
req = urllib.request.Request(
    "${base}/api/bottles",
    method="POST",
    headers={
        "Authorization": "Bearer cel_…",
        "Content-Type": "application/json",
        "Idempotency-Key": str(uuid.uuid4()),  # keep it for a retry of this same bottle
    },
    data=json.dumps(body).encode(),
)
with urllib.request.urlopen(req) as res:
    answer = json.load(res)
if "candidates" in answer:
    pass  # nothing added: send again with the right wine's id, or newWine.confirmCreate
else:
    print(answer["bottle"]["_id"], answer["wine"]["waitsForCheck"])`),
    ],
    addBottles: [
      curl(`curl -X POST -H "Content-Type: application/json" \\\n  -H "Idempotency-Key: $(uuidgen)" \\\n  -d '{"cellar": "${CELLAR}", "bottles": [\n       {"wineDefinition": "${WINE}", "vintage": "2016"},\n       {"vintage": "2018", "newWine": {"name": "Château Exemple", "producer": "Château Exemple", "country": "France"}}]}' \\\n  ${H(base)}/api/bottles/bulk-add"`),
      python(`import json, urllib.request, uuid

bottles = [
    {"wineDefinition": "${WINE}", "vintage": "2016"},
    {"vintage": "2018", "newWine": {"name": "Château Exemple", "producer": "Château Exemple", "country": "France"}},
]  # up to ${BULK_ADD_MAX} in one call
req = urllib.request.Request(
    "${base}/api/bottles/bulk-add",
    method="POST",
    headers={
        "Authorization": "Bearer cel_…",
        "Content-Type": "application/json",
        "Idempotency-Key": str(uuid.uuid4()),  # keep it for a retry of this same call
    },
    data=json.dumps({"cellar": "${CELLAR}", "bottles": bottles}).encode(),
)
with urllib.request.urlopen(req) as res:
    answer = json.load(res)
for result in answer["results"]:
    if result["status"] == 201:
        print(result["index"], result["bottle"]["_id"])
    else:
        print(result["index"], "not added:", result["status"], result.get("error") or "candidates")`),
    ],
    consumeBottle: [
      curl(`curl -X POST -H "Content-Type: application/json" \\\n  -d '{"reason": "drank", "rating": 4, "consumedRatingScale": "5", "ifActive": true}' \\\n  ${H(base)}/api/bottles/${ID}/consume"`),
      python(PY_CLIENT(base, `await client.consume_bottle("${ID}", reason="drank", rating=4)`)),
    ],
    moveBottle: [
      curl(`curl -X POST -H "Content-Type: application/json" \\\n  -d '{"toCellarId": "${CELLAR_2}"}' \\\n  ${H(base)}/api/bottles/${ID}/move"`),
      python(PY_PLAIN(base, `/api/bottles/${ID}/move`, { method: 'POST', body: `{"toCellarId": "${CELLAR_2}"}` })),
    ],
    listRacks: [
      curl(`curl ${H(base)}/api/racks?cellar=66f0a1b2c3d4e5f6a7b8c902&summary=1"`),
      python(PY_PLAIN(base, '/api/racks?cellar=66f0a1b2c3d4e5f6a7b8c902&summary=1')),
    ],
    placeBottle: [
      curl(`curl -X PUT -H "Content-Type: application/json" \\\n  -d '{"bottleId": "${BOTTLE_2}", "expectOccupant": null}' \\\n  ${H(base)}/api/racks/${RACK}/slots/2"`),
      python(PY_PLAIN(base, `/api/racks/${RACK}/slots/2`, { method: 'PUT', body: `{"bottleId": "${BOTTLE_2}", "expectOccupant": None}` })),
    ],
    unplaceBottle: [
      curl(`curl -X DELETE ${H(base)}/api/racks/${RACK}/slots/5?expect=${ID}"`),
      python(PY_PLAIN(base, `/api/racks/${RACK}/slots/5?expect=${ID}`, { method: 'DELETE' })),
    ],
    getStatsOverview: [
      curl(`curl ${H(base)}/api/stats/overview"`),
      python(PY_CLIENT(base, 'stats = (await client.get_stats_overview())["stats"]\nprint(stats["overview"]["totalBottles"], "bottles")')),
    ],
    listNotifications: [
      curl(`curl ${H(base)}/api/notifications"`),
      python(PY_CLIENT(base, 'notes = await client.get_notifications()\nprint(notes["unreadCount"], "unread")')),
    ],
    getUnreadCount: [
      curl(`curl ${H(base)}/api/notifications/unread-count"`),
      python(PY_PLAIN(base, '/api/notifications/unread-count')),
    ],
    ingestClimate: [
      curl(`curl -X POST -H "Content-Type: application/json" \\\n  -d '{"readings": [{"channel": "fridge", "type": "temperature", "value": 12.4}]}' \\\n  -H "Authorization: Bearer $CELLARION_DEVICE_TOKEN" "${base}/api/climate/ingest"`),
      python(PY_PLAIN(base, '/api/climate/ingest', { method: 'POST', body: '{"readings": [{"channel": "fridge", "type": "temperature", "value": 12.4}]}' })),
    ],
    streamLights: [
      curl(`curl -N -H "Accept: text/event-stream" \\\n  -H "Authorization: Bearer $CELLARION_DEVICE_TOKEN" "${base}/api/lights/stream"`),
      python(`import json, urllib.request

req = urllib.request.Request(
    "${base}/api/lights/stream",
    headers={"Authorization": "Bearer cel_…", "Accept": "text/event-stream"},
)
with urllib.request.urlopen(req, timeout=90) as res:
    event = None
    for raw in res:
        line = raw.decode("utf-8").rstrip("\\r\\n")
        if line.startswith("event:"):
            event = line[6:].strip()
        elif line.startswith("data:") and event == "frame":
            frame = json.loads(line[5:])
            print(frame["rev"], frame["ttl"], len(frame["layers"]), "layer(s)")`),
    ],
    getLightFrame: [
      curl(`curl -H "Authorization: Bearer $CELLARION_DEVICE_TOKEN" "${base}/api/lights/frame"`),
      python(PY_PLAIN(base, '/api/lights/frame')),
    ],
    reportLightStatus: [
      curl(`curl -X POST -H "Content-Type: application/json" \\\n  -d '{"protocol": 1, "firmware": "1.0.0", "outputs": [{"leds": 300, "kind": "rgb"}], "budgetMa": 500}' \\\n  -H "Authorization: Bearer $CELLARION_DEVICE_TOKEN" "${base}/api/lights/status"`),
      python(PY_PLAIN(base, '/api/lights/status', { method: 'POST', body: '{"protocol": 1, "firmware": "1.0.0", "outputs": [{"leds": 300, "kind": "rgb"}], "budgetMa": 500}' })),
    ],
    // An add-on's own calls, with the access token a member gave it.
    whoAmIAddOn: [
      curl(`curl ${A(base)}/api/add-ons/me"`),
      python(`${PY_PLAIN(base, '/api/add-ons/me')}\nprint(answer["username"], answer["rights"])`),
    ],
    listAddOnCellars: [
      curl(`curl ${A(base)}/api/add-ons/cellars"`),
      python(`${PY_PLAIN(base, '/api/add-ons/cellars')}\nfor cellar in answer["cellars"]:\n    print(cellar["_id"], cellar["name"], cellar["userRole"])`),
    ],
    getAddOnInventory: [
      curl(`curl -i ${A(base)}/api/add-ons/inventory"`),
      python(`${PY_PLAIN(base, '/api/add-ons/inventory')}\nfor bottle in answer["bottles"]:\n    wine = answer["wines"].get(bottle["wine"]) or bottle["pending"] or {}\n    print(wine.get("name"), bottle["vintage"], bottle["maturity"])`),
    ],
    drinkAddOnBottle: [
      curl(`curl -X POST -H "Content-Type: application/json" \\\n  -d '{"rating": 4, "ratingScale": "5", "note": "With friends"}' \\\n  ${A(base)}/api/add-ons/bottles/${ID}/drink"`),
      python(`${PY_PLAIN(base, `/api/add-ons/bottles/${ID}/drink`, { method: 'POST', body: '{"rating": 4, "ratingScale": "5"}' })}\nprint(answer["bottle"]["status"])`),
    ],
    changeAddOnBottle: [
      curl(`curl -X PATCH -H "Content-Type: application/json" \\\n  -d '{"price": 45, "currency": "EUR"}' \\\n  ${A(base)}/api/add-ons/bottles/${ID}"`),
      python(`${PY_PLAIN(base, `/api/add-ons/bottles/${ID}`, { method: 'PATCH', body: '{"price": 45, "currency": "EUR"}' })}\nprint(answer["changed"])`),
    ],
    placeAddOnBottle: [
      curl(`curl -X PUT -H "Content-Type: application/json" \\\n  -d '{"rack": "${WINE}", "position": 5}' \\\n  ${A(base)}/api/add-ons/bottles/${ID}/place"`),
      python(`${PY_PLAIN(base, `/api/add-ons/bottles/${ID}/place`, { method: 'PUT', body: `{"rack": "${WINE}", "position": 5}` })}\nprint(answer["location"])`),
    ],
    listAddOnWishlist: [
      curl(`curl ${A(base)}/api/add-ons/wishlist"`),
      python(`${PY_PLAIN(base, '/api/add-ons/wishlist')}\nfor wish in answer["wishes"]:\n    print(wish["wine"]["name"], wish["vintage"] or "any vintage")`),
    ],
    getAddOnTaste: [
      curl(`curl ${A(base)}/api/add-ons/taste"`),
      python(`${PY_PLAIN(base, '/api/add-ons/taste')}\nfor country in answer["countries"][:3]:\n    print(country["name"], country["percent"], "%")`),
    ],
    addToWishlist: [
      curl(`curl -X POST -H "Content-Type: application/json" \\\n  -H "Idempotency-Key: $(uuidgen)" \\\n  -d '{"wineDefinition": "${WINE}", "vintage": "2016", "notes": "Tasted in the shop"}' \\\n  ${A(base)}/api/wishlist"`),
      python(`${PY_PLAIN(base, '/api/wishlist', { method: 'POST', body: `{"wineDefinition": "${WINE}", "vintage": "2016"}`, once: true })}\nif "candidates" in answer:\n    pass  # after a newWine: nothing added, let the member choose`),
    ],
    checkWine: [
      curl(`curl -X POST -H "Content-Type: application/json" \\\n  -d '{"newWine": {"name": "Château Exemple", "producer": "Château Exemple", "country": "France", "type": "red"}}' \\\n  ${A(base)}/api/wines/check"`),
      python(`${PY_PLAIN(base, '/api/wines/check', { method: 'POST', body: '{"newWine": {"name": "Château Exemple", "producer": "Château Exemple", "country": "France", "type": "red"}}' })}\nowned, fit = answer["owned"] or {}, answer["fit"] or {}\nif answer["wine"]:\n    print("Bottles:", owned.get("bottles"))\nelif answer["candidates"]:\n    pass  # several come close: let the member choose\nelse:\n    print("Not in Cellarion yet")\nif fit.get("percentile") is not None:\n    print("Closer to your wines than", fit["percentile"], "of 100 wines")`),
    ],
    checkWines: [
      curl(`curl -X POST -H "Content-Type: application/json" \\\n  -d '{"wines": [{"newWine": {"name": "Grand Vin", "producer": "Château Exemple", "country": "France", "type": "red"}}, {"newWine": {"name": "Exemple Blanc", "producer": "Château Exemple", "country": "France", "type": "white"}}]}' \\\n  ${A(base)}/api/wines/check-list"`),
      python(`# What your app found on the menu.\nfound = [\n    {"name": "Grand Vin", "producer": "Château Exemple", "country": "France", "type": "red"},\n    {"name": "Exemple Blanc", "producer": "Château Exemple", "country": "France", "type": "white"},\n]\n${PY_PLAIN(base, '/api/wines/check-list', { method: 'POST', body: '{"wines": [{"newWine": wine} for wine in found]}' })}\nfor asked, known in zip(found, answer["results"]):\n    owned = known.get("owned") or {}  # null when the wine is not known, and an error has none\n    print(asked["name"], "- bottles at home:", owned.get("bottles", "not known"))`),
    ],
    tellAboutWine: [
      curl(`curl -X POST -H "Content-Type: application/json" \\\n  -H "Idempotency-Key: $(uuidgen)" \\\n  -d '{"newWine": {"name": "Château Exemple", "producer": "Château Exemple", "country": "France", "type": "red"}}' \\\n  ${A(base)}/api/wines/tell"`),
      python(`import base64, json, urllib.request, uuid

wine = {"name": "Château Exemple", "producer": "Château Exemple", "country": "France", "type": "red"}
with open("label.jpg", "rb") as file:  # at most 600 kB
    photo = base64.b64encode(file.read()).decode()
req = urllib.request.Request(
    "${base}/api/wines/tell",
    method="POST",
    headers={
        "Authorization": "Bearer cel_…",
        "Content-Type": "application/json",
        "Idempotency-Key": str(uuid.uuid4()),  # keep it for a retry of this same wine
    },
    data=json.dumps({"newWine": wine, "photo": photo}).encode(),
)
with urllib.request.urlopen(req) as res:
    answer = json.load(res)
if "candidates" in answer:
    pass  # nothing told: let the member choose, or send newWine.confirmCreate
elif "told" in answer:
    print("Cellarion will look at it")
else:
    print("In the registry already:", answer["wine"]["name"])`),
    ],
    revokeOwnToken: [
      curl(`curl -X DELETE ${H(base)}/api/tokens/self"`),
      python(PY_CLIENT(base, 'revoked = await client.revoke_own_token()')),
    ],
    getHealth: [
      curl(`curl "${base}/api/health"`),
      python(PY_CLIENT(base, 'health = await client.get_health()\nprint(health["version"])')),
    ],
    getThumbnail: [
      curl(`curl -o label.webp "${base}/api/uploads/thumbs/processed/3f2b8c1e-4a5d-4e6f-9a7b-1c2d3e4f5a6b.webp.webp"`),
      python(PY_CLIENT(base, 'body, content_type = await client.get_image(bottle["image"])  # a path from the inventory')),
    ],
    getOpenApiDocument: [
      curl(`curl -o cellarion-openapi.json "${base}/api/openapi.json"`),
      python(`import json, urllib.request\n\nwith urllib.request.urlopen("${base}/api/openapi.json") as res:\n    document = json.load(res)`),
    ],
  };
}

module.exports = { guideMarkdown, codeSamples };
