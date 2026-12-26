# Wine List Helper

An example add-on for Cellarion. A member connects their account, pastes a restaurant's wine list, and sees which of the wines they have, how those are rated and how close each is to the wines they choose. One press saves a wine to their wishlist.

It is a small web server on Node 20.6 or later, with no packages to install. The guide it follows is *Build an add-on* on [cellarion.app/developers](https://cellarion.app/developers#section/Build-an-add-on). Add-ons are behind a feature flag, so the guide and the form below are there only when your server has them open.

## Run it

1. In Cellarion, open *Add-ons → Build your own* and press *Register add-on*.
   - **Where it runs:** on a server.
   - **What it may do:** tick *Add wines to your wishlist* and *Ask about wines, one or a whole list*. In code these are `wishlist_add` and `wine_match`.
   - **Return addresses:** `http://localhost:8080/callback`
   - **Website and privacy policy:** both must start with `https://`, also while you only try it out.
2. Copy `.env.example` to `.env`, and put the client id and the secret in it. The secret is shown once.
3. Start it, and open <http://localhost:8080/>:

   ```bash
   node --env-file=.env app.mjs
   ```

Checks and wishes are made on your own account: there is no separate test server on cellarion.app.

### On a Cellarion of your own

Set `CELLARION` in `.env` to the address you open Cellarion at. Add-ons are off on a new server: set `SUPER_ADMIN_EMAIL` to your account, and turn on *Add-ons* under *SuperAdmin → Feature flags*. "Only me" is not enough, because only Cellarion's own app works in that state. Without an embedding provider there is no closeness to your wines (`fit.missing` is `not_available`).

## What is where

| File | What it does |
|---|---|
| `cellarion.mjs` | Signs in with PKCE, renews the keys, makes calls, disconnects. Take it into an add-on of your own |
| `list.mjs` | Makes wines of the text. Put your text recognition or AI here to read a photo of a menu |
| `app.mjs` | The pages |

## When something is missing

- **The approve page does not offer a right you ask for:** it is not ticked under *Add-ons → Build your own*, or it is spelled wrong in `RIGHTS`. Neither gives an error.
- **`403 addon_right_missing`** says that the member has not allowed the right. That is also the answer when your add-on never registered it.
- **"Cellarion does not know this wine" for one it has:** a menu often shortens a name. The description must be close to the full name on the label.

## Before other people use it

This example keeps everything in memory and speaks plain `http` on your own computer. For other people you need:

- `https`, and `Secure` on the cookie
- the keys encrypted in a database, saved in `onKeys` before they are used
- old sessions cleared out, and what you hold about a member deleted when they disconnect
- a privacy policy that says what you send to Cellarion and what you keep
