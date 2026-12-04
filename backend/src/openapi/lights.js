/**
 * The cellar-lights part of the public API document (openapi/document.js):
 * the three operations a light controller's own token reaches
 * (routes/lightsDevice.js; the protocol is docs/cellar-lights.md).
 *
 * They are experimental: each description starts by saying so, and the guide
 * (openapi/guide.js, "Experimental operations") says what that label promises.
 * When cellar lights leaves early access the label goes and the usual promise
 * applies. The schemas follow utils/lightFrames.js (LIMITS, EFFECTS) and
 * models/LightController.js; openapi/document.test.js holds the enums equal.
 *
 * document.js passes its own helpers in, so both build the same shapes.
 */

const EXPERIMENTAL = '**Experimental:** this may change until cellar lights leaves early access (see *Experimental operations* above).';

const CONTROLLER_ID = '66f0a1b2c3d4e5f6a7b8c90e';

const exampleFrame = {
  rev: 42,
  ttl: 180,
  layers: [
    { color: 'FF8000', effect: 'steady', level: 25, leds: [[0, 57, 3], [0, 63, 3]] },
    { color: '00FF40', effect: 'pulse', level: 100, leds: [[0, 12, 3]] },
  ],
};

const exampleStatus = { protocol: 1, firmware: '1.0.0', outputs: [{ leds: 300, kind: 'rgb' }], budgetMa: 500, rssi: -61, uptimeS: 5400 };

const sse = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
const exampleStream = `retry: 5000\n\n${sse('hello', { protocol: 1, controller: { id: CONTROLLER_ID, name: 'Cellar rack' }, heartbeatS: 25 })}`
  + `${sse('frame', { rev: 41, ttl: 0, layers: [] })}${sse('frame', exampleFrame)}: hb\n\n`;

