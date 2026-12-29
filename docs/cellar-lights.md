# Cellar lights — the device protocol

> **Stable.** Cellar lights has left early access. This protocol now carries the promise of the rest of the API: what is documented keeps its meaning, new fields and events may appear (ignore what you don't know), and a breaking change is announced at least six months ahead.

Cellar lights puts LED strips behind the bottles. A **light controller** (a small board on the home network, or any program that speaks this protocol) holds one connection to Cellarion and shows what it is told. Cellarion decides what is lit: the controller knows nothing about racks, bottles or wines. It only shows **frames**.

This note is for someone writing their own controller or client. The same routes are in the API reference at `/developers`, under *Cellar lights*.

## Words

| Word | Meaning |
|---|---|
| Controller | One device with one or more LED strips. It belongs to one person and is placed in one cellar. |
| Output | One strip, numbered from 0. |
| Frame | Everything one controller must show right now. |
| Layer | One colour, one effect and one brightness, on a list of ranges. |
| Range | `[output, first LED, how many]`. LEDs are numbered from 0 on each output. |

## The token

Add a controller in the app under *Settings → Light controllers*. Cellarion shows its token once (`cel_…`). Enter it in the controller and send it on every request:

```
Authorization: Bearer cel_…
```

The token carries only the scope `lights` and reaches exactly three requests, the ones below. It cannot read or change anything in a cellar, and it finds its controller by itself: a request never names a controller. Removing the controller in the app ends the token at once and closes its stream.

| Request | What it is for |
|---|---|
| `GET /api/lights/stream` | The live connection: frames arrive as they change |
| `GET /api/lights/frame` | The current frame as one answer, for a client that cannot hold a stream |
| `POST /api/lights/status` | The controller says what it is |

## The stream

`GET /api/lights/stream` is a long-lived `text/event-stream` (Server-Sent Events):

```
retry: 5000

event: hello
data: {"protocol":1,"controller":{"id":"66f0a1b2c3d4e5f6a7b8c90e","name":"Cellar rack"},"heartbeatS":25}

event: frame
data: {"rev":41,"ttl":0,"layers":[]}

event: frame
data: {"rev":42,"ttl":180,"layers":[{"color":"00FF40","effect":"pulse","level":100,"leds":[[0,12,3]]}]}

: hb
```

- After `hello` comes the current frame, then a new `frame` every time it changes, also when its time runs out.
- `: hb` is a comment, sent every 25 seconds (`heartbeatS`). When nothing at all has arrived for **90 seconds**, treat the connection as lost.
- **Reconnect patiently**: wait 1 second, then double the wait each time, up to 60 seconds. A Wi-Fi far from the router drops often; that is normal.
- **One stream for each controller.** A new connection with the same token ends the old one. So a half-dead connection never blocks a reconnect, and two devices must never share a token.
- **Read the stream as it comes.** Cellarion closes a stream once 64 kB wait in it that the controller has not read. Nothing is lost: every frame is the whole state, so reconnect as usual and the current frame arrives.
- Cellarion closes a stream after 24 hours, and when the token ends. Reconnect as usual.
- A server that holds as many live connections as it can answers `429` with `Retry-After: 60`. Wait that long.
- Ignore event names you do not know.

## The frame

```json
{
  "rev": 42,
  "ttl": 180,
  "layers": [
    { "color": "FF8000", "effect": "steady", "level": 25,  "leds": [[0, 57, 3], [0, 63, 3]] },
    { "color": "00FF40", "effect": "pulse",  "level": 100, "leds": [[0, 12, 3]] }
  ]
}
```

| Field | Meaning |
|---|---|
| `rev` | A counter for logs. Show every frame you get: the number starts again when the server restarts. |
| `ttl` | Seconds the frame stays on, counted **from when it arrives**. Never a clock time: a small board has no clock until it asks for one. |
| `layers` | Painted in order; a later layer wins where two overlap. An empty list is dark. |
| `color` | Red, green and blue as six hex digits. Turn it into what your strip needs (colour order, a white LED). |
| `effect` | `steady`, `pulse` (a slow breath) or `blink` (on and off). Show an effect you do not know as `steady`. |
| `level` | Brightness of the layer, 1 to 100. You may dim further (your own top brightness, your power budget), never go above it. |
| `leds` | Ranges `[output, first LED, how many]`. Ignore LEDs you do not have. |

**Limits.** A frame never has more than 8 outputs, 2,048 LEDs, 32 layers, 1,024 ranges or 16 kB of JSON, and `ttl` is at most 3,600. Size your buffers by them.

**How to show a frame**

1. Start dark. Nothing is lit until a frame arrives.
2. Show every frame as it comes, without flicker between the old and the new one.
3. When `ttl` runs out, go dark by yourself, with or without a connection. A dark frame (`"ttl": 0, "layers": []`) also arrives on the stream when the time is up, but do not wait for it.
4. Keep your power budget: add up what a frame would draw and dim it until it fits.

The exact timing of `pulse` and `blink` is not part of this first version.

**How it may grow.** Fields are only added, never renamed. Ignore fields you do not know, in the frame and in each layer.

## The frame as one answer

`GET /api/lights/frame` answers the same frame as JSON, with `ttl` as the seconds left from now. It is for a script, a home-automation rule or `curl` while testing. It is limited to 60 requests for each controller in 15 minutes: hold the stream when you can.

## The status report

`POST /api/lights/status` tells Cellarion what the controller is:

```json
{ "protocol": 1, "firmware": "1.0.0", "outputs": [{ "leds": 300, "kind": "rgb" }], "budgetMa": 500, "rssi": -61, "uptimeS": 5400 }
```

| Field | Meaning |
|---|---|
| `protocol` | The protocol version you speak: 1. |
| `firmware` | Your name and version, at most 100 characters. |
| `outputs` | Your strips, by output number: `leds` (1 to 2,048) and `kind` (`rgb`, or `rgbw` for a strip with a white LED). At most 8 strips and 2,048 LEDs together. |
| `budgetMa` | The most current you let the strips draw, in mA. |
| `rssi` | Your Wi-Fi signal in dBm. |
| `uptimeS` | Seconds since you started. Not kept. |

- Send it when you start, when your settings change, and a few times a day. It is limited to 30 reports for each controller in 15 minutes.
- Every field is optional. A field you send replaces the stored one; a field you leave out keeps its value. Fields Cellarion does not know are ignored.
- The answer is `{ "ok": true }`. A report that breaks a limit answers `400` with `code: "lights_status_invalid"` and the `problems` listed, and nothing of it is kept.
- Cellarion keeps the firmware, the strips, the budget, the signal and when it last heard from the controller, and shows them in *Settings*. The strips tell it how long each output is. The controller's record holds no address of the device. Like every use of a token, the security log notes the address its requests come from, once a day and when a limit is hit, and keeps that as long as it keeps every entry (90 days by default).

## Answers that are not 200

| Status | Means | What to do |
|---|---|---|
| `401` | No token, or the token ended (the controller was removed) | Stop and ask for a new token. Retrying does not help. |
| `403` | Not a controller's token: a token of another scope, or a signed-in session (that answer carries `code: lights_device_token_required`) | Use the controller's own token. |
| `404` | No controller belongs to this token (`code: lights_controller_not_found`, a JSON answer) | As for `401`. A `404` that is not JSON comes from a proxy in front of Cellarion, which answers that for the few seconds Cellarion restarts: retry as when there is no answer. |
| `400` | A status report that breaks a limit (`code: lights_status_invalid`) | Fix the report. |
| `429` | Too many requests, or the server is full | Wait `Retry-After` seconds. |

## Setting up a rack

A controller lights places, so Cellarion needs to know which LEDs sit behind which place of a rack: the rack's **light map**. A controller knows nothing of it; it only ever gets frames. The map is set up in the app, with the controller connected and the strip in place:

1. On the cellar's *Racks* page, open the rack's tools (⋮) and choose *Set up lights*. It is there when you have a controller placed in that cellar and the rack is one the set-up can number yet: a grid, or a shelf with one bottle in each place.
2. Choose the controller (and the strip, if it has several) and how many LEDs light behind one bottle: 1 to 4, or Automatic (the whole stretch of the row that belongs to the bottle).
3. Move the slider until the lit LED sits behind the first bottle of row 1, and press *First*; then the last bottle, *Last*. Do the same for row 2 and for the last row. The numbers can be typed too.
4. *Guess the other rows*. Rows 1 and 2 tell Cellarion how far apart the rows are along the strip and whether it turns at the end of each row (a strip that snakes) or not; the last row spreads the small differences that bends add up. The strip may start anywhere, top or bottom.
5. Walk through the places. The grid is the rack as Cellarion numbers it (place 1 top left, row by row) with your bottles in it. Tapping a place lights it the way the map would, saved or not. *Nudge* moves a place that is off by an LED; *Wider* and *Narrower* light one LED more or fewer behind that place (up to 3 either way), reaching into its neighbours' LEDs if need be.
6. *Save*.

What is stored, for each rack: the controller, the stretches of strip behind each row with the places in them (stored as they are, so a later change in Cellarion's rack drawing never moves your lights), the LEDs for each bottle, the nudges (each a move along the strip and/or a wider or narrower window), and the rack's shape when it was saved. When the rack is resized, changes type or is renumbered, the map is shown as changed and lights nothing until it is checked and saved again. A map also lights nothing while its controller is not placed in the rack's cellar.

One controller may light several racks: a strip that goes on from one rack into the next (the second rack's rows then start where the first rack's end, say LEDs 146 to 290), or a strip for each rack on one board. Two racks may not use the same LEDs of the same strip: saving a map that does is refused, naming the other rack.

Only the owner of a controller sets up and removes a map with it, in a cellar they own or edit. Every member of the cellar can read it; the controller is named, and shown as connected or not, only while it is placed in that cellar. Removing the controller removes its maps; a map goes with its rack and its cellar when they are deleted for good. A member who is removed from the cellar, or made a viewer, takes their controllers out of it. A removed member's maps there are removed; a member made a viewer keeps theirs, dark, and they light again once that member edits the cellar again and places the controller back. A controller lights a cellar only while its owner may edit that cellar.

A rack's map is part of the app, not of this protocol: its routes (`/api/racks/{id}/light-map`) take a signed-in session only, and no API token reaches them. While setting up, each step lights for 60 seconds: the slider one white LED, the walk-through one place in green.

The top layer of a double-height grid row and the back row of a shelf are not lit yet.

## What the lights show

Once a rack's lights are set up, the app lights bottles. Cellarion works out every colour and every LED; a controller only gets frames, so nothing here changes the protocol above.

| | What lights | How long |
|---|---|---|
| *Show in cellar* in a bottle's ⋮ menu (a member who only views has it as a button) | The bottle's place pulses, bright white | 3 minutes, or until *Turn off* |
| *Show on lights* on the Racks page: the rack view | Every placed bottle of the cellar, dim, in its colour in the rack view's *Color by* (wine type, drink window, bottle age, my rating). While the rack search is active, only the bottles it found, in all racks. With no *Color by* picked (the picked one tapped again), nothing, and while the rack search is active, the bottles it found in their wine-type colour. | 5 minutes from the last change of the view or the search. Leaving the page ends it at once (a closed tab may leave it on until its time is up). |
| … a zone chip of a rack | The zone's places, dim, in the zone's own colour at full saturation (a grey zone in white), instead of the rack view. Tapping the chip again, or a new *Color by* or search, brings the rack view back. | As the rack view. |
| … a bottle tapped in a rack | Its place pulses, as *Show in cellar*. The next tap moves the light. | 3 minutes. |
| … a free slot tapped in a rack | The slot pulses, bright white: the place on the shelf for a bottle, as the screen shows it. | 3 minutes. |
| … a bottle placed (from the add flow's queue) | The slot it was put in pulses, bright white. | 3 minutes. |
| … several bottles placed from a free slot's popup (*Place several…*) | Every slot they went into pulses, bright white: up to 12, a full case. *Done* in the notice ends it. | 3 minutes. |
| … an *Undo* of a take-out | The slot the bottle went back into pulses, bright white. *Done* in the notice ends it. | 3 minutes. |
| … a bottle moved, by *Move* or by dragging | The slot it leaves is lit steadily and the slot it goes to pulses, in one colour for the pair; the screen has moved the bottle, the shelf has not yet. A swap lights its two slots as one pair. | 3 minutes. |
| *Show on lights* on a cellar's bottle list | The bottles the search or the filters found pulse, in all racks; while bottles are ticked, the ticked ones instead. Clearing the search ends it. | 3 minutes from the last change. Leaving the page leaves them lit, to take the list to the cellar. |

*Show on lights* is one switch, remembered on the device and shared by the Racks page and the bottle list. While it is on, the lights follow the screen; it stays on when what it lit times out, and the next change lights again. Turning it off ends what it lit. It is offered while a rack of the cellar has its lights set up and its controller connected; a cellar's racks may be lit by several controllers (one for each rack, say), and each controller gets the frame for its own LEDs.

- **Two layers.** Found and tapped bottles, and the places a bottle is moved from and to, light over the rack view or a zone; ending one leaves the other. A set-up step lights over both for its minute, and they are back after it. A frame's `ttl` is the time until the first of these ends; then the frame of what is left arrives.
- **The colours are the lights' own**, saturated so they read on an LED: the drink window is violet (not ready), blue (early), green (peak), amber (late), red (declining) and dim white (no data). The bands of age and rating are the Racks page's. The table is `backend/src/config/lightPalette.js`.
- **The lights follow the cellar.** When a lit bottle is drunk, moved or taken out of its rack, or a rack or its lights change, the lights are worked out again within about a second, with the time they had left.
- **What could not be shown is said**: a bottle in no rack, in a rack without lights, in a rack that changed since its lights were set up, or behind a controller that is not connected (its frame waits for it until the time is up).
- **Who may.** Every member of the cellar, viewers too. Only the owner of a controller sets up its maps.
- **The newest wins.** One set of found bottles and one rack view or zone for each cellar: when two people light at once, the later request is shown.

The app's routes are `GET /api/cellars/{id}/lights` (what the lights can do now) and `POST /api/cellars/{id}/lights/scene`. They take a signed-in session only; no API token reaches them.

An AI assistant connected through Cellarion's MCP server lights the same scenes with the same rules: `get_cellar_lights` (what the lights can do and show now), `light_bottles` (bottles by id in whatever cellars they are: pulsing, or in a *Color by* view's colours), `light_cellar` (a whole cellar in one *Color by* view, or one zone), `light_places` (places by rack and position: where a bottle goes and, for a move, the place it leaves, each move in a colour of its own) and `turn_off_lights`. Its requests and the app's share each cellar's two layers, so the newest wins whichever sent it.

## What Cellarion keeps

The controller and what it last reported are stored with the account, and so are the light maps you made: they are in the data export and are deleted with it. A frame, what the lights show and the open connection are held only in the server's memory and are not part of the export: nothing of them is stored. After a restart the lights stay as they are until `ttl` runs out, and the controller reconnects to a dark frame.

## Key files

| Concept | File |
|---|---|
| The frame, its limits and effects | `backend/src/utils/lightFrames.js` |
| Frames and streams in memory | `backend/src/services/lightBus.js` |
| The three device routes | `backend/src/routes/lightsDevice.js` |
| The controller and its stored report | `backend/src/models/LightController.js` |
| Adding, removing and testing a controller | `backend/src/services/lightControllerOps.js`, `backend/src/routes/lights.js` |
| The light map, its places and its shape | `backend/src/models/RackLightMap.js`, `backend/src/utils/rackLightRows.js` |
| The mapping sums (place → LEDs, the guess of the rows) | `backend/src/utils/lightMapping.js` |
| Setting up a rack's lights | `backend/src/services/lightMapOps.js`, `backend/src/routes/rackLightMap.js`, `frontend/src/components/racks/RackLightsSetup.js` |
| What the lights show: found bottles, the rack view, a zone | `backend/src/services/lightSceneOps.js`, `backend/src/routes/cellarLights.js`, `backend/src/mcp/tools/lights.js` |
| The lights' colours | `backend/src/config/lightPalette.js` (its tones follow `frontend/src/utils/rackLens.js`) |
| *Show in cellar*, *Show on lights* | `frontend/src/components/bottle/ShowInCellar.js`, `frontend/src/components/racks/useLightsLens.js` (Racks page), `frontend/src/components/cellar/useListLights.js` (bottle list), `frontend/src/utils/lightsFollow.js` (the remembered switch) |
| The API reference entries | `backend/src/openapi/lights.js` |