function lightsSection({ ref, json, ok, errors, scope }) {
  const schemas = {
    LightRange: {
      type: 'array',
      description: '`[output, first LED, how many]`. Outputs and LEDs are numbered from 0. LEDs the device does not have are ignored.',
      prefixItems: [
        { type: 'integer', minimum: 0, maximum: 7 },
        { type: 'integer', minimum: 0, maximum: 2047 },
        { type: 'integer', minimum: 1, maximum: 2048 },
      ],
      minItems: 3,
      maxItems: 3,
      items: false,
    },
    LightLayer: {
      type: 'object',
      required: ['color', 'effect', 'level', 'leds'],
      properties: {
        color: { type: 'string', pattern: '^[0-9A-Fa-f]{6}$', description: 'Red, green and blue as six hex digits. The device turns it into what its strip needs.' },
        effect: {
          type: 'string',
          enum: ['steady', 'pulse', 'blink'],
          description: '`steady`, `pulse` (a slow breath) or `blink` (on and off). Values may be added: show one you do not know as `steady`.',
        },
        level: { type: 'integer', minimum: 1, maximum: 100, description: 'Brightness of the layer, 1 to 100. The device may dim further (its own top brightness, its power budget), never above it.' },
        leds: { type: 'array', maxItems: 1024, items: ref('LightRange') },
      },
    },
    LightFrame: {
      type: 'object',
      required: ['rev', 'ttl', 'layers'],
      description: 'What one controller must show now. Layers are painted in order; a later one wins where two overlap. An empty list is dark. A whole frame is at most 16 kB as JSON and names at most 1,024 ranges, 8 outputs and 2,048 LEDs.',
      properties: {
        rev: { type: 'integer', minimum: 0, description: 'A counter for logs. Show every frame you get: it starts again when the server restarts.' },
        ttl: {
          type: 'integer',
          minimum: 0,
          maximum: 3600,
          description: 'Seconds the frame stays on, counted from when it arrives; never a clock time. When it runs out, go dark by yourself, also without a connection. 0 with no layers is dark.',
        },
        layers: { type: 'array', maxItems: 32, items: ref('LightLayer') },
      },
    },
    LightStatus: {
      type: 'object',
      description: 'Every field is optional. A field you send replaces the stored one; one you leave out keeps its value. Fields the server does not know are ignored.',
      properties: {
        protocol: { type: 'integer', minimum: 1, description: 'The protocol version the device speaks: 1.' },
        firmware: { type: 'string', maxLength: 100, description: 'The firmware\'s name and version.' },
        outputs: {
          type: 'array',
          maxItems: 8,
          description: 'The strips, by output number. At most 2,048 LEDs on all of them together.',
          items: {
            type: 'object',
            required: ['leds'],
            properties: {
              leds: { type: 'integer', minimum: 1, maximum: 2048 },
              kind: { type: 'string', enum: ['rgb', 'rgbw'], default: 'rgb', description: '`rgbw`: a white LED beside the three colours.' },
            },
          },
        },
        budgetMa: { type: 'integer', minimum: 0, maximum: 100000, description: 'The most current the device lets its strips draw, in mA.' },
        rssi: { type: 'number', description: 'Wi-Fi signal in dBm.' },
        uptimeS: { type: 'integer', minimum: 0, description: 'Seconds since the device started. Not kept.' },
      },
    },
    LightStatusReceived: {
      type: 'object',
      required: ['ok'],
      properties: { ok: { type: 'boolean', const: true } },
    },
  };

  const paths = {
    '/api/lights/stream': {
      get: {
        operationId: 'streamLights',
        tags: ['Cellar lights'],
        summary: 'A light controller\'s live stream of frames',
        description: [
          EXPERIMENTAL,
          '',
          'For a light controller: a long-lived `text/event-stream` (Server-Sent Events) on which it gets every frame it must show. Authenticate with the token shown when you add the controller in the app (it carries only the `lights` scope); the controller is found from the token.',
          '',
          'On connect: `retry: 5000`, then `event: hello` (`data: {"protocol": 1, "controller": {"id": "…", "name": "…"}, "heartbeatS": 25}`), then `event: frame` with the current frame (the `LightFrame` schema), and another `event: frame` each time it changes, also when its time runs out. A `: hb` comment arrives every 25 seconds; after 90 seconds of silence, reconnect, waiting 1 second at first and up to 60 seconds between tries.',
          '',
          'One stream for each controller: a new connection with the same token ends the old one. A stream lasts at most 24 hours and closes when the controller is removed, or once 64 kB wait in it that the controller has not read (every frame is the whole state: reconnect and the current one arrives). A full server answers 429 with `Retry-After`. New event names may appear; ignore the ones you don\'t know.',
        ].join('\n'),
        security: scope('lights'),
        responses: {
          200: {
            description: 'The stream.',
            content: { 'text/event-stream': { schema: { type: 'string' }, example: exampleStream } },
          },
          ...errors(401, 403, 404, 429),
        },
      },
    },
    '/api/lights/frame': {
      get: {
        operationId: 'getLightFrame',
        tags: ['Cellar lights'],
        summary: 'A light controller\'s current frame',
        description: [
          EXPERIMENTAL,
          '',
          'The frame the stream sends, as one answer, for a client that cannot hold a stream (a script, a home-automation rule, `curl` while testing). `ttl` is the seconds left from now. Limited to 60 requests per controller per 15 minutes: hold the stream when you can.',
        ].join('\n'),
        security: scope('lights'),
        responses: {
          200: ok('The frame.', ref('LightFrame'), exampleFrame, {
            'Cache-Control': { description: 'Always `no-store`.', schema: { type: 'string', const: 'no-store' } },
          }),
          ...errors(401, 403, 404, 429),
        },
      },
    },
    '/api/lights/status': {
      post: {
        operationId: 'reportLightStatus',
        tags: ['Cellar lights'],
        summary: 'Report what a light controller is',
        description: [
          EXPERIMENTAL,
          '',
          'Send it when the device starts, when its settings change, and a few times a day. Cellarion keeps `firmware`, `outputs`, `budgetMa` and `rssi`, and when it last heard from the controller; it shows them in the app and uses `outputs` to know how long each strip is. The controller record holds no address of the device; like every use of a token, the security log notes the address requests come from, once a day and when a limit is hit. A report that breaks a limit answers 400 with the `problems` listed. Limited to 30 reports per controller per 15 minutes.',
        ].join('\n'),
        security: scope('lights'),
        requestBody: { required: true, content: json(ref('LightStatus'), exampleStatus) },
        responses: {
          200: ok('Kept.', ref('LightStatusReceived'), { ok: true }),
          ...errors(400, 401, 403, 404, 429),
        },
      },
    },
  };

  const tag = {
    name: 'Cellar lights',
    description: 'Experimental. LED strips behind the bottles: a light controller\'s own connection. Its token reaches these three operations and nothing else.',
  };

  return { schemas, paths, tag };
}

module.exports = { lightsSection };
